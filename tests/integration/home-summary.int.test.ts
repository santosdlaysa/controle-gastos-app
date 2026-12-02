import { beforeEach, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { addMonths, todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const TODAY = todayISO();
const NOW = TODAY.slice(0, 7);
const M1 = addMonths(NOW, 1);
const PAST = addMonths(NOW, -2);

describeDb("Home (planning.getMonthSummary)", () => {
  setupTestDb();

  let user: User;
  let api: ReturnType<typeof callerFor>;

  beforeEach(async () => {
    user = await createTestUser();
    api = callerFor(user);
  });

  it("valida a competência e o horizonte", async () => {
    await expect(api.planning.getMonthSummary({ month: "2026-13" })).rejects.toThrow();
    await expect(api.planning.getMonthSummary({ month: addMonths(NOW, 35) })).rejects.toThrow(/até 34 meses à frente/);
    const far = await api.planning.getMonthSummary({ month: addMonths(NOW, 34) });
    expect(far.period).toBe("future");
    expect(far.forecast).not.toBeNull();
    expect(far.nextMonthClosingCents).not.toBeNull();
  });

  it("compra no cartão fica na fatura, não em \"a pagar\" (sem contar duas vezes)", async () => {
    const card = await api.bank.create({ name: "Visa", isCredit: true, creditLimit: 3000 });
    await api.expense.create({ name: "Mercado", category: "alimentacao", value: 250.4, date: `${NOW}-05T12:00:00.000Z`, month: NOW, bank: "Visa", paymentType: "credit" });
    await api.expense.create({ name: "Gás", category: "moradia", value: 120, date: `${NOW}-05T12:00:00.000Z`, month: NOW });

    const r = await api.planning.getMonthSummary({ month: NOW });
    expect(r.cards.names).toEqual(["Visa"]);
    expect(r.expenses).toEqual({
      count: 2,
      totalCents: 25_040 + 12_000,
      paidCount: 0,
      paidCents: 0,
      pendingCount: 1,
      pendingCents: 12_000,
      onCardCount: 1,
      onCardCents: 25_040,
    });
    // A mesma compra aparece só como fatura
    const invoiced = r.upcomingInvoices.filter((i) => i.bankId === card.id).reduce((sum, i) => sum + i.remainingCents, 0);
    expect(invoiced).toBe(25_040);
  });

  it("saldo real, previsto, despesas do mês e do seguinte e marcar como paga", async () => {
    await api.bank.create({ name: "Conta", debitBalance: 2000 });
    await api.bank.create({ name: "Cartão", isCredit: true, creditLimit: 5000 });
    // Sem dia do salário: o do mês atual já conta como recebido
    await api.income.updateProfile({ salaryMode: "net", netCents: 300_000, salaryDay: null });
    // Despesa sem conta (dinheiro), no fim do mês: pendente e confirmada
    const lastDay = `${NOW}-28T12:00:00.000Z`;
    const cash = await api.expense.create({ name: "Feira", category: "alimentacao", value: 150.5, date: lastDay, month: NOW });
    await api.expense.create({ name: "Luz", category: "moradia", value: 100, date: lastDay, month: NOW, paid: true });
    await api.expense.create({ name: "Curso", category: "educacao", value: 400, date: `${M1}-10T12:00:00.000Z`, month: M1 });
    // Recorrência ainda não lançada: o resumo lança o mês e o seguinte, como a lista
    await api.recurrence.create({ name: "Academia", category: "saude", amountCents: 9_990, dayOfMonth: 28, startMonth: NOW });

    const r = await api.planning.getMonthSummary({ month: NOW });
    expect(r.period).toBe("current");
    expect(r.month).toBe(NOW);
    expect(r.nextMonth).toBe(M1);
    expect(r.hasBalance).toBe(true);
    expect(r.realBalanceCents).toBe(200_000);
    expect(r.cards).toMatchObject({ count: 1, names: ["Cartão"], creditLimitCents: 500_000 });
    expect(r.expenses).toEqual({
      count: 3,
      totalCents: 15_050 + 10_000 + 9_990,
      paidCount: 1,
      paidCents: 10_000,
      pendingCount: 2,
      pendingCents: 15_050 + 9_990,
      onCardCount: 0,
      onCardCents: 0,
    });
    expect(r.nextMonthExpenses).toMatchObject({ count: 2, totalCents: 40_000 + 9_990 });
    expect(r.income).toMatchObject({ netSalaryCents: 300_000, baseCents: 300_000, totalCents: 300_000 });

    // O previsto é o mesmo número do Planejamento
    const p = await api.planning.getProjection({ months: 2 });
    expect(r.forecast!.closingCents).toBe(p.months[0].closingCents);
    // Do dia 28 em diante a despesa do dia 28 já conta como efetiva (regra 0.3)
    const pending = TODAY < `${NOW}-28`;
    if (pending) expect(r.forecast!.closingCents).toBe(200_000 - 15_050 - 9_990);
    expect(r.nextMonthClosingCents).toBe(p.months[1].closingCents);

    // Marcar como paga na Home muda pagas/pendentes; o saldo informado não muda
    await api.expense.update({ id: cash.id, paid: true });
    const after = await api.planning.getMonthSummary({ month: NOW });
    expect(after.expenses).toMatchObject({ paidCents: 25_050, pendingCents: 9_990, pendingCount: 1 });
    expect(after.realBalanceCents).toBe(200_000);
    if (pending) expect(after.forecast!.closingCents).toBe(200_000 - 9_990);

    // Chamar de novo não lança a recorrência duas vezes
    expect((await api.expense.getByMonth({ month: NOW })).filter((e) => e.name === "Academia")).toHaveLength(1);
  });

  it("mês passado: totais e renda do mês (com valor específico), sem previsão", async () => {
    await api.bank.create({ name: "Conta", debitBalance: 1000 });
    await api.income.update({ salary: 5000, vale: 0, other: 0 });
    await api.budget.updateIncomeOverride({ month: PAST, incomeOverride: 4321.5 });
    await api.expense.create({ name: "Antiga", category: "outro", value: 80, date: `${PAST}-05T12:00:00.000Z`, month: PAST, paid: true });

    const r = await api.planning.getMonthSummary({ month: PAST });
    expect(r.period).toBe("past");
    expect(r.forecast).toBeNull();
    expect(r.nextMonthClosingCents).toBeNull();
    expect(r.expenses).toMatchObject({ count: 1, totalCents: 8_000, paidCents: 8_000 });
    expect(r.income).toMatchObject({ overrideCents: 432_150, baseCents: 432_150 });
    // O saldo real é sempre o de hoje
    expect(r.realBalanceCents).toBe(100_000);
  });

  it("usuário B não vê nada do usuário A", async () => {
    await api.bank.create({ name: "Conta de A", debitBalance: 9999 });
    await api.bank.create({ name: "Cartão de A", isCredit: true, creditLimit: 3000 });
    await api.income.updateProfile({ salaryMode: "net", netCents: 700_000, salaryDay: null });
    await api.expense.create({ name: "Aluguel de A", category: "moradia", value: 1200, date: `${NOW}-28T12:00:00.000Z`, month: NOW });
    await api.expense.create({ name: "Compra de A", category: "outro", value: 300, date: `${M1}-02T12:00:00.000Z`, month: M1, bank: "Cartão de A", paymentType: "credit" });
    await api.budget.updateDefaults({ variableBudgetCents: 100_000 });

    const bob = callerFor(await createTestUser());
    const r = await bob.planning.getMonthSummary({ month: NOW });
    expect(r.hasBalance).toBe(false);
    expect(r.realBalanceCents).toBe(0);
    expect(r.income.totalCents).toBe(0);
    expect(r.expenses.count).toBe(0);
    expect(r.nextMonthExpenses.count).toBe(0);
    expect(r.cards).toEqual({ count: 0, names: [], creditLimitCents: 0, availableLimitCents: null });
    expect(r.upcomingInvoices).toEqual([]);
    expect(r.endingInstallments).toEqual([]);
    expect(r.budget?.variableBudgetCents ?? null).toBeNull();
    expect(r.forecast!.closingCents).toBe(0);

    // E A continua vendo o dela
    const a = await api.planning.getMonthSummary({ month: NOW });
    expect(a.realBalanceCents).toBe(999_900);
    expect(a.upcomingInvoices.map((i) => i.bankName)).toContain("Cartão de A");
  });
});
