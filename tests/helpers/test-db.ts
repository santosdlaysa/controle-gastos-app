import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe } from "vitest";
import { users, type User } from "../../drizzle/schema";
import { ensureSchema } from "../../server/db-migrate";
import { closeDb, getDb } from "../../server/db";
import { appRouter } from "../../server/routers";
import type { TrpcContext } from "../../server/_core/context";

// tests/setup.ts já apontou DATABASE_URL para TEST_DATABASE_URL (nunca para o .env)
const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  console.warn(
    "[tests] TEST_DATABASE_URL não definido: testes de integração PULADOS. " +
      "Rode `pnpm test:db` e defina TEST_DATABASE_URL=postgres://postgres:test@localhost:54329/orgenyx_test",
  );
}

/** describe que só roda com o Postgres local de testes configurado. */
export const describeDb = describe.skipIf(!TEST_DATABASE_URL);

function assertLocalDatabase(url: string) {
  const { hostname } = new URL(url);
  if (!["localhost", "127.0.0.1", "::1"].includes(hostname)) {
    throw new Error(`TEST_DATABASE_URL deve apontar para um Postgres local (recebido host "${hostname}")`);
  }
}

/** Esvazia todas as tabelas do schema, exceto o registro de backfills. */
export async function truncateAll(): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("DB de teste indisponível");
  const rows = (await db.execute(sql`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'app_migrations'
  `)) as unknown as { tablename: string }[];
  if (rows.length === 0) return;
  const tables = rows.map((r) => `"${r.tablename}"`).join(", ");
  await db.execute(sql.raw(`TRUNCATE ${tables} RESTART IDENTITY`));
}

/** Linhas de todas as tabelas do schema (exceto o registro de backfills): prova de que nada foi gravado. */
export async function countAll(): Promise<Record<string, number>> {
  const db = await getDb();
  if (!db) throw new Error("DB de teste indisponível");
  const tables = (await db.execute(sql`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'app_migrations' ORDER BY tablename
  `)) as unknown as { tablename: string }[];
  const out: Record<string, number> = {};
  for (const { tablename } of tables) {
    const rows = (await db.execute(sql.raw(`SELECT count(*)::int AS n FROM "${tablename}"`))) as unknown as { n: number }[];
    out[tablename] = rows[0].n;
  }
  return out;
}

/**
 * Antes do arquivo: aplica o schema com o mesmo ensureSchema do boot, DUAS
 * vezes (prova de idempotência), e limpa os dados. Depois: fecha o pool.
 */
export function setupTestDb(): void {
  beforeAll(async () => {
    const url = TEST_DATABASE_URL!;
    assertLocalDatabase(url);
    await closeDb();
    await ensureSchema(url);
    await ensureSchema(url);
    await truncateAll();
  });
  afterAll(async () => {
    await closeDb();
  });
}

let userSeq = 0;

export async function createTestUser(overrides: Partial<typeof users.$inferInsert> = {}): Promise<User> {
  const db = await getDb();
  if (!db) throw new Error("DB de teste indisponível");
  userSeq += 1;
  const email = overrides.email ?? `user${userSeq}-${Date.now()}@teste.dev`;
  const [user] = await db
    .insert(users)
    .values({ openId: `email:${email}`, email, name: `Usuário ${userSeq}`, loginMethod: "email", ...overrides })
    .returning();
  return user;
}

export function fakeContext(user: User | null) {
  const cleared: string[] = [];
  const ctx = {
    req: { headers: {}, protocol: "http", hostname: "localhost" },
    res: {
      clearCookie: (name: string) => cleared.push(name),
      cookie: () => undefined,
    },
    user,
  } as unknown as TrpcContext;
  return { ctx, cleared };
}

/** Cliente tRPC chamando o router direto, como o usuário informado. */
export function callerFor(user: User | null) {
  return appRouter.createCaller(fakeContext(user).ctx);
}
