import { createHash, createHmac, randomBytes, randomInt, scrypt, timingSafeEqual } from "crypto";
import { and, desc, eq, gt, isNull, lt, sql } from "drizzle-orm";
import type { Express, Request, Response } from "express";
import { users, passwordResetTokens } from "../../drizzle/schema";
import { COOKIE_NAME, ONE_YEAR_MS } from "../../shared/const";
import { ensureOwnerRole, getDb } from "../db";
import { getSessionCookieOptions } from "./cookies";
import { ENV } from "./env";
import { sdk } from "./sdk";
import { sendPasswordResetEmail } from "./mailer";
import { rateLimit } from "./rate-limit";

const FIFTEEN_MIN_MS = 15 * 60 * 1000;
const ONE_HOUR_MS = 60 * 60 * 1000;
/** Tentativas erradas permitidas por código de reset antes de invalidá-lo */
export const MAX_RESET_ATTEMPTS = 5;

const loginLimiter = rateLimit({ name: "login", windowMs: FIFTEEN_MIN_MS, maxPerIp: 30, maxPerEmail: 10 });
const registerLimiter = rateLimit({ name: "register", windowMs: ONE_HOUR_MS, maxPerIp: 10, maxPerEmail: 5 });
const forgotLimiter = rateLimit({ name: "forgot", windowMs: ONE_HOUR_MS, maxPerIp: 10, maxPerEmail: 5 });
const resetLimiter = rateLimit({ name: "reset", windowMs: FIFTEEN_MIN_MS, maxPerIp: 20, maxPerEmail: 10 });

// ─── Password utilities ───────────────────────────────────────────────────────

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString("hex");
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (err, derived) => {
      if (err) reject(err);
      else resolve(`${salt}:${derived.toString("hex")}`);
    });
  });
}

async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [salt, hash] = stored.split(":");
  if (!salt || !hash) return false;
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 64, (err, derived) => {
      if (err) reject(err);
      else {
        try {
          resolve(timingSafeEqual(derived, Buffer.from(hash, "hex")));
        } catch {
          resolve(false);
        }
      }
    });
  });
}

// ─── Reset code utilities ─────────────────────────────────────────────────────

/**
 * Hash do código de reset. HMAC com o segredo do servidor: um vazamento do
 * banco não permite testar offline os 10^6 códigos possíveis.
 */
export function hashResetCode(email: string, code: string): string {
  const payload = `${email}:${code}`;
  return ENV.cookieSecret
    ? createHmac("sha256", ENV.cookieSecret).update(payload).digest("hex")
    : createHash("sha256").update(payload).digest("hex");
}

function safeEqualHex(a: string, b: string): boolean {
  const ba = Buffer.from(a, "hex");
  const bb = Buffer.from(b, "hex");
  return ba.length > 0 && ba.length === bb.length && timingSafeEqual(ba, bb);
}

// ─── Response builder ─────────────────────────────────────────────────────────

function buildUserResponse(user: {
  id?: number | null;
  openId: string;
  name?: string | null;
  email?: string | null;
  loginMethod?: string | null;
  role?: "user" | "admin" | null;
  lastSignedIn?: Date | null;
}) {
  return {
    id: user.id ?? null,
    openId: user.openId,
    name: user.name ?? null,
    email: user.email ?? null,
    loginMethod: user.loginMethod ?? null,
    role: user.role ?? "user",
    lastSignedIn: (user.lastSignedIn ?? new Date()).toISOString(),
  };
}

// ─── Routes ───────────────────────────────────────────────────────────────────

