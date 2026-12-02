import { sql } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { getDb } from "../../server/db";
import { ensureSchema } from "../../server/db-migrate";
import { addMonths, daysInMonth, todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const TODAY = todayISO();
const NOW = TODAY.slice(0, 7);
const NEXT = addMonths(NOW, 1);

describeDb("orçamento padrão + ajuste do mês (router budget)", () => {
  setupTestDb();

  let user: User;
  let api: ReturnType<typeof callerFor>;

  beforeEach(async () => {
    user = await createTestUser();
    api = callerFor(user);
  });

  it("padrão vale para todo mês; ajuste do mês vence e não apaga o padrão", async () => {
    await api.budget.updateDefaults({
      totalBudgetCents: 500_000,
      variableBudgetCents: 150_050,
      safetyMarginCents: 20_000,
      categories: [
        { category: "lazer", amountCents: 30_000 },
        { category: "saude", amountCents: 10_000 },
      ],
    });
    await api.budget.updateMonth({ month: NOW, variableBudgetCents: 90_000, categories: [{ category: "lazer", amountCents: 5_000 }] });

    const now = (await api.budget.get({ month: NOW })).resolved;
    expect(now).toMatchObject({ totalBudgetCents: 500_000, totalSource: "default", variableBudgetCents: 90_000, variableSource: "month" });
    expect(now.categories).toEqual([
      { category: "lazer", budgetCents: 5_000, source: "month" },
      { category: "saude", budgetCents: 10_000, source: "default" },
    ]);

    // O mês seguinte não "perde" o orçamento: usa o padrão
    const next = (await api.budget.get({ month: NEXT })).resolved;
    expect(next).toMatchObject({ totalBudgetCents: 500_000, variableBudgetCents: 150_050, variableSource: "default" });
    expect(next.categories.map((c) => [c.category, c.budgetCents, c.source])).toEqual([
      ["lazer", 30_000, "default"],
      ["saude", 10_000, "default"],
    ]);

    const defaults = await api.budget.getDefaults();
    expect(defaults).toMatchObject({ totalBudgetCents: 500_000, variableBudgetCents: 150_050, safetyMarginCents: 20_000 });
    expect(defaults.categories).toHaveLength(2);

    // Remover o ajuste: o mês volta ao padrão; o padrão continua intacto
    await api.budget.updateMonth({ month: NOW, variableBudgetCents: null, categories: [{ category: "lazer", amountCents: null }] });
    const back = (await api.budget.get({ month: NOW })).resolved;
    expect(back).toMatchObject({ variableBudgetCents: 150_050, variableSource: "default" });
    expect(back.categories.find((c) => c.category === "lazer")).toEqual({ category: "lazer", budgetCents: 30_000, source: "default" });
    expect((await api.budget.getDefaults()).categories).toHaveLength(2);
  });

  it("procedures antigas continuam gravando só o mês, sem tocar no padrão", async () => {
    await api.budget.updateDefaults({ totalBudgetCents: 100_000, categories: [{ category: "lazer", amountCents: 1_000 }] });
    await api.budget.updateTotal({ month: NOW, totalBudget: 2500.5 });
    await api.budget.updateCategories({ month: NOW, budgets: [{ category: "saude", amount: 12.34 }] });
    // incomeOverride cria a linha do mês com total 0 = não definido
    await api.budget.updateIncomeOverride({ month: NEXT, incomeOverride: 3000 });

    const got = await api.budget.get({ month: NOW });
    expect(got.budget?.totalBudget).toBe("2500.50");
    expect(got.resolved).toMatchObject({ totalBudgetCents: 250_050, totalSource: "month" });
    expect(got.resolved.categories.map((c) => [c.category, c.budgetCents, c.source])).toEqual([
      ["lazer", 1_000, "default"],
      ["saude", 1_234, "month"],
    ]);
    expect((await api.budget.get({ month: NEXT })).resolved).toMatchObject({ totalBudgetCents: 100_000, totalSource: "default" });
    expect(await api.budget.getDefaults()).toMatchObject({ totalBudgetCents: 100_000, categories: [{ category: "lazer", amountCents: 1_000 }] });

    // Remover o total do mês preserva o incomeOverride da linha
    await api.budget.updateMonth({ month: NEXT, totalBudgetCents: null });
    expect((await api.budget.get({ month: NEXT })).budget?.incomeOverride).toBe("3000.00");
  });

  it("valida entrada: centavos inteiros, sem negativos e sem categoria repetida", async () => {
    await expect(api.budget.updateDefaults({ totalBudgetCents: 10.5 })).rejects.toThrow();
    await expect(api.budget.updateDefaults({ safetyMarginCents: -1 })).rejects.toThrow();
    await expect(
      api.budget.updateMonth({ month: NOW, categories: [{ category: "lazer", amountCents: 1 }, { category: "lazer", amountCents: 2 }] }),
    ).rejects.toThrow(/repetida/);
    await expect(api.budget.updateMonth({ month: "2026-13" })).rejects.toThrow();
  });

  it("getStatus: utilizado, restante e limite seguro com saldo, fatura e margem", async () => {
    const bank = await api.bank.create({ name: "Conta", debitBalance: 3000 });
    await api.bank.create({ name: "Cartão", isCredit: true }); // sem ciclo: a fatura é o mês da compra
    await api.budget.updateDefaults({ variableBudgetCents: 100_000, safetyMarginCents: 10_000, totalBudgetCents: 400_000 });

    // Variável no débito: já sai do saldo (3000 → 2800)
    await api.expense.create({ name: "Mercado", category: "alimentacao", value: 200, date: `${TODAY}T12:00:00.000Z`, month: NOW, bank: "Conta", paymentType: "debit", expenseType: "variable" });
    // Variável no crédito: conta no gasto variável e na fatura do mês
    await api.expense.create({ name: "Restaurante", category: "lazer", value: 500, date: `${TODAY}T12:00:00.000Z`, month: NOW, bank: "Cartão", paymentType: "credit", expenseType: "variable" });
    // Fixa sem conta (dinheiro/empréstimo), paga
    await api.expense.create({ name: "Aluguel", category: "moradia", value: 1000, date: `${NOW}-01T12:00:00.000Z`, month: NOW, paid: true, expenseType: "fixed" });

    const s = await api.budget.getStatus({ month: NOW });
    expect(s.totalSpentCents).toBe(170_000);
    expect(s.totalRemainingCents).toBe(230_000);
    expect(s.fixedSpentCents).toBe(100_000);
    expect(s.variableSpentCents).toBe(70_000);
    expect(s.variableRemainingCents).toBe(30_000);
    expect(s.cash).toMatchObject({ realBalanceCents: 280_000, pendingOutCents: 50_000, pendingInCents: 0, plannedGoalsCents: 0 });
    // 2800 − 500 (fatura) − 100 (margem) = 2200; limite = min(300, 2200)
    expect(s.cashAvailableCents).toBe(220_000);
    expect(s.safeBasis).toBe("cash_and_budget");
    expect(s.safeToSpendCents).toBe(30_000);
    const r = daysInMonth(NOW) - parseInt(TODAY.slice(8, 10), 10) + 1;
    expect(s.daysRemaining).toBe(r);
    expect(s.dailyLimitCents).toBe(Math.floor(30_000 / r));
    expect(s.weeklyLimitCents).toBe(Math.floor(30_000 / r) * Math.min(7, r));
    expect(s.exceeded).toBe(false);
    expect(bank.id).toBeGreaterThan(0);

    // Mês futuro: sem saldo real projetado, usa só o orçamento variável
    const future = await api.budget.getStatus({ month: NEXT });
    expect(future).toMatchObject({ safeBasis: "budget", safeToSpendCents: 100_000, cash: null });
  });

  it("isolamento: outro usuário não vê o orçamento nem os gastos", async () => {
    await api.budget.updateDefaults({ totalBudgetCents: 999_00, variableBudgetCents: 500_00 });
    await api.expense.create({ name: "x", category: "lazer", value: 10, date: `${TODAY}T12:00:00.000Z`, month: NOW, expenseType: "variable" });
    const other = callerFor(await createTestUser());
    const s = await other.budget.getStatus({ month: NOW });
    expect(s).toMatchObject({ totalBudgetCents: null, variableBudgetCents: null, totalSpentCents: 0, categories: [] });
    expect(await other.budget.getDefaults()).toMatchObject({ totalBudgetCents: null, categories: [] });
  });

  it("backfill: último orçamento vira padrão uma vez, sem sobrescrever nem apagar meses", async () => {
    const db = (await getDb())!;
    const legacy = await createTestUser();
    const la = callerFor(legacy);
    await la.budget.updateTotal({ month: "2026-01", totalBudget: 1000 });
    await la.budget.updateTotal({ month: "2026-03", totalBudget: 1500 });
    await la.budget.updateIncomeOverride({ month: "2026-05", incomeOverride: 10 }); // total 0: ignorado
    await la.budget.updateCategories({ month: "2026-02", budgets: [{ category: "lazer", amount: 50 }] });
    await la.budget.updateCategories({ month: "2026-03", budgets: [{ category: "saude", amount: 70 }, { category: "lazer", amount: 80 }] });

    const withDefaults = await createTestUser();
    const wa = callerFor(withDefaults);
    await wa.budget.updateTotal({ month: "2026-03", totalBudget: 1500 });
    await wa.budget.updateDefaults({ totalBudgetCents: 123_00 });

    const rerun = async () => {
      await db.execute(sql`DELETE FROM app_migrations WHERE name = '2026-12-budget-defaults'`);
      await ensureSchema(process.env.TEST_DATABASE_URL!);
    };
    await rerun();

    const d = await la.budget.getDefaults();
    expect(d.totalBudgetCents).toBe(150_000);
    expect(d.categories.sort((a, b) => a.category.localeCompare(b.category))).toEqual([
      { category: "lazer", amountCents: 8_000 },
      { category: "saude", amountCents: 7_000 },
    ]);
    expect((await wa.budget.getDefaults()).totalBudgetCents).toBe(123_00);
    // Meses continuam como estavam
    expect((await la.budget.get({ month: "2026-02" })).categoryBudgets).toHaveLength(1);
    expect((await la.budget.get({ month: "2026-01" })).budget?.totalBudget).toBe("1000.00");

    // Rodar de novo não sobrescreve o padrão que o usuário mudou depois
    await la.budget.updateDefaults({ totalBudgetCents: 200_000, categories: [{ category: "saude", amountCents: null }] });
    await rerun();
    const again = await la.budget.getDefaults();
    expect(again.totalBudgetCents).toBe(200_000);
    expect(again.categories).toEqual([{ category: "lazer", amountCents: 8_000 }]);
  });
});
