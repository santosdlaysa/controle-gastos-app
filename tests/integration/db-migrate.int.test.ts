import { eq, is, sql } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { expect, it } from "vitest";
import * as schema from "../../drizzle/schema";
import { banks } from "../../drizzle/schema";
import { ensureSchema } from "../../server/db-migrate";
import { getDb } from "../../server/db";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

describeDb("ensureSchema", () => {
  setupTestDb();

  it("é idempotente e não reaplica backfills a cada boot", async () => {
    const api = callerFor(await createTestUser());
    const bank = await api.bank.create({ name: "Cartão" });
    await api.expense.create({ name: "x", category: "outro", value: 1, date: "2026-01-01", month: "2026-01", bank: "Cartão", paymentType: "credit" });

    // O usuário marca o banco como conta de débito; um novo boot não pode desfazer
    await api.bank.updateLimits({ id: bank.id, isCredit: false });
    await ensureSchema(process.env.TEST_DATABASE_URL!);
    await ensureSchema(process.env.TEST_DATABASE_URL!);

    const db = (await getDb())!;
    const [row] = await db.select().from(banks).where(eq(banks.id, bank.id));
    expect(row.isCredit).toBe(false);
  });

  it("toda tabela e coluna declarada no Drizzle existe no banco criado pelo ensureSchema", async () => {
    const db = (await getDb())!;
    const rows = (await db.execute(sql`
      SELECT table_name, column_name, is_nullable FROM information_schema.columns WHERE table_schema = 'public'
    `)) as unknown as { table_name: string; column_name: string; is_nullable: string }[];
    const inDb = new Map(rows.map((r) => [`${r.table_name}.${r.column_name}`, r.is_nullable === "YES"]));

    const missing: string[] = [];
    const nullability: string[] = [];
    const tables: string[] = [];
    for (const value of Object.values(schema)) {
      if (!is(value, PgTable)) continue;
      const config = getTableConfig(value);
      tables.push(config.name);
      for (const col of config.columns) {
        const key = `${config.name}.${col.name}`;
        if (!inDb.has(key)) missing.push(key);
        // NOT NULL no Drizzle precisa ser NOT NULL no banco (senão o tipo mente para o app)
        else if (col.notNull && inDb.get(key)) nullability.push(key);
      }
    }
    expect(tables).toEqual(expect.arrayContaining(["expenses", "credit_card_invoices", "financial_goals", "revenues"]));
    expect(missing).toEqual([]);
    expect(nullability).toEqual([]);
  });
});
