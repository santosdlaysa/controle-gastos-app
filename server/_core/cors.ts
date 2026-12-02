import type { NextFunction, Request, Response } from "express";

/** Origens locais do Expo/Metro em desenvolvimento (localhost e IPs de rede local). */
const DEV_ORIGIN =
  /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3})(:\d+)?$/;

/** Lê CORS_ORIGINS ("https://a.com,https://b.com") em uma lista normalizada. */
export function parseCorsOrigins(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((o) => o.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

/**
 * CORS com allowlist. Origens fora da lista não recebem cabeçalhos CORS (o
 * navegador bloqueia a resposta). Apps nativos e chamadas servidor-a-servidor
 * (ex.: painel admin web via rotas de API do Next) não enviam Origin e não
 * são afetados.
 */
export function corsMiddleware(opts: { allowedOrigins: string[]; isDevelopment: boolean }) {
  const allowed = new Set(opts.allowedOrigins);
  const isAllowed = (origin: string) => allowed.has(origin) || (opts.isDevelopment && DEV_ORIGIN.test(origin));

  return (req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && isAllowed(origin)) {
      res.header("Access-Control-Allow-Origin", origin);
      res.header("Access-Control-Allow-Credentials", "true");
      res.header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
      res.header("Access-Control-Allow-Headers", "Origin, X-Requested-With, Content-Type, Accept, Authorization");
      res.header("Vary", "Origin");
    }

    if (req.method === "OPTIONS") {
      res.sendStatus(origin && !isAllowed(origin) ? 403 : 204);
      return;
    }
    next();
  };
}
