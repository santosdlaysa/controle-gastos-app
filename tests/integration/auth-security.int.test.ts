import type { AddressInfo } from "net";
import type { Server } from "http";
import { eq } from "drizzle-orm";
import express from "express";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { passwordResetTokens } from "../../drizzle/schema";
import { ENV } from "../../server/_core/env";
import { hashResetCode, MAX_RESET_ATTEMPTS, registerLocalAuthRoutes } from "../../server/_core/local-auth";
import { resetRateLimits } from "../../server/_core/rate-limit";
import { getDb } from "../../server/db";
import { describeDb, setupTestDb } from "../helpers/test-db";

describeDb("rotas de autenticação: rate limit e reset de senha", () => {
  setupTestDb();

  let server: Server;
  let baseUrl = "";
  const originalEnv = { ...ENV };

  beforeAll(async () => {
    ENV.resendApiKey = ""; // nunca envia e-mail real nos testes
    ENV.cookieSecret = "segredo-de-teste";
    const app = express();
    app.use(express.json());
    registerLocalAuthRoutes(app);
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

  const register = async (email: string, password = "senha-forte-1") => {
    const res = await post("/api/auth/register", { email, password });
    expect(res.status).toBe(201);
    return res.json();
  };

  it("cadastro e login devolvem o papel (role) do usuário", async () => {
    const body = await register("papel@teste.dev");
    expect(body.user.role).toBe("user");
    const login = await post("/api/auth/login", { email: "papel@teste.dev", password: "senha-forte-1" });
    expect((await login.json()).user.role).toBe("user");
  });

  it("login: bloqueia após 10 tentativas por e-mail (429 + Retry-After)", async () => {
    await register("alvo@teste.dev");
    resetRateLimits();
    for (let i = 0; i < 10; i++) {
      const res = await post("/api/auth/login", { email: "alvo@teste.dev", password: "errada-123" });
      expect(res.status).toBe(401);
    }
    const blocked = await post("/api/auth/login", { email: "ALVO@teste.dev", password: "senha-forte-1" });
    expect(blocked.status).toBe(429);
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect((await blocked.json()).error).toMatch(/Muitas tentativas/);
  });

  it("login: bloqueia por IP mesmo trocando de e-mail", async () => {
    for (let i = 0; i < 30; i++) {
      await post("/api/auth/login", { email: `x${i}@teste.dev`, password: "qualquer-1" });
    }
    expect((await post("/api/auth/login", { email: "novo@teste.dev", password: "qualquer-1" })).status).toBe(429);
  });

  it("register, forgot-password e reset-password também têm limite", async () => {
    for (let i = 0; i < 5; i++) await post("/api/auth/forgot-password", { email: "f@teste.dev" });
    expect((await post("/api/auth/forgot-password", { email: "f@teste.dev" })).status).toBe(429);

    for (let i = 0; i < 5; i++) await post("/api/auth/register", { email: "r@teste.dev", password: "curta" });
    expect((await post("/api/auth/register", { email: "r@teste.dev", password: "curta" })).status).toBe(429);

    for (let i = 0; i < 10; i++) await post("/api/auth/reset-password", { email: "z@teste.dev", code: "000000", newPassword: "nova-senha-1" });
    expect((await post("/api/auth/reset-password", { email: "z@teste.dev", code: "000000", newPassword: "nova-senha-1" })).status).toBe(429);
  });

  it("forgot-password grava só o hash do código (nunca o código puro)", async () => {
    await register("hash@teste.dev");
    expect((await post("/api/auth/forgot-password", { email: "hash@teste.dev" })).status).toBe(200);
    const db = (await getDb())!;
    const rows = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.email, "hash@teste.dev"));
    expect(rows).toHaveLength(1);
    expect(rows[0].code).toBeNull();
    expect(rows[0].codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("código de reset é invalidado após N erros, mesmo que depois venha o certo", async () => {
    await register("reset@teste.dev");
    const db = (await getDb())!;
    await db.insert(passwordResetTokens).values({
      email: "reset@teste.dev",
      codeHash: hashResetCode("reset@teste.dev", "123456"),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });

    for (let i = 0; i < MAX_RESET_ATTEMPTS; i++) {
      const res = await post("/api/auth/reset-password", { email: "reset@teste.dev", code: "654321", newPassword: "nova-senha-1" });
      expect(res.status).toBe(400);
    }
    const res = await post("/api/auth/reset-password", { email: "reset@teste.dev", code: "123456", newPassword: "nova-senha-1" });
    expect(res.status).toBe(400);

    const [row] = await db.select().from(passwordResetTokens).where(eq(passwordResetTokens.email, "reset@teste.dev"));
    expect(row.attempts).toBe(MAX_RESET_ATTEMPTS);
    expect(row.usedAt).not.toBeNull();
    // A senha antiga continua valendo
    expect((await post("/api/auth/login", { email: "reset@teste.dev", password: "senha-forte-1" })).status).toBe(200);
  });

  it("código certo troca a senha uma única vez", async () => {
    await register("ok@teste.dev");
    const db = (await getDb())!;
    await db.insert(passwordResetTokens).values({
      email: "ok@teste.dev",
      codeHash: hashResetCode("ok@teste.dev", "000042"),
      expiresAt: new Date(Date.now() + 10 * 60_000),
    });
    const body = { email: "ok@teste.dev", code: "000042", newPassword: "senha-nova-99" };
    const [first, second] = await Promise.all([post("/api/auth/reset-password", body), post("/api/auth/reset-password", body)]);
    expect([first.status, second.status].sort()).toEqual([200, 400]);
    expect((await post("/api/auth/login", { email: "ok@teste.dev", password: "senha-nova-99" })).status).toBe(200);
  });
});
