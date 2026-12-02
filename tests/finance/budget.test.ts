import { describe, expect, it } from "vitest";
import { budgetStatus, daysRemaining, resolveBudget, type BudgetExpense } from "../../server/finance/budget";
import { expenseStatus } from "../../server/finance/status";
import type { CashPosition, ResolvedBudget } from "../../server/finance/types";

const M = "2026-12";

const resolved = (over: Partial<ResolvedBudget> = {}): ResolvedBudget => ({
  month: M,
  totalBudgetCents: null,
  totalSource: null,
  variableBudgetCents: null,
  variableSource: null,
  safetyMarginCents: 0,
  categories: [],
  ...over,
});

const exp = (over: Partial<BudgetExpense> = {}): BudgetExpense => ({
  category: "alimentacao",
  valueCents: 10_000,
  expenseType: "variable",
  paidWithBenefit: false,
  ...over,
});

const cash = (over: Partial<CashPosition> = {}): CashPosition => ({
  realBalanceCents: 300_000,
  pendingInCents: 0,
  pendingOutCents: 0,
  plannedGoalsCents: 0,
  reservedGoalsCents: 0,
  ...over,
});

describe("resolveBudget", () => {
  const defaults = { totalBudgetCents: 500_000, variableBudgetCents: 150_000, safetyMarginCents: 20_000 };

  it("sem ajuste do mês usa o padrão", () => {
    const r = resolveBudget(M, defaults, null, [{ category: "lazer", amountCents: 30_000 }], []);
    expect(r).toMatchObject({
      totalBudgetCents: 500_000,
      totalSource: "default",
      variableBudgetCents: 150_000,
      variableSource: "default",
      safetyMarginCents: 20_000,
      categories: [{ category: "lazer", budgetCents: 30_000, source: "default" }],
    });
  });

  it("ajuste do mês vence o padrão; total 0 significa não definido", () => {
    const r = resolveBudget(
      M,
      defaults,
      { totalBudgetCents: 0, variableBudgetCents: 90_000 },
      [
        { category: "lazer", amountCents: 30_000 },
        { category: "saude", amountCents: 10_000 },
      ],
      [{ category: "lazer", amountCents: 5_000 }],
    );
    expect(r.totalBudgetCents).toBe(500_000);
    expect(r.totalSource).toBe("default");
    expect(r.variableBudgetCents).toBe(90_000);
    expect(r.variableSource).toBe("month");
    expect(r.categories).toEqual([
      { category: "lazer", budgetCents: 5_000, source: "month" },
      { category: "saude", budgetCents: 10_000, source: "default" },
    ]);
  });

  it("total do mês > 0 substitui o padrão; variável 0 no mês vale (nada de variável)", () => {
    const r = resolveBudget(M, defaults, { totalBudgetCents: 420_000, variableBudgetCents: 0 }, [], []);
    expect(r).toMatchObject({ totalBudgetCents: 420_000, totalSource: "month", variableBudgetCents: 0, variableSource: "month" });
  });

  it("sem padrão e sem ajuste: nada definido", () => {
    const r = resolveBudget(M, null, { totalBudgetCents: 0, variableBudgetCents: null }, [], []);
    expect(r).toMatchObject({ totalBudgetCents: null, totalSource: null, variableBudgetCents: null, safetyMarginCents: 0 });
  });
});

describe("daysRemaining", () => {
  it("conta hoje no mês corrente; mês futuro inteiro; passado zero", () => {
    expect(daysRemaining("2026-12", "2026-12-01")).toBe(31);
    expect(daysRemaining("2026-12", "2026-12-31")).toBe(1);
    expect(daysRemaining("2027-02", "2026-12-10")).toBe(28);
    expect(daysRemaining("2026-11", "2026-12-10")).toBe(0);
  });
});

