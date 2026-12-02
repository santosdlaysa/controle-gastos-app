import type { AddressInfo } from "net";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import express from "express";
import { createExpressMiddleware } from "@trpc/server/adapters/express";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { passwordResetTokens, users, type User } from "../../drizzle/schema";
import { COOKIE_NAME, ONE_YEAR_MS } from "../../shared/const";
import { ENV } from "../../server/_core/env";
import { corsMiddleware, rejectNonJsonTrpcMutations } from "../../server/_core/cors";
import { createContext } from "../../server/_core/context";
import { hashResetCode, MAX_RESET_ATTEMPTS, registerLocalAuthRoutes } from "../../server/_core/local-auth";
import { rateLimitBucketCount, resetRateLimits } from "../../server/_core/rate-limit";
import { sdk } from "../../server/_core/sdk";
import { getDb } from "../../server/db";
import { appRouter } from "../../server/routers";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

/**
 * Revisão de segurança da Fase 0: cada teste tenta quebrar uma das correções
 * com um ataque concreto.
 */
describeDb("revisão de segurança: ataques às correções da Fase 0", () => {
  setupTestDb();

  let server: Server;
  let baseUrl = "";
  const originalEnv = { ...ENV };

  beforeAll(async () => {
    ENV.resendApiKey = "";
    ENV.cookieSecret = "segredo-de-teste";
    ENV.appId = "teste";
    // Mesma montagem do servidor real (server/_core/index.ts)
    const app = express();
    app.use(corsMiddleware({ allowedOrigins: ["https://app.orgenyx.dev"], isDevelopment: false }));
    app.use(express.json());
    app.use(express.urlencoded({ extended: true }));
    registerLocalAuthRoutes(app);
    app.use("/api/trpc", rejectNonJsonTrpcMutations, createExpressMiddleware({ router: appRouter, createContext }));
    server = app.listen(0);
    await new Promise<void>((resolve) => server.once("listening", () => resolve()));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    Object.assign(ENV, originalEnv);
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  beforeEach(() => resetRateLimits());

  const post = (path: string, body: unknown) =>
    fetch(`${baseUrl}${path}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

  const sessionCookieFor = async (user: User) =>
    `${COOKIE_NAME}=${await sdk.signSession({ openId: user.openId, appId: ENV.appId, name: "x" }, { expiresInMs: ONE_YEAR_MS })}`;

  it("login: e-mail enviado como array não escapa do limite por e-mail", async () => {
    await post("/api/auth/register", { email: "array@teste.dev", password: "senha-forte-1" });
    resetRateLimits();
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      const res = await post("/api/auth/login", { email: ["array@teste.dev"], password: "errada-123" });
      statuses.push(res.status);
    }
    // Nunca chega a testar a senha: formato inválido é rejeitado
    expect(statuses.every((s) => s === 400 || s === 429)).toBe(true);
  });

  it("rate limit: IP bloqueado não cria um contador por e-mail aleatório", async () => {
    for (let i = 0; i < 30; i++) await post("/api/auth/login", { email: `a${i}@teste.dev`, password: "x" });
    const before = rateLimitBucketCount();
    for (let i = 0; i < 50; i++) {
      expect((await post("/api/auth/login", { email: `lixo${i}@teste.dev`, password: "x" })).status).toBe(429);
    }
    expect(rateLimitBucketCount()).toBe(before);
  });

  it("reset: palpites concorrentes não passam do limite de tentativas", async () => {
    await post("/api/auth/register", { email: "paralelo@teste.dev", password: "senha-forte-1" });
    const db = (await getDb())!;
    await db.insert(passwordResetTokens).values({
      email: "paralelo@teste.dev",
      codeHash: hashResetCode("paralelo@teste.dev", "123456"),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    resetRateLimits();

    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        post("/api/auth/reset-password", { email: "paralelo@teste.dev", code: String(100000 + i), newPassword: "nova-senha-1" }),
      ),
    );

    const [row] = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.email, "paralelo@teste.dev"));
    // Cada palpite avaliado consome uma tentativa: no máximo MAX_RESET_ATTEMPTS foram comparados
    expect(row.attempts).toBeLessThanOrEqual(MAX_RESET_ATTEMPTS);
    expect(row.usedAt).not.toBeNull();
    // O código certo não vale mais
    resetRateLimits();
    const res = await post("/api/auth/reset-password", { email: "paralelo@teste.dev", code: "123456", newPassword: "nova-senha-1" });
    expect(res.status).toBe(400);
  });

  it("CSRF: formulário multipart de outro site não exclui a conta (cookie de sessão)", async () => {
    const victim = await createTestUser();
    const cookie = await sessionCookieFor(victim);
    const form = new FormData();
    form.append("x", "1");

    const res = await fetch(`${baseUrl}/api/trpc/profile.deleteAccount`, {
      method: "POST",
      headers: { Cookie: cookie, Origin: "https://site-malicioso.dev" },
      body: form,
    });
    expect(res.status).toBe(415);

    for (const contentType of ["text/plain", "application/x-www-form-urlencoded", "application/octet-stream"]) {
      const r = await fetch(`${baseUrl}/api/trpc/profile.deleteAccount`, {
        method: "POST",
        headers: { Cookie: cookie, "Content-Type": contentType },
        body: "{}",
      });
      expect(r.status).toBe(415);
    }

    const db = (await getDb())!;
    expect(await db.select({ id: users.id }).from(users).where(eq(users.id, victim.id))).toHaveLength(1);
  });

  it("chamadas JSON legítimas do app continuam funcionando", async () => {
    const user = await createTestUser();
    const cookie = await sessionCookieFor(user);
    const res = await fetch(`${baseUrl}/api/trpc/profile.updateName`, {
      method: "POST",
      headers: { Cookie: cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ json: { name: "Novo Nome" } }),
    });
    expect(res.status).toBe(200);
    const query = await fetch(`${baseUrl}/api/trpc/bank.getAll`, { headers: { Cookie: cookie } });
    expect(query.status).toBe(200);
  });

  it("CORS: origem não permitida não recebe cabeçalhos e o preflight é recusado", async () => {
    const preflight = await fetch(`${baseUrl}/api/trpc/profile.deleteAccount`, {
      method: "OPTIONS",
      headers: { Origin: "https://site-malicioso.dev", "Access-Control-Request-Method": "POST" },
    });
    expect(preflight.status).toBe(403);
    expect(preflight.headers.get("access-control-allow-origin")).toBeNull();

    const ok = await fetch(`${baseUrl}/api/trpc/profile.deleteAccount`, {
      method: "OPTIONS",
      headers: { Origin: "https://app.orgenyx.dev", "Access-Control-Request-Method": "POST" },
    });
    expect(ok.status).toBe(204);
    expect(ok.headers.get("access-control-allow-origin")).toBe("https://app.orgenyx.dev");
  });

  it("auth.me não expõe o hash da senha", async () => {
    await post("/api/auth/register", { email: "me@teste.dev", password: "senha-forte-1" });
    const db = (await getDb())!;
    const [user] = await db.select().from(users).where(eq(users.email, "me@teste.dev"));
    expect(user.passwordHash).toBeTruthy();
    const me = await callerFor(user).auth.me();
    expect(me).not.toHaveProperty("passwordHash");
    expect(me).toMatchObject({ id: user.id, email: "me@teste.dev" });
  });

  it("A não altera nem lê ganhos Uber de B", async () => {
    const alice = await createTestUser();
    const bob = await createTestUser();
    const { id } = await callerFor(bob).uberEarnings.create({
      description: "Corrida", category: "corrida", entryType: "ganho", value: 50, date: "2026-05-10", month: "2026-05",
    });
    const api = callerFor(alice);
    expect(await api.uberEarnings.getByMonth({ month: "2026-05" })).toHaveLength(0);
    expect(await api.uberEarnings.getByYear({ year: "2026" })).toHaveLength(0);
    await api.uberEarnings.update({ id, value: 1 });
    await api.uberEarnings.delete({ id });
    expect(await callerFor(bob).uberEarnings.getByMonth({ month: "2026-05" })).toMatchObject([{ id, value: "50.00" }]);
  });

  it("despesa de débito com o nome do banco de outro usuário não mexe no saldo dele", async () => {
    const alice = await createTestUser();
    const bob = await createTestUser();
    await callerFor(bob).bank.create({ name: "Banco Compartilhado", debitBalance: 1000 });
    const { id } = await callerFor(alice).expense.create({
      name: "Ataque", category: "outro", value: 300, date: "2026-05-10T12:00:00.000Z", month: "2026-05",
      bank: "Banco Compartilhado", paymentType: "debit",
    });
    await callerFor(alice).expense.delete({ id });
    expect(await callerFor(bob).bank.getAll()).toMatchObject([{ name: "Banco Compartilhado", debitBalance: "1000.00" }]);
    expect(await callerFor(bob).expense.getByBank({ bankName: "Banco Compartilhado" })).toHaveLength(0);
  });
});
