import { describe, expect, it } from "vitest";
import { computeAlerts } from "../../server/finance/alerts";
import { currentBudgetStatus, projectMonths } from "../../server/finance/projection";
import { expenseTotals, monthSummary, summaryMonthsNeeded, type MonthSummaryInput } from "../../server/finance/summary";
import type { FinanceSnapshot, InstallmentRow } from "../../server/finance/types";
import { monthRange } from "../../shared/competence";
import { bank, budgetFor, expense, M, profile, revenue, snapshot } from "../helpers/finance";

/** Resumo da Home (Fase 1): função pura sobre snapshot + projeção. Hoje = 10/12/2026. */

function summarize(s: FinanceSnapshot, month: string, extra: Partial<MonthSummaryInput> = {}) {
  const projection = projectMonths(s, M, s.months);
  const budget = currentBudgetStatus(s, projection[0]);
  return monthSummary({
    s,
    projection,
    month,
    budget,
    alerts: computeAlerts(s, projection, budget),
    expenses: [],
    overrideCents: null,
    ...extra,
  });
}

const installment = (group: string, n: number, total: number, month: string, valueCents: number, endMonth: string): InstallmentRow => ({
  id: n,
  name: `Compra ${group}`,
  month,
  valueCents,
  paid: false,
  installmentGroupId: group,
  installmentNumber: n,
  installmentTotal: total,
  installmentEndMonth: endMonth,
  bank: null,
  paymentType: "debit",
});

describe("expenseTotals", () => {
  it("separa pagas e pendentes só do mês pedido, em centavos", () => {
    const rows = [
      { month: M, valueCents: 10_050, paid: true, onCard: false },
      { month: M, valueCents: 2_025, paid: false, onCard: false },
      { month: M, valueCents: 1, paid: false, onCard: false },
      { month: "2027-01", valueCents: 99_999, paid: false, onCard: false },
    ];
    expect(expenseTotals(rows, M)).toEqual({
      count: 3,
      totalCents: 12_076,
      paidCount: 1,
      paidCents: 10_050,
      pendingCount: 2,
      pendingCents: 2_026,
      onCardCount: 0,
      onCardCents: 0,
    });
    expect(expenseTotals(rows, "2027-01")).toMatchObject({ count: 1, pendingCents: 99_999, paidCents: 0 });
  });

  it("compra no cartão não paga sai pela fatura: não entra em \"a pagar\" (sem contar duas vezes)", () => {
    const rows = [
      { month: M, valueCents: 30_000, paid: false, onCard: true },
      { month: M, valueCents: 4_000, paid: true, onCard: true },
      { month: M, valueCents: 2_550, paid: false, onCard: false },
    ];
    const t = expenseTotals(rows, M);
    expect(t).toEqual({
      count: 3,
      totalCents: 36_550,
      paidCount: 1,
      paidCents: 4_000,
      pendingCount: 1,
      pendingCents: 2_550,
      onCardCount: 1,
      onCardCents: 30_000,
    });
    expect(t.paidCents + t.pendingCents + t.onCardCents).toBe(t.totalCents);
  });
});

