import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { passwordResetTokens } from "../../drizzle/schema";
import { COOKIE_NAME } from "../../shared/const";
import { appRouter } from "../../server/routers";
import { getDb } from "../../server/db";
import { createTestUser, describeDb, fakeContext, setupTestDb, callerFor } from "../helpers/test-db";

/** Tabelas com dados de usuário: ao criar uma nova, inclua aqui e em profile.deleteAccount. */
const USER_TABLES = [
  "expenses", "incomes", "budgets", "category_budgets", "uber_earnings", "banks", "debtors", "user_categories",
  "payroll_deductions", "revenues", "revenue_receipts", "expense_recurrences",
  "credit_card_invoices", "credit_card_payments", "card_credits",
  "budget_defaults", "category_budget_defaults",
  "financial_goals", "goal_contributions", "goal_monthly_targets",
];

async function countRows(table: string, column: string, value: string | number) {
  const db = (await getDb())!;
  const rows = await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.identifier(table)} WHERE ${sql.identifier(column)} = ${value}`);
  return (rows as unknown as { n: number }[])[0].n;
}

describeDb("profile.deleteAccount", () => {
  setupTestDb();

  it("cobre todas as tabelas que têm userId", async () => {
    const db = (await getDb())!;
    const rows = (await db.execute(sql`
      SELECT table_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'userId' ORDER BY table_name
    `)) as unknown as { table_name: string }[];
    expect(rows.map((r) => r.table_name).sort()).toEqual([...USER_TABLES].sort());
  });

  it("apaga todos os dados do usuário e só dele", async () => {
    const db = (await getDb())!;
    const victim = await createTestUser();
    const other = await createTestUser();

    for (const user of [victim, other]) {
      const api = callerFor(user);
      const bank = await api.bank.create({ name: "Banco", debitBalance: 10 });
      const goal = await api.goal.upsert({ name: "Reserva", kind: "emergency", targetAmountCents: 10_000, initialAmountCents: 300, bankId: bank.id });
      await api.goal.contribute({ goalId: goal.id, amountCents: 100, date: "2026-01-03", clientRequestId: `aporte-${user.id}` });
      await api.goal.setMonthlyTarget({ goalId: goal.id, competence: "2026-01", amountCents: 100 });
      await api.debtor.create({ name: "Devedor", totalOwed: 1 });
      await api.category.getAll(); // cria as categorias padrão
      await api.income.update({ salary: 1, vale: 0, other: 0 });
      await api.income.upsertDeduction({ description: "Consignado", nature: "consignado", amountCents: 100, startMonth: "2026-01" });
      const rec = await api.income.upsertRevenue({ description: "Aluguel", kind: "recurring", amountCents: 100, startMonth: "2026-01" });
      await api.income.markReceived({ revenueId: rec.id, competence: "2026-01", receivedDate: "2026-01-05", amountCents: 100, adjustBalance: false });
      await api.budget.updateTotal({ month: "2026-01", totalBudget: 1 });
      await api.budget.updateCategories({ month: "2026-01", budgets: [{ category: "lazer", amount: 1 }] });
      await api.budget.updateDefaults({ totalBudgetCents: 100, categories: [{ category: "lazer", amountCents: 100 }] });
      await api.uberEarnings.create({ description: "Corrida", category: "corrida", entryType: "ganho", value: 1, date: "2026-01-01", month: "2026-01" });
      await api.expense.create({ name: "x", category: "outro", value: 1, date: "2026-01-01", month: "2026-01", bank: "Banco" });
      const recurrence = await api.recurrence.create({ name: "Academia", category: "saude", amountCents: 9_990, startMonth: "2026-01" });
      const [occurrence] = (await api.expense.getByMonth({ month: "2026-02" })).filter((e) => e.recurrenceId === recurrence.id);
      await api.expense.delete({ id: occurrence.id }); // grava um mês pulado
      const card = await api.bank.create({ name: "Cartão", isCredit: true, closingDay: 5, dueDay: 12 });
      await api.expense.create({ name: "Compra", category: "outro", value: 50, date: "2026-01-02T12:00:00.000Z", month: "2026-01", bank: "Cartão", paymentType: "credit" });
      await api.card.addCredit({ bankId: card.id, competence: "2026-01", kind: "refund", amountCents: 500, description: "Estorno" });
      await api.card.payInvoice({ bankId: card.id, competence: "2026-01", amountCents: 1000, paidAt: "2026-01-12", clientRequestId: `pagamento-${user.id}` });
      await db.insert(passwordResetTokens).values({ email: user.email!, codeHash: "ab", expiresAt: new Date(Date.now() + 60_000) });
    }

    const { ctx, cleared } = fakeContext(victim);
    await appRouter.createCaller(ctx).profile.deleteAccount();
    expect(cleared).toContain(COOKIE_NAME);

    for (const table of USER_TABLES) {
      expect(await countRows(table, "userId", victim.id), table).toBe(0);
      expect(await countRows(table, "userId", other.id), table).toBeGreaterThan(0);
    }
    const recurrenceIds = async (userId: number) =>
      (await db.execute(sql`SELECT id FROM expense_recurrences WHERE "userId" = ${userId}`)) as unknown as { id: number }[];
    const [otherRec] = await recurrenceIds(other.id);
    expect(await countRows("expense_recurrence_skips", "recurrenceId", otherRec.id)).toBe(1);
    const skipsLeft = (await db.execute(sql`SELECT count(*)::int AS n FROM expense_recurrence_skips`)) as unknown as { n: number }[];
    expect(skipsLeft[0].n).toBe(1);
    expect(await countRows("users", "id", victim.id)).toBe(0);
    expect(await countRows("users", "id", other.id)).toBe(1);
    expect(await countRows("password_reset_tokens", "email", victim.email!)).toBe(0);
    expect(await countRows("password_reset_tokens", "email", other.email!)).toBe(1);
  });
});
