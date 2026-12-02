import { sql } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { getDb } from "../../server/db";
import { addMonths, todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const TODAY = todayISO();
const NOW = TODAY.slice(0, 7);
const M1 = addMonths(NOW, 1);
const M2 = addMonths(NOW, 2);
const M3 = addMonths(NOW, 3);

async function countRows(table: string): Promise<number> {
  const db = await getDb();
  const rows = (await db!.execute(sql.raw(`SELECT count(*)::int AS n FROM "${table}"`))) as unknown as { n: number }[];
  return rows[0].n;
}

describeDb("planejamento (router planning)", () => {
  setupTestDb();

  let user: User;
  let api: ReturnType<typeof callerFor>;

  beforeEach(async () => {
    user = await createTestUser();
    api = callerFor(user);
  });

  it("valida o período: 1 a 36 meses, início nos próximos 36 meses", async () => {
    await expect(api.planning.getProjection({ months: 37 })).rejects.toThrow();
    await expect(api.planning.getProjection({ months: 0 })).rejects.toThrow();
    await expect(api.planning.getProjection({ months: 1.5 })).rejects.toThrow();
    await expect(api.planning.getProjection({ from: addMonths(NOW, 36), months: 1 })).rejects.toThrow(/36 meses/);
    const p = await api.planning.getProjection({ months: 36 });
    expect(p.months).toHaveLength(36);
    expect(p.hasBalance).toBe(false);
  });

  it("snapshot do banco bate com o cenário montado à mão (cartão, empréstimo, orçamento, renda)", async () => {
    await api.bank.create({ name: "Conta", debitBalance: 3000 });
    await api.bank.create({ name: "Cartão", isCredit: true, creditLimit: 1000 }); // sem ciclo: fatura = mês da compra
    // Sem dia do salário: o do mês atual já conta como recebido
    await api.income.updateProfile({ salaryMode: "net", netCents: 500_000, salaryDay: null });
    await api.budget.updateDefaults({ variableBudgetCents: 100_000 });
    // Empréstimo sem conta, 3 meses (do atual até M2)
    await api.recurrence.create({ name: "Empréstimo", category: "outros", amountCents: 150_000, dayOfMonth: 28, startMonth: NOW, endMonth: M2 });
    // Compra no crédito do cartão em M1 (fixa) e despesa sem conta em M1
    await api.expense.create({ name: "Celular", category: "outros", value: 400, date: `${M1}-03T12:00:00.000Z`, month: M1, bank: "Cartão", paymentType: "credit", expenseType: "fixed" });
    await api.expense.create({ name: "Dentista", category: "saude", value: 200, date: `${M1}-10T12:00:00.000Z`, month: M1, expenseType: "fixed" });
    // Materializa a recorrência de M1: a projeção usa a despesa e ignora a regra (R3)
    await api.expense.getByMonth({ month: M1 });

    const expensesBefore = await countRows("expenses");
    const p = await api.planning.getProjection({ months: 4 });
    expect(await countRows("expenses")).toBe(expensesBefore); // projeção só lê

    expect(p.hasBalance).toBe(true);
    expect(p.realBalanceCents).toBe(300_000);
    expect(p.months.map((m) => [m.month, m.inCents, m.outCents, m.closingCents])).toEqual([
      [NOW, 0, 150_000 + 100_000, 50_000],
      [M1, 500_000, 150_000 + 40_000 + 20_000 + 100_000, 240_000],
      [M2, 500_000, 150_000 + 100_000, 490_000],
      [M3, 500_000, 100_000, 890_000],
    ]);
    const m1 = p.months[1];
    // O cartão entra só pela fatura; o empréstimo, uma vez (pela despesa lançada)
    expect(m1.lines.filter((l) => l.description === "Celular")).toEqual([]);
    expect(m1.lines.filter((l) => l.source === "invoice").map((l) => l.amountCents)).toEqual([40_000]);
    expect(m1.lines.filter((l) => l.description === "Empréstimo").map((l) => l.source)).toEqual(["expense"]);
    // Fim do empréstimo: libera R$ 1.500 em M3 e a dívida vai a zero
    expect(p.months[3].freed).toEqual([expect.objectContaining({ kind: "recurrence", description: "Empréstimo", amountCents: 150_000 })]);
    expect(p.months.map((m) => m.debtRemainingCents)).toEqual([300_000, 150_000, 0, 0]);
    expect(p.alerts.map((a) => a.code)).toContain("debt_ending");

    // O limite seguro usa o mesmo caixa do mês atual que a projeção
    const status = await api.budget.getStatus({ month: NOW });
    expect(status.cash).toMatchObject({ realBalanceCents: 300_000, pendingInCents: 0, pendingOutCents: 150_000 });

    // `from` posterior: mesmo saldo, sem os meses anteriores
    const later = await api.planning.getProjection({ from: M2, months: 2 });
    expect(later.months.map((m) => [m.month, m.openingCents])).toEqual([
      [M2, 240_000],
      [M3, 490_000],
    ]);
  });

  it("saldo negativo previsto vira alerta e aparece no resumo", async () => {
    await api.bank.create({ name: "Conta", debitBalance: 100 });
    await api.recurrence.create({ name: "Financiamento", category: "moradia", amountCents: 80_000, startMonth: M1, endMonth: M2 });
    const p = await api.planning.getProjection({ months: 3 });
    expect(p.summary.negativeMonths).toEqual([M1, M2]);
    expect(p.summary.lowest).toEqual({ month: M2, closingCents: 10_000 - 160_000 });
    expect(p.alerts[0]).toMatchObject({ code: "negative_balance", severity: "danger", month: M1 });
    const onlyM1 = await api.planning.getAlerts({ month: M1 });
    expect(onlyM1.every((a) => a.month == null || a.month === M1)).toBe(true);
    expect(onlyM1.map((a) => a.code)).toContain("negative_balance");
  });

  it("parcelamento que terminou no mês passado libera o valor no mês atual", async () => {
    const PREV = addMonths(NOW, -1);
    // 3x de R$ 300, da parcela 1 em PREV − 2 até a 3 em PREV
    await api.expense.create({
      name: "Geladeira", category: "casa", value: 300, date: `${addMonths(NOW, -3)}-10T12:00:00.000Z`, month: addMonths(NOW, -3),
      expenseType: "fixed", installments: { total: 3, current: 1, amountMode: "perInstallment" },
    });
    await api.expense.create({
      name: "Sofá", category: "casa", value: 200, date: `${PREV}-10T12:00:00.000Z`, month: PREV,
      expenseType: "fixed", installments: { total: 2, current: 1, amountMode: "perInstallment" },
    });
    const p = await api.planning.getProjection({ months: 2 });
    expect(p.months[0].freed).toEqual([expect.objectContaining({ kind: "installment", description: "Geladeira", amountCents: 30_000 })]);
    // O Sofá termina no mês atual: libera no seguinte
    expect(p.months[1].freed).toEqual([expect.objectContaining({ kind: "installment", description: "Sofá", amountCents: 20_000 })]);
    expect(p.months.map((m) => m.debtRemainingCents)).toEqual([0, 0]);
  });

  it("pagar a fatura não conta duas vezes: o saldo cai uma vez e a fatura sai da projeção", async () => {
    const conta = await api.bank.create({ name: "Conta", debitBalance: 3000 });
    const cartao = await api.bank.create({ name: "Cartão", isCredit: true, creditLimit: 2000 }); // sem ciclo: fatura = mês da compra
    await api.expense.create({ name: "Tênis", category: "lazer", value: 400, date: `${NOW}-01T12:00:00.000Z`, month: NOW, bank: "Cartão", paymentType: "credit", expenseType: "fixed" });

    const before = await api.planning.getProjection({ months: 2 });
    expect(before.realBalanceCents).toBe(300_000);
    expect(before.months[0].lines.filter((l) => l.source === "invoice").map((l) => l.amountCents)).toEqual([40_000]);
    expect(before.months[0].closingCents).toBe(260_000);

    const expensesBefore = await countRows("expenses");
    await api.card.payInvoice({ bankId: cartao.id, competence: NOW, amountCents: 40_000, paymentBankId: conta.id, paidAt: TODAY, clientRequestId: "pagar-fatura-1" });
    expect(await countRows("expenses")).toBe(expensesBefore); // pagamento não vira despesa

    const after = await api.planning.getProjection({ months: 2 });
    expect(after.realBalanceCents).toBe(260_000); // descontado uma vez, no pagamento
    expect(after.months[0].lines.filter((l) => l.source === "invoice")).toEqual([]);
    expect(after.months[0].lines.filter((l) => l.description === "Tênis")).toEqual([]);
    // O fim do mês é o mesmo antes e depois de pagar: nada contado duas vezes
    expect(after.months[0].closingCents).toBe(before.months[0].closingCents);
    expect(after.months[1].closingCents).toBe(before.months[1].closingCents);

    // Home: mesmo saldo, mesmo previsto e nenhuma fatura pendente
    const home = await api.planning.getMonthSummary({ month: NOW });
    expect(home.realBalanceCents).toBe(260_000);
    expect(home.forecast?.closingCents).toBe(before.months[0].closingCents);
    expect(home.upcomingInvoices.filter((i) => i.competence === NOW)).toEqual([]);
  });

  it("usuário só vê os próprios dados", async () => {
    await api.bank.create({ name: "Conta", debitBalance: 5000 });
    await api.recurrence.create({ name: "Aluguel", category: "moradia", amountCents: 200_000, startMonth: NOW });
    const other = callerFor(await createTestUser());
    const p = await other.planning.getProjection({ months: 2 });
    expect(p.hasBalance).toBe(false);
    expect(p.months.flatMap((m) => m.lines)).toEqual([]);
    expect(await other.planning.getAlerts()).toEqual([]);
    expect((await other.planning.getDebts()).recurrences).toEqual([]);
  });
});