describe("monthSummary: saldo real, previsto e limite de cartão nunca se misturam", () => {
  it("saldo real ignora cartões e contas sem saldo; limite de cartão fica à parte", () => {
    const s = snapshot({
      banks: [
        bank({ id: 1, balanceCents: 150_000, balanceUpdatedAt: "2026-12-08T10:00:00.000Z" }),
        bank({ id: 2, balanceCents: -20_000, balanceUpdatedAt: "2026-11-30T10:00:00.000Z" }),
        bank({ id: 3, balanceCents: null }),
        bank({ id: 9, name: "Nubank", isCard: true, isCredit: true, balanceCents: 500_000, creditLimitCents: 300_000, availableLimitCents: 120_000 }),
        bank({ id: 10, name: "Sem limite", isCard: true, isCredit: true }),
      ],
    });
    const r = summarize(s, M);
    expect(r.hasBalance).toBe(true);
    expect(r.realBalanceCents).toBe(130_000);
    expect(r.balanceUpdatedAt).toBe("2026-11-30T10:00:00.000Z");
    expect(r.accountsWithBalance).toBe(2);
    expect(r.accountsWithoutBalance).toBe(1);
    expect(r.cards).toEqual({ count: 2, names: ["Nubank", "Sem limite"], creditLimitCents: 300_000, availableLimitCents: 120_000 });
    // O previsto parte do saldo real, não do limite
    expect(r.forecast!.openingCents).toBe(130_000);
  });

  it("sem conta com saldo: hasBalance falso e saldo zero", () => {
    const r = summarize(snapshot({ banks: [bank({ balanceCents: null })] }), M);
    expect(r.hasBalance).toBe(false);
    expect(r.realBalanceCents).toBe(0);
    expect(r.balanceUpdatedAt).toBeNull();
    expect(r.cards.availableLimitCents).toBeNull();
  });

  it("previsto do mês e do seguinte vêm da projeção (mesmo número do Planejamento)", () => {
    const s = snapshot({
      income: profile({ salaryCents: 500_000, salaryDay: 20 }),
      expenses: [expense({ id: 1, valueCents: 30_000, date: "2026-12-20" })],
    });
    const projection = projectMonths(s, M, s.months);
    const r = summarize(s, M);
    expect(r.period).toBe("current");
    expect(r.forecast).toMatchObject({
      openingCents: 100_000,
      inCents: 500_000,
      outCents: 30_000,
      closingCents: projection[0].closingCents,
    });
    expect(r.forecast!.closingCents).toBe(570_000);
    expect(r.forecast!.byStatus.previsto.inCents).toBe(500_000);
    expect(r.forecast!.byStatus.confirmado.outCents).toBe(30_000);
    expect(r.nextMonthClosingCents).toBe(projection[1].closingCents);
  });

  it("mês futuro usa a linha dele; mês passado não tem previsão", () => {
    const s = snapshot();
    const jan = summarize(s, "2027-01");
    expect(jan.period).toBe("future");
    expect(jan.nextMonth).toBe("2027-02");
    expect(jan.forecast).not.toBeNull();
    const nov = summarize(s, "2026-11");
    expect(nov.period).toBe("past");
    expect(nov.forecast).toBeNull();
    expect(nov.nextMonthClosingCents).toBeNull();
  });
});

describe("monthSummary: renda", () => {
  it("bruto, descontos, líquido, receitas recebidas e previstas; vale fora do total", () => {
    const s = snapshot({
      income: profile({ salaryMode: "gross", grossSalaryCents: 800_000, salaryCents: 0, valeCents: 60_000, otherCents: 10_000 }),
      deductions: [
        { id: 1, description: "INSS", nature: "inss", amountCents: 90_000, startMonth: "2026-01", endMonth: null, installmentTotal: null, status: "active", notes: null },
      ],
      revenues: [
        revenue({ id: 1, amountCents: 25_000, receivedDate: "2026-12-02", receivedAmountCents: 25_000 }),
        revenue({ id: 2, amountCents: 40_000 }),
        revenue({ id: 3, amountCents: 7_000, isRestricted: true }),
      ],
    });
    const r = summarize(s, M);
    expect(r.income).toMatchObject({
      salaryMode: "gross",
      grossSalaryCents: 800_000,
      deductionsCents: 90_000,
      netSalaryCents: 710_000,
      otherCents: 10_000,
      baseCents: 720_000,
      revenuesReceivedCents: 25_000,
      revenuesExpectedCents: 40_000,
      totalCents: 785_000,
    });
    expect(r.restrictedBenefitCents).toBe(67_000);
  });

  it("valor específico do mês substitui salário + outras", () => {
    const s = snapshot({ income: profile({ salaryCents: 500_000, otherCents: 10_000 }) });
    const r = summarize(s, M, { overrideCents: 321_000 });
    expect(r.income.overrideCents).toBe(321_000);
    expect(r.income.baseCents).toBe(321_000);
    expect(r.income.totalCents).toBe(321_000);
  });
});