export function registerLocalAuthRoutes(app: Express) {
  // POST /api/auth/register
  app.post("/api/auth/register", registerLimiter, async (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};

    if (!email || !password) {
      res.status(400).json({ error: "Email e senha são obrigatórios." });
      return;
    }
    if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ error: "Email inválido." });
      return;
    }
    if (typeof password !== "string" || password.length < 8) {
      res.status(400).json({ error: "Senha deve ter no mínimo 8 caracteres." });
      return;
    }

    const db = await getDb();
    if (!db) {
      res.status(500).json({ error: "Banco de dados não disponível." });
      return;
    }

    try {
      const normalizedEmail = email.toLowerCase().trim();
      const openId = `email:${normalizedEmail}`;

      const existing = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (existing.length > 0) {
        res.status(409).json({ error: "Este email já está cadastrado." });
        return;
      }

      const passwordHash = await hashPassword(password);

      await db.insert(users).values({
        openId,
        email: normalizedEmail,
        passwordHash,
        loginMethod: "email",
        lastSignedIn: new Date(),
      });

      const [created] = await db
        .select()
        .from(users)
        .where(eq(users.openId, openId))
        .limit(1);
      const user = await ensureOwnerRole(created);

      const token = await sdk.signSession(
        { openId, appId: ENV.appId || "local", name: user.name ?? "" },
        { expiresInMs: ONE_YEAR_MS },
      );

      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: ONE_YEAR_MS });

      res.status(201).json({ token, user: buildUserResponse(user) });
    } catch (error) {
      console.error("[LocalAuth] Register failed:", error);
      res.status(500).json({ error: "Erro ao criar conta." });
    }
  });

  // POST /api/auth/forgot-password
  app.post("/api/auth/forgot-password", forgotLimiter, async (req: Request, res: Response) => {
    const { email } = req.body ?? {};
    if (!email || typeof email !== "string") {
      res.status(400).json({ error: "Email é obrigatório." });
      return;
    }

    const db = await getDb();
    if (!db) { res.status(500).json({ error: "Banco de dados não disponível." }); return; }

    try {
      const normalizedEmail = email.toLowerCase().trim();

      // Verifica se usuário existe (mas não revela se não existe)
      const [user] = await db.select({ id: users.id }).from(users)
        .where(eq(users.email, normalizedEmail)).limit(1);

      if (user) {
        const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
        const now = new Date();

        await db.transaction(async (tx) => {
          // Um código novo invalida os anteriores
          await tx.update(passwordResetTokens)
            .set({ usedAt: now })
            .where(and(eq(passwordResetTokens.email, normalizedEmail), isNull(passwordResetTokens.usedAt)));
          await tx.insert(passwordResetTokens).values({
            email: normalizedEmail,
            codeHash: hashResetCode(normalizedEmail, code),
            expiresAt: new Date(now.getTime() + FIFTEEN_MIN_MS),
          });
        });
        await sendPasswordResetEmail(normalizedEmail, code);
      }

      // Sempre retorna sucesso para evitar enumeração de emails
      res.json({ success: true });
    } catch (error) {
      console.error("[LocalAuth] Forgot password failed:", error);
      res.status(500).json({ error: "Erro ao processar solicitação." });
    }
  });

  // POST /api/auth/reset-password
  app.post("/api/auth/reset-password", resetLimiter, async (req: Request, res: Response) => {
    const { email, code, newPassword } = req.body ?? {};

    if (!email || !code || !newPassword || typeof email !== "string") {
      res.status(400).json({ error: "Email, código e nova senha são obrigatórios." });
      return;
    }
    if (typeof newPassword !== "string" || newPassword.length < 8) {
      res.status(400).json({ error: "Senha deve ter no mínimo 8 caracteres." });
      return;
    }

    const db = await getDb();
    if (!db) { res.status(500).json({ error: "Banco de dados não disponível." }); return; }

    const rejectCode = () => res.status(400).json({ error: "Código inválido ou expirado." });

    try {
      const normalizedEmail = email.toLowerCase().trim();
      const submitted = String(code).trim();
      const now = new Date();

      // Só o código mais recente e ainda válido é aceito
      const [tokenRow] = await db.select().from(passwordResetTokens)
        .where(and(
          eq(passwordResetTokens.email, normalizedEmail),
          gt(passwordResetTokens.expiresAt, now),
          isNull(passwordResetTokens.usedAt),
        ))
        .orderBy(desc(passwordResetTokens.createdAt), desc(passwordResetTokens.id))
        .limit(1);

      if (!tokenRow) {
        rejectCode();
        return;
      }

      // Reserva uma tentativa ANTES de comparar, de forma atômica: palpites
      // concorrentes não conseguem passar de MAX_RESET_ATTEMPTS comparações.
      // A última tentativa permitida já invalida o código se estiver errada.
      const [reserved] = await db.update(passwordResetTokens)
        .set({ attempts: sql`${passwordResetTokens.attempts} + 1` })
        .where(and(
          eq(passwordResetTokens.id, tokenRow.id),
          isNull(passwordResetTokens.usedAt),
          lt(passwordResetTokens.attempts, MAX_RESET_ATTEMPTS),
        ))
        .returning({ attempts: passwordResetTokens.attempts });
      if (!reserved) {
        rejectCode();
        return;
      }

      const matches = tokenRow.codeHash
        ? safeEqualHex(tokenRow.codeHash, hashResetCode(normalizedEmail, submitted))
        : tokenRow.code === submitted; // tokens antigos, gravados em texto puro

      if (!matches) {
        if (reserved.attempts >= MAX_RESET_ATTEMPTS) {
          await db.update(passwordResetTokens)
            .set({ usedAt: now })
            .where(and(eq(passwordResetTokens.id, tokenRow.id), isNull(passwordResetTokens.usedAt)));
        }
        rejectCode();
        return;
      }

      const passwordHash = await hashPassword(newPassword);
      const consumed = await db.transaction(async (tx) => {
        // Marca como usado só se ainda não foi (evita uso duplo concorrente)
        const marked = await tx.update(passwordResetTokens)
          .set({ usedAt: now })
          .where(and(eq(passwordResetTokens.id, tokenRow.id), isNull(passwordResetTokens.usedAt)))
          .returning({ id: passwordResetTokens.id });
        if (marked.length === 0) return false;
        await tx.update(users)
          .set({ passwordHash, updatedAt: now })
          .where(eq(users.email, normalizedEmail));
        return true;
      });

      if (!consumed) {
        rejectCode();
        return;
      }
      res.json({ success: true });
    } catch (error) {
      console.error("[LocalAuth] Reset password failed:", error);
      res.status(500).json({ error: "Erro ao redefinir senha." });
    }
  });

  // POST /api/auth/login
  app.post("/api/auth/login", loginLimiter, async (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};

    // Só strings: um array em "email" escaparia do limite por e-mail do rate limit
    if (!email || !password || typeof email !== "string" || typeof password !== "string") {
      res.status(400).json({ error: "Email e senha são obrigatórios." });
      return;
    }

    const db = await getDb();
    if (!db) {
      res.status(500).json({ error: "Banco de dados não disponível." });
      return;
    }

    try {
      const normalizedEmail = email.toLowerCase().trim();

      const [found] = await db
        .select()
        .from(users)
        .where(eq(users.email, normalizedEmail))
        .limit(1);

      if (!found || !found.passwordHash) {
        res.status(401).json({ error: "Email ou senha incorretos." });
        return;
      }

      const valid = await verifyPassword(password, found.passwordHash);
      if (!valid) {
        res.status(401).json({ error: "Email ou senha incorretos." });
        return;
      }
      const user = await ensureOwnerRole(found);

      await db
        .update(users)
        .set({ lastSignedIn: new Date() })
        .where(eq(users.openId, user.openId));

      const token = await sdk.signSession(
        { openId: user.openId, appId: ENV.appId || "local", name: user.name ?? "" },
        { expiresInMs: ONE_YEAR_MS },
      );

      const cookieOptions = getSessionCookieOptions(req);
      res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: ONE_YEAR_MS });

      res.json({ token, user: buildUserResponse(user) });
    } catch (error) {
      console.error("[LocalAuth] Login failed:", error);
      res.status(500).json({ error: "Erro ao fazer login." });
    }
  });
}
