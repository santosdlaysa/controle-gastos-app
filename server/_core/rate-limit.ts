import type { NextFunction, Request, Response } from "express";

/**
 * Rate limit em memória (janela fixa), por IP e por e-mail.
 *
 * Limite conhecido: o estado vive no processo. Com mais de uma instância do
 * servidor cada uma conta separadamente, e um restart zera os contadores.
 * Para o deploy atual (uma instância no Render) é suficiente.
 */

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 50_000;

/** Registra uma tentativa; retorna os segundos de espera se estourou o limite. */
function hit(key: string, max: number, windowMs: number, now: number): number | null {
  let bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (buckets.size >= MAX_BUCKETS) prune(now);
    // Ainda cheio (ataque com muitas chaves): descarta as mais antigas
    for (const oldest of buckets.keys()) {
      if (buckets.size < MAX_BUCKETS) break;
      buckets.delete(oldest);
    }
    bucket = { count: 0, resetAt: now + windowMs };
    buckets.set(key, bucket);
  }
  bucket.count += 1;
  return bucket.count > max ? Math.ceil((bucket.resetAt - now) / 1000) : null;
}

function prune(now: number) {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

/**
 * Conta uma chamada em `key` (janela fixa, mesmo armazenamento do rateLimit
 * HTTP). Retorna os segundos de espera se passou de `max`; senão null.
 */
export function consumeRateLimit(key: string, max: number, windowMs: number): number | null {
  return hit(key, max, windowMs, Date.now());
}

/** Zera todos os contadores (usado pelos testes). */
export function resetRateLimits(): void {
  buckets.clear();
}

/** Quantidade de contadores em memória (usado pelos testes). */
export function rateLimitBucketCount(): number {
  return buckets.size;
}

export type RateLimitOptions = {
  /** Identifica a rota nas chaves (ex.: "login") */
  name: string;
  windowMs: number;
  /** Máximo de requisições por IP na janela */
  maxPerIp: number;
  /** Máximo de requisições por e-mail (req.body.email) na janela */
  maxPerEmail: number;
};

export function rateLimit(opts: RateLimitOptions) {
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const rawEmail = (req.body as { email?: unknown } | undefined)?.email;
    const email = typeof rawEmail === "string" ? rawEmail.toLowerCase().trim() : "";

    const ipWait = hit(`${opts.name}:ip:${ip}`, opts.maxPerIp, opts.windowMs, now);
    // IP já bloqueado: não cria contador por e-mail (evita encher a memória
    // com e-mails aleatórios vindos de um mesmo IP)
    const emailWait = email && ipWait == null ? hit(`${opts.name}:email:${email}`, opts.maxPerEmail, opts.windowMs, now) : null;
    const wait = Math.max(ipWait ?? 0, emailWait ?? 0);

    if (ipWait != null || emailWait != null) {
      res.setHeader("Retry-After", String(wait));
      res.status(429).json({ error: "Muitas tentativas. Aguarde alguns minutos e tente novamente." });
      return;
    }
    next();
  };
}
