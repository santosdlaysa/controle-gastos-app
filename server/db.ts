import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { InsertUser, User, users } from "../drizzle/schema";
import { ENV } from "./_core/env";

let _db: ReturnType<typeof drizzle> | null = null;
let _client: ReturnType<typeof postgres> | null = null;

export type Db = ReturnType<typeof drizzle>;
/** Transação do drizzle (mesma API de query que Db). */
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Postgres gerenciado (Render) exige SSL; o Postgres local de testes (Docker)
 * não tem SSL habilitado.
 */
export function pgSslOption(databaseUrl: string): false | { rejectUnauthorized: false } {
  try {
    const { hostname, searchParams } = new URL(databaseUrl);
    if (searchParams.get("sslmode") === "disable") return false;
    if (hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1") return false;
  } catch {
    // URL não parseável: mantém o comportamento padrão (SSL)
  }
  return { rejectUnauthorized: false };
}

// Lazily create the drizzle instance so local tooling can run without a DB.
export async function getDb() {
  if (!_db && process.env.DATABASE_URL) {
    try {
      const client = postgres(process.env.DATABASE_URL, {
        ssl: pgSslOption(process.env.DATABASE_URL),
        onnotice: () => {},
        // postgres() is lazy: it does NOT connect here, only on the first query.
        // Without these, an unreachable DB makes every query hang until the
        // platform gateway kills the request (~35s → 502). With a connect
        // timeout the query rejects quickly and the route returns a clean 500.
        connect_timeout: 10, // seconds to establish a connection
        idle_timeout: 20, // close idle conns (free-tier friendly)
        // A Home abre ~20 requisições ao mesmo tempo; com 5 conexões elas faziam fila
        max: 15,
      });
      _client = client;
      _db = drizzle(client);
    } catch (error) {
      console.warn("[Database] Failed to connect:", error);
      _db = null;
    }
  }
  return _db;
}

/** Encerra o pool de conexões (usado pelos testes de integração). */
export async function closeDb(): Promise<void> {
  const client = _client;
  _client = null;
  _db = null;
  if (client) await client.end({ timeout: 5 });
}

/**
 * O dono do app (OWNER_OPEN_ID) é sempre admin. Garante isso no banco e no
 * objeto retornado, independentemente de como ele entrou (e-mail, OAuth ou
 * token gerado pelo painel web).
 */
export async function ensureOwnerRole<T extends Pick<User, "openId" | "role">>(user: T): Promise<T> {
  if (!ENV.ownerOpenId || user.openId !== ENV.ownerOpenId || user.role === "admin") return user;
  const db = await getDb();
  if (db) {
    await db.update(users).set({ role: "admin" }).where(eq(users.openId, user.openId));
  }
  return { ...user, role: "admin" };
}

export async function upsertUser(user: InsertUser): Promise<void> {
  if (!user.openId) {
    throw new Error("User openId is required for upsert");
  }

  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot upsert user: database not available");
    return;
  }

  try {
    const values: InsertUser = { openId: user.openId };
    const updateSet: Record<string, unknown> = {};

    const textFields = ["name", "email", "loginMethod"] as const;
    type TextField = (typeof textFields)[number];

    const assignNullable = (field: TextField) => {
      const value = user[field];
      if (value === undefined) return;
      const normalized = value ?? null;
      values[field] = normalized;
      updateSet[field] = normalized;
    };

    textFields.forEach(assignNullable);

    if (user.lastSignedIn !== undefined) {
      values.lastSignedIn = user.lastSignedIn;
      updateSet.lastSignedIn = user.lastSignedIn;
    }
    if (user.role !== undefined) {
      values.role = user.role;
      updateSet.role = user.role;
    } else if (user.openId === ENV.ownerOpenId) {
      values.role = "admin";
      updateSet.role = "admin";
    }

    if (!values.lastSignedIn) {
      values.lastSignedIn = new Date();
    }

    if (Object.keys(updateSet).length === 0) {
      updateSet.lastSignedIn = new Date();
    }

    await db
      .insert(users)
      .values(values)
      .onConflictDoUpdate({ target: users.openId, set: updateSet });
  } catch (error) {
    console.error("[Database] Failed to upsert user:", error);
    throw error;
  }
}

export async function getUserByOpenId(openId: string) {
  const db = await getDb();
  if (!db) {
    console.warn("[Database] Cannot get user: database not available");
    return undefined;
  }

  const result = await db.select().from(users).where(eq(users.openId, openId)).limit(1);
  return result.length > 0 ? result[0] : undefined;
}
