import "dotenv/config";
import express from "express";
import { createServer } from "http";
import net from "net";
import path from "path";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { registerOAuthRoutes } from "./oauth";
import { registerLocalAuthRoutes } from "./local-auth";
import { appRouter } from "../routers";
import { probeAssistantProvider } from "../assistant-router";
import { createContext } from "./context";
import { ensureSchema } from "../db-migrate";
import { corsMiddleware, parseCorsOrigins, rejectNonJsonTrpcMutations } from "./cors";

function isPortAvailable(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(port, () => {
      server.close(() => resolve(true));
    });
    server.on("error", () => resolve(false));
  });
}

async function findAvailablePort(startPort: number = 3000): Promise<number> {
  for (let port = startPort; port < startPort + 20; port++) {
    if (await isPortAvailable(port)) {
      return port;
    }
  }
  throw new Error(`No available port found starting from ${startPort}`);
}

async function startServer() {
  const app = express();
  const server = createServer(app);

  // Render fica atrás de proxy: req.ip passa a ser o IP real do cliente (rate limit)
  app.set("trust proxy", 1);

  app.use(
    corsMiddleware({
      allowedOrigins: parseCorsOrigins(process.env.CORS_ORIGINS),
      isDevelopment: process.env.NODE_ENV === "development",
    }),
  );

  // 10mb: suficiente para importação de PDF/extratos; evita payloads abusivos
  app.use(express.json({ limit: "10mb" }));
  app.use(express.urlencoded({ limit: "10mb", extended: true }));

  // Serve static public pages (e.g. /delete-account.html)
  app.use(express.static(path.join(process.cwd(), "public")));

  registerOAuthRoutes(app);
  registerLocalAuthRoutes(app);

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, timestamp: Date.now() });
  });

  app.use(
    "/api/trpc",
    rejectNonJsonTrpcMutations,
    createExpressMiddleware({
      router: appRouter,
      createContext,
    }),
  );

  // Bind to port FIRST so Render detects it, then run migrations
  const preferredPort = parseInt(process.env.PORT || "3000");

  if (process.env.NODE_ENV === "production") {
    server.listen(preferredPort, "0.0.0.0", () => {
      console.log(`[api] server listening on 0.0.0.0:${preferredPort}`);
      void probeAssistantProvider();
    });
  } else {
    const port = await findAvailablePort(preferredPort);
    if (port !== preferredPort) {
      console.log(`Port ${preferredPort} is busy, using port ${port} instead`);
    }
    server.listen(port, () => {
      console.log(`[api] server listening on port ${port}`);
    });
  }

  // Run DB migrations in background — do NOT await so the event loop stays free for health checks
  if (process.env.DATABASE_URL) {
    ensureSchema(process.env.DATABASE_URL).catch((err) => {
      console.error("[db-migrate] Migration failed, server still running:", err);
    });
  }
}

startServer().catch(console.error);
