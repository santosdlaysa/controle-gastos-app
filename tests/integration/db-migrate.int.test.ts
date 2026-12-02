import { eq } from "drizzle-orm";
import { expect, it } from "vitest";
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
});