describe("monthSummary: despesas, orçamento, faturas, parcelas e alertas", () => {
  it("despesas do mês e do seguinte separadas", () => {
    const r = summarize(snapshot(), M, {
      expenses: [
        { month: M, valueCents: 10_000, paid: true, onCard: false },
        { month: M, valueCents: 5_000, paid: false, onCard: false },
        { month: "2027-01", valueCents: 7_000, paid: false, onCard: false },
      ],
    });
    expect(r.expenses).toMatchObject({ totalCents: 15_000, paidCents: 10_000, pendingCents: 5_000, pendingCount: 1 });
    expect(r.nextMonthExpenses).toMatchObject({ totalCents: 7_000, count: 1 });
  });

  it("orçamento variável: gasto, restante e limite seguro (sem as categorias)", () => {
    const s = snapshot({
      expenses: [expense({ id: 1, valueCents: 20_000, expenseType: "variable", date: "2026-12-05" })],
      budgets: monthRange(M, 12).map((m) => budgetFor(m, 50_000)),
    });
    const r = summarize(s, M);
    expect(r.budget).toMatchObject({
      variableBudgetCents: 50_000,
      variableSpentCents: 20_000,
      variableRemainingCents: 30_000,
      safeToSpendCents: 30_000,
      exceeded: false,
    });
    expect(r.budget).not.toHaveProperty("categories");
    expect(r.budget).not.toHaveProperty("cash");
  });

  it("próximas faturas: só o que falta pagar nas 3 próximas competências, com status", () => {
    const inv = (competence: string, totalCents: number, paidCents: number, forecastCents = 0) => ({
      bankId: 9,
      competence,
      totalCents,
      paidCents,
      remainingCents: Math.max(0, totalCents - paidCents),
      forecastCents,
      dueDate: `${competence}-15`,
    });
    const s = snapshot({
      banks: [bank({ balanceCents: 100_000 }), bank({ id: 9, name: "Nubank", isCard: true, isCredit: true })],
      invoices: [
        inv("2026-12", 50_000, 50_000), // paga: some
        inv("2027-01", 40_000, 10_000),
        inv("2027-02", 0, 0, 9_990), // só recorrência a lançar
        inv("2027-03", 30_000, 0), // fora das 3 próximas
      ],
    });
    const r = summarize(s, M);
    expect(r.upcomingInvoices.map((i) => [i.competence, i.bankName, i.amountCents, i.status])).toEqual([
      ["2027-01", "Nubank", 30_000, "partial"],
      ["2027-02", "Nubank", 9_990, "open"],
    ]);
  });

  it("parcelas terminando: em ordem de término, sem as já quitadas", () => {
    const s = snapshot({
      installments: [
        installment("a", 3, 3, "2027-02", 10_000, "2027-02"),
        installment("b", 2, 2, "2026-12", 5_000, "2026-12"),
        installment("c", 1, 1, "2026-11", 7_000, "2026-11"), // terminou no mês passado
      ],
    });
    const r = summarize(s, M);
    expect(r.endingInstallments.map((g) => [g.name, g.endMonth, g.remainingCount, g.freedFromMonth])).toEqual([
      ["Compra b", "2026-12", 1, "2027-01"],
      ["Compra a", "2027-02", 3, "2027-03"],
    ]);
  });

  it("alertas: total e só os 3 primeiros", () => {
    const alerts = Array.from({ length: 5 }, (_, i) => ({ code: "balance_stale" as const, severity: "info" as const, message: `a${i}` }));
    const r = summarize(snapshot(), M, { alerts });
    expect(r.alertsCount).toBe(5);
    expect(r.alerts.map((a) => a.message)).toEqual(["a0", "a1", "a2"]);
  });
});

describe("summaryMonthsNeeded", () => {
  it("cobre o mês pedido e o seguinte a partir do atual", () => {
    expect(summaryMonthsNeeded(M, M)).toBe(2);
    expect(summaryMonthsNeeded("2027-03", M)).toBe(5);
    expect(summaryMonthsNeeded("2026-01", M)).toBe(1);
  });
});