describe("budgetStatus: limite seguro, diário e semanal", () => {
  it("1º dia do mês: min(restante variável, caixa) dividido pelos 31 dias", () => {
    const s = budgetStatus(
      resolved({ variableBudgetCents: 155_000, variableSource: "default" }),
      [exp({ valueCents: 0 })],
      cash({ realBalanceCents: 500_000, pendingInCents: 100_000, pendingOutCents: 200_000 }),
      "2026-12-01",
    );
    // caixa = 5000 + 1000 − 2000 = 4000; restante = 1550 → limite 1550
    expect(s.cashAvailableCents).toBe(400_000);
    expect(s.safeBasis).toBe("cash_and_budget");
    expect(s.safeToSpendCents).toBe(155_000);
    expect(s.daysRemaining).toBe(31);
    expect(s.dailyLimitCents).toBe(5_000);
    expect(s.weeklyLimitCents).toBe(35_000);
  });

  it("último dia do mês: o limite diário é o próprio limite e o semanal não passa de 1 dia", () => {
    const s = budgetStatus(
      resolved({ variableBudgetCents: 100_000 }),
      [exp({ valueCents: 70_001 })],
      cash({ realBalanceCents: 1_000_000 }),
      "2026-12-31",
    );
    expect(s.variableRemainingCents).toBe(29_999);
    expect(s.safeToSpendCents).toBe(29_999);
    expect(s.daysRemaining).toBe(1);
    expect(s.dailyLimitCents).toBe(29_999);
    expect(s.weeklyLimitCents).toBe(29_999);
  });

  it("caixa menor que o restante: o caixa limita; metas e margem saem do caixa", () => {
    const s = budgetStatus(
      resolved({ variableBudgetCents: 200_000, safetyMarginCents: 30_000 }),
      [],
      cash({ realBalanceCents: 150_000, pendingInCents: 0, pendingOutCents: 50_000, plannedGoalsCents: 20_000 }),
      "2026-12-22",
    );
    // 1500 − 500 − 200 − 300 = 500
    expect(s.cashAvailableCents).toBe(50_000);
    expect(s.safeToSpendCents).toBe(50_000);
    expect(s.daysRemaining).toBe(10);
    expect(s.dailyLimitCents).toBe(5_000);
    expect(s.weeklyLimitCents).toBe(35_000);
  });

  it("caixa negativo zera o limite (nunca negativo)", () => {
    const s = budgetStatus(resolved(), [], cash({ realBalanceCents: 10_000, pendingOutCents: 90_000 }), "2026-12-10");
    expect(s.safeBasis).toBe("cash");
    expect(s.cashAvailableCents).toBe(-80_000);
    expect(s.safeToSpendCents).toBe(0);
    expect(s.dailyLimitCents).toBe(0);
  });

  it("divisão arredonda para baixo (centavos inteiros)", () => {
    const s = budgetStatus(resolved(), [], cash({ realBalanceCents: 100_000 }), "2026-12-29");
    // 1000 / 3 dias = 333,33 → 33.333 centavos/dia
    expect(s.dailyLimitCents).toBe(33_333);
    expect(s.weeklyLimitCents).toBe(99_999);
    expect(Number.isInteger(s.dailyLimitCents)).toBe(true);
  });

  it("sem saldo informado: usa só o orçamento variável; sem nada: zero", () => {
    const onlyBudget = budgetStatus(resolved({ variableBudgetCents: 62_000 }), [], cash({ realBalanceCents: null }), "2026-12-01");
    expect(onlyBudget.safeBasis).toBe("budget");
    expect(onlyBudget.cashAvailableCents).toBeNull();
    expect(onlyBudget.safeToSpendCents).toBe(62_000);
    expect(onlyBudget.dailyLimitCents).toBe(2_000);

    const none = budgetStatus(resolved(), [], null, "2026-12-01");
    expect(none.safeBasis).toBe("none");
    expect(none.safeToSpendCents).toBe(0);
  });

  it("mês passado está fechado", () => {
    const s = budgetStatus(resolved({ month: "2026-11", variableBudgetCents: 100_000 }), [], null, "2026-12-01");
    expect(s).toMatchObject({ safeBasis: "closed", safeToSpendCents: 0, dailyLimitCents: 0, weeklyLimitCents: 0, daysRemaining: 0 });
  });

  it("excedido: gasto variável acima do orçamento variável", () => {
    const s = budgetStatus(resolved({ variableBudgetCents: 10_000 }), [exp({ valueCents: 10_001 })], null, "2026-12-05");
    expect(s.exceeded).toBe(true);
    expect(s.variableRemainingCents).toBe(0);
    const ok = budgetStatus(resolved({ variableBudgetCents: 10_000 }), [exp({ valueCents: 10_000 })], null, "2026-12-05");
    expect(ok.exceeded).toBe(false);
  });

  it("variável separado dos fixos; pago com benefício fica fora do gasto variável", () => {
    const s = budgetStatus(
      resolved({ totalBudgetCents: 300_000, variableBudgetCents: 50_000 }),
      [
        exp({ category: "moradia", valueCents: 150_000, expenseType: "fixed" }),
        exp({ category: "outro", valueCents: 5_000, expenseType: null }),
        exp({ valueCents: 20_000 }),
        exp({ valueCents: 8_000, paidWithBenefit: true }),
      ],
      null,
      "2026-12-05",
    );
    expect(s.totalSpentCents).toBe(183_000);
    expect(s.totalRemainingCents).toBe(117_000);
    expect(s.fixedSpentCents).toBe(155_000);
    expect(s.variableSpentCents).toBe(20_000);
    expect(s.variableRemainingCents).toBe(30_000);
  });

  it("categorias: limite, gasto, restante, origem e excedido", () => {
    const s = budgetStatus(
      resolved({
        categories: [
          { category: "alimentacao", budgetCents: 15_000, source: "month" },
          { category: "lazer", budgetCents: 30_000, source: "default" },
        ],
      }),
      [exp({ valueCents: 20_000 }), exp({ category: "saude", valueCents: 1_000 })],
      null,
      "2026-12-05",
    );
    expect(s.categories).toEqual([
      { category: "alimentacao", budgetCents: 15_000, spentCents: 20_000, remainingCents: -5_000, source: "month", exceeded: true },
      { category: "saude", budgetCents: null, spentCents: 1_000, remainingCents: null, source: null, exceeded: false },
      { category: "lazer", budgetCents: 30_000, spentCents: 0, remainingCents: 30_000, source: "default", exceeded: false },
    ]);
  });

  it("determinístico: mesma entrada, mesmo resultado", () => {
    const run = () => budgetStatus(resolved({ variableBudgetCents: 77_777 }), [exp()], cash(), "2026-12-15");
    expect(run()).toEqual(run());
  });
});

describe("expenseStatus", () => {
  const base = { date: "2026-12-20T12:00:00.000Z", paid: false, balanceApplied: false, onCard: false };
  it("segue a ordem do plano (0.3)", () => {
    expect(expenseStatus({ ...base, onCard: true }, "2026-12-10")).toBeNull();
    expect(expenseStatus({ ...base, balanceApplied: true }, "2026-12-10")).toBe("efetivo");
    expect(expenseStatus({ ...base, paid: true }, "2026-12-10")).toBe("efetivo");
    expect(expenseStatus(base, "2026-12-20")).toBe("efetivo");
    expect(expenseStatus(base, "2026-12-19")).toBe("confirmado");
    expect(expenseStatus({ ...base, date: "lixo" }, "2026-12-19")).toBe("confirmado");
  });
});
