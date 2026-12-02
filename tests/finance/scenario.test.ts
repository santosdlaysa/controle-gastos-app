import { describe, expect, it } from "vitest";
import { computeAlerts } from "../../server/finance/alerts";
import { projectMonths } from "../../server/finance/projection";
import {
  applyScenario,
  compareScenario,
  lastAffectedMonth,
  monthsToCover,
  planPurchase,
  priceInstallmentCents,
  PurchaseError,
  verdictOf,
  type PurchaseInput,
} from "../../server/finance/scenario";
import type { FinanceSnapshot, Goal, SnapshotInvoice } from "../../server/finance/types";
import { monthRange } from "../../shared/competence";
import { bank, budgetFor, expense, M, snapshot, TODAY } from "../helpers/finance";

/**
 * Simulador "Posso comprar?" (Fase 8): plano da compra, snapshot simulado e
 * comparação com a projeção sem a compra. Hoje = 10/12/2026.
 */

const purchase = (over: Partial<PurchaseInput> = {}): PurchaseInput => ({
  description: "Notebook",
  category: "outros",
  amountCents: 100_000,
  installments: 1,
  bankId: null,
  paymentType: null,
  interestBps: 0,
  firstMonth: M,
  ...over,
});

const CARD = bank({ id: 2, name: "Nubank", isCard: true, isCredit: true, creditLimitCents: 500_000, availableLimitCents: 500_000, closingDay: 5, dueDay: 15 });
const ACCOUNT = bank({ id: 1, name: "Conta", balanceCents: 100_000 });

const invoicesFor = (bankId: number, months: number): SnapshotInvoice[] =>
  monthRange(M, months).map((competence) => ({
    bankId,
    competence,
    totalCents: 0,
    paidCents: 0,
    remainingCents: 0,
    forecastCents: 0,
    dueDate: `${competence}-15`,
  }));

function simulate(s: FinanceSnapshot, input: PurchaseInput, months = 12) {
  const plan = planPurchase(input, s.banks, TODAY);
  const sim = applyScenario(s, { purchases: [plan] });
  const baseline = projectMonths(s, M, months);
  const simulated = projectMonths(sim, M, months);
  return { plan, sim, baseline, simulated, cmp: compareScenario(s, sim, [plan], baseline, simulated) };
}

describe("planPurchase", () => {
  it("sem juros divide o total em centavos, resto na última parcela", () => {
    const plan = planPurchase(purchase({ amountCents: 10_000, installments: 3 }), [], TODAY);
    expect(plan.items.map((i) => i.amountCents)).toEqual([3_333, 3_333, 3_334]);
    expect(plan.items.map((i) => i.month)).toEqual(["2026-12", "2027-01", "2027-02"]);
    expect(plan.totalCents).toBe(10_000);
    expect(plan.interestCents).toBe(0);
    expect(plan.amountMode).toBe("total");
    expect(plan.paymentType).toBeNull();
    expect(plan.date).toBe("2026-12-10T12:00:00.000Z");
  });

  it("com juros usa a tabela Price: parcelas iguais e total = parcela × n", () => {
    expect(priceInstallmentCents(100_000, 12, 0)).toBeNull();
    expect(priceInstallmentCents(100_000, 12, 200)).toBe(9_456);
    const plan = planPurchase(purchase({ amountCents: 100_000, installments: 12, interestBps: 200 }), [], TODAY);
    expect(new Set(plan.items.map((i) => i.amountCents))).toEqual(new Set([9_456]));
    expect(plan.totalCents).toBe(113_472);
    expect(plan.interestCents).toBe(13_472);
    expect(plan.amountMode).toBe("perInstallment");
  });

  it("no cartão, cada parcela cai na fatura certa (compra depois do fechamento vai para a fatura seguinte)", () => {
    const plan = planPurchase(purchase({ installments: 3, bankId: 2 }), [CARD], TODAY);
    expect(plan.paymentType).toBe("credit");
    expect(plan.onCard).toBe(true);
    // Dia 10 ≥ fechamento 5: fecha em janeiro, vence 15/01
    expect(plan.items.map((i) => [i.month, i.invoiceMonth])).toEqual([
      ["2026-12", "2027-01"],
      ["2027-01", "2027-02"],
      ["2027-02", "2027-03"],
    ]);
    expect(lastAffectedMonth(plan)).toBe("2027-03");
    // Primeira parcela num mês futuro: mesmo dia naquele mês
    const later = planPurchase(purchase({ bankId: 2, firstMonth: "2027-02" }), [CARD], TODAY);
    expect(later.date).toBe("2027-02-10T12:00:00.000Z");
    expect(later.items[0].invoiceMonth).toBe("2027-03");
  });

  it("cartão legado (sem ciclo): a fatura é o mês da despesa", () => {
    const legacy = bank({ id: 3, name: "Antigo", isCard: true, isCredit: true });
    const plan = planPurchase(purchase({ installments: 2, bankId: 3 }), [legacy], TODAY);
    expect(plan.items.map((i) => i.invoiceMonth)).toEqual(["2026-12", "2027-01"]);
  });

  it("conta com saldo e cartão: débito explícito não vai para a fatura", () => {
    const both = bank({ id: 4, name: "Inter", isCard: true, isCredit: false, balanceCents: 50_000, creditLimitCents: 100_000, closingDay: 5, dueDay: 15 });
    const plan = planPurchase(purchase({ bankId: 4, paymentType: "debit" }), [both], TODAY);
    expect(plan.onCard).toBe(false);
    expect(plan.items[0].invoiceMonth).toBeNull();
  });

  it("recusa entradas inválidas", () => {
    expect(() => planPurchase(purchase({ bankId: 99 }), [ACCOUNT], TODAY)).toThrow(PurchaseError);
    expect(() => planPurchase(purchase({ bankId: 1, paymentType: "credit" }), [ACCOUNT], TODAY)).toThrow(/cartão/);
    expect(() => planPurchase(purchase({ firstMonth: "2026-11" }), [], TODAY)).toThrow(/passado/);
    expect(() => planPurchase(purchase({ amountCents: 0 }), [], TODAY)).toThrow(PurchaseError);
    expect(() => planPurchase(purchase({ interestBps: 2_001 }), [], TODAY)).toThrow(/20%/);
  });

  it("recusa parcela de R$ 0,00 e parcela que não cabe numa despesa", () => {
    expect(() => planPurchase(purchase({ amountCents: 5, installments: 10 }), [], TODAY)).toThrow(/R\$ 0,01/);
    expect(planPurchase(purchase({ amountCents: 10, installments: 10 }), [], TODAY).items.every((i) => i.amountCents === 1)).toBe(true);
    // 1x com 20% de juros: a parcela passaria de numeric(10,2)
    expect(() => planPurchase(purchase({ amountCents: 9_999_999_999, interestBps: 2_000 }), [], TODAY)).toThrow(/máximo/);
  });

  it("horizonte cresce para cobrir a última parcela, até o máximo", () => {
    const plan = planPurchase(purchase({ installments: 18 }), [], TODAY);
    expect(monthsToCover(M, 12, [plan], 36)).toBe(18);
    expect(monthsToCover(M, 24, [plan], 36)).toBe(24);
    const long = planPurchase(purchase({ installments: 48 }), [], TODAY);
    expect(monthsToCover(M, 12, [long], 36)).toBe(36);
  });
});

describe("applyScenario", () => {
  it("não muta o snapshot original", () => {
    const s = snapshot({ banks: [ACCOUNT, CARD], invoices: invoicesFor(2, 12) });
    const before = structuredClone(s);
    applyScenario(s, { purchases: [planPurchase(purchase({ installments: 10, bankId: 2 }), s.banks, TODAY)] });
    expect(s).toEqual(before);
  });

  it("compra 10x no crédito: só pelas faturas (R1), do mês seguinte em diante, e compromete o limite", () => {
    const s = snapshot({ banks: [ACCOUNT, CARD], invoices: invoicesFor(2, 12) });
    const { sim, simulated, cmp } = simulate(s, purchase({ amountCents: 200_000, installments: 10, bankId: 2 }));
    const invoiceSim = (m: string) =>
      simulated.find((x) => x.month === m)!.lines.filter((l) => l.source === "invoice" && l.simulated).map((l) => l.amountCents);
    expect(invoiceSim("2026-12")).toEqual([]);
    for (const m of monthRange("2027-01", 10)) expect(invoiceSim(m)).toEqual([20_000]);
    expect(invoiceSim("2027-11")).toEqual([]);
    // Nenhuma despesa do cartão entra sozinha
    expect(simulated.flatMap((m) => m.lines).filter((l) => l.source === "expense" && l.simulated)).toEqual([]);
    expect(sim.banks.find((b) => b.id === 2)!.availableLimitCents).toBe(300_000);
    expect(cmp.diff[0].closingDeltaCents).toBe(0);
    expect(cmp.diff[1]).toMatchObject({ month: "2027-01", closingDeltaCents: -20_000, purchaseOutCents: 20_000 });
    expect(cmp.diff[11].closingDeltaCents).toBe(-200_000);
    // Saldo devedor aumenta com o parcelamento simulado
    expect(simulated[0].debtRemainingCents - projectMonths(s, M, 1)[0].debtRemainingCents).toBe(180_000);
  });

  it("compra à vista hoje fora do cartão conta no mês atual (não é tratada como efetiva)", () => {
    const s = snapshot({ banks: [ACCOUNT] });
    const { simulated, cmp } = simulate(s, purchase({ amountCents: 30_000 }));
    const line = simulated[0].lines.find((l) => l.simulated)!;
    expect(line).toMatchObject({ source: "expense", status: "confirmado", amountCents: 30_000, direction: "out" });
    expect(cmp.diff[0].closingDeltaCents).toBe(-30_000);
    expect(cmp.diff.every((d) => d.closingDeltaCents === -30_000)).toBe(true);
  });

  it("débito em conta com saldo sai do saldo na hora, como na confirmação (mesmo com a 1ª parcela no futuro)", () => {
    const s = snapshot({ banks: [ACCOUNT] });
    const { sim, simulated, cmp } = simulate(s, purchase({ amountCents: 30_000, installments: 3, bankId: 1, firstMonth: "2027-02" }));
    expect(sim.banks[0].balanceCents).toBe(90_000);
    expect(s.banks[0].balanceCents).toBe(100_000);
    // A 1ª parcela não vira linha em fevereiro: já saiu do saldo
    const simLines = (m: string) => simulated.find((x) => x.month === m)!.lines.filter((l) => l.simulated).map((l) => l.amountCents);
    expect(simLines("2027-02")).toEqual([]);
    expect(simLines("2027-03")).toEqual([10_000]);
    expect(simLines("2027-04")).toEqual([10_000]);
    expect(cmp.diff.slice(0, 5).map((d) => [d.closingDeltaCents, d.purchaseOutCents])).toEqual([
      [-10_000, 10_000],
      [-10_000, 0],
      [-10_000, 0],
      [-20_000, 10_000],
      [-30_000, 10_000],
    ]);
  });

  it("débito em conta sem saldo informado continua como saída prevista no mês da parcela", () => {
    const s = snapshot({ banks: [ACCOUNT, bank({ id: 3, name: "Sem saldo", balanceCents: null })] });
    const { sim, cmp } = simulate(s, purchase({ amountCents: 30_000, bankId: 3, firstMonth: "2027-01" }));
    expect(sim.expenses.find((e) => e.simulated)!.balanceApplied).toBe(false);
    expect(cmp.diff.slice(0, 2).map((d) => [d.closingDeltaCents, d.purchaseOutCents])).toEqual([
      [0, 0],
      [-30_000, 30_000],
    ]);
  });
});

describe("compareScenario", () => {
  it("veredito: ok, apertado (abaixo da margem) e negativo", () => {
    const margin = snapshot({ banks: [ACCOUNT], budgets: monthRange(M, 12).map((m) => budgetFor(m, null, 60_000)) });
    expect(simulate(margin, purchase({ amountCents: 30_000 })).cmp.verdict).toBe("ok");
    const tight = simulate(margin, purchase({ amountCents: 50_000 })).cmp;
    expect(tight.verdict).toBe("tight");
    expect(tight.baselineVerdict).toBe("ok");
    expect(tight.diff[0].belowMargin).toBe(true);
    const negative = simulate(margin, purchase({ amountCents: 150_000 })).cmp;
    expect(negative.verdict).toBe("negative");
    expect(negative.alertsAdded.map((a) => a.code)).toContain("negative_balance");
    expect(verdictOf(margin, projectMonths(margin, M, 12))).toBe("ok");
  });

  it("orçamento: parcela que estoura o total ou a categoria do mês vira alerta", () => {
    const budgets = monthRange(M, 12).map((m) => ({
      ...budgetFor(m),
      totalBudgetCents: 100_000,
      totalSource: "default" as const,
      categories: [{ category: "lazer", budgetCents: 20_000, source: "default" as const }],
    }));
    const s = snapshot({
      banks: [bank({ balanceCents: 1_000_000 })],
      budgets,
      expenses: [expense({ id: 1, month: "2027-01", date: "2027-01-05", valueCents: 80_000 })],
    });
    const { cmp } = simulate(s, purchase({ category: "lazer", amountCents: 60_000, installments: 2 }));
    expect(cmp.budgetImpact).toHaveLength(2);
    const dec = cmp.budgetImpact[0];
    expect(dec).toMatchObject({ month: "2026-12", purchaseCents: 30_000, spentBeforeCents: 0, spentAfterCents: 30_000, exceedsTotal: false });
    expect(dec.category).toMatchObject({ category: "lazer", budgetCents: 20_000, remainingAfterCents: -10_000, exceeds: true });
    const jan = cmp.budgetImpact[1];
    expect(jan).toMatchObject({ month: "2027-01", spentBeforeCents: 80_000, spentAfterCents: 110_000, totalRemainingAfterCents: -10_000, exceedsTotal: true });
    const budgetAlerts = cmp.alertsAdded.filter((a) => a.code === "purchase_over_budget");
    expect(budgetAlerts.map((a) => [a.month, a.refId ?? null, a.amountCents])).toEqual([
      ["2026-12", "lazer", 10_000],
      ["2027-01", null, 10_000],
      ["2027-01", "lazer", 10_000],
    ]);
  });

  it("limite do cartão insuficiente gera alerta grave", () => {
    const s = snapshot({ banks: [ACCOUNT, { ...CARD, availableLimitCents: 50_000 }], invoices: invoicesFor(2, 12) });
    const { cmp } = simulate(s, purchase({ amountCents: 80_000, installments: 4, bankId: 2 }));
    const alert = cmp.alertsAdded.find((a) => a.code === "card_limit_insufficient")!;
    expect(alert).toMatchObject({ severity: "danger", refId: 2, amountCents: 30_000 });
    expect(alert.message).toContain("Nubank");
    expect(cmp.alertsAdded[0].severity).toBe("danger");
  });

  it("metas: compra que deixa o saldo abaixo do guardado + aportes atrasa a meta", () => {
    const goal: Goal = {
      id: 7,
      name: "Viagem",
      kind: "travel",
      icon: null,
      targetCents: 1_000_000,
      initialCents: 50_000,
      plannedMonthlyCents: 20_000,
      targetMonth: "2027-12",
      bankId: null,
      priority: 0,
      status: "active",
    };
    const s = snapshot({ banks: [bank({ balanceCents: 200_000 })], goals: [goal] });
    // Sem renda: o saldo de 2.000 cobre o guardado (500) e os aportes (200/mês) até jun/2027
    expect(projectMonths(s, M, 12).findIndex((m) => m.freeCents < 0)).toBe(7);
    // Compra pequena não antecipa o mês descoberto
    const ok = simulate(s, purchase({ amountCents: 5_000 })).cmp;
    expect(ok.goalImpact).toEqual([]);
    const { cmp, simulated } = simulate(s, purchase({ amountCents: 100_000 }));
    const first = simulated.find((m) => m.freeCents < 0)!;
    expect(first.month).toBe("2027-02");
    expect(cmp.goalImpact).toEqual([
      { goalId: 7, name: "Viagem", fromMonth: "2027-02", shortfallCents: -simulated[simulated.length - 1].freeCents },
    ]);
    const alert = cmp.alertsAdded.find((a) => a.code === "goal_delayed")!;
    expect(alert.message).toContain("Viagem");
    expect(alert.month).toBe(first.month);
    expect(cmp.verdict).toBe("tight");
  });

  it("alertas que já existiam sem a compra não aparecem de novo", () => {
    const stale = bank({ balanceCents: 100_000, balanceUpdatedAt: "2026-01-01T00:00:00.000Z" });
    const s = snapshot({ banks: [stale] });
    expect(computeAlerts(s, projectMonths(s, M, 12), null).map((a) => a.code)).toEqual(["balance_stale"]);
    const { cmp } = simulate(s, purchase({ amountCents: 1_000 }));
    // Só o que a compra cria: o mês atual passa a ter mais saídas que entradas
    expect(cmp.alertsAdded.map((a) => a.code)).toEqual(["deficit_months"]);
    expect(cmp.verdict).toBe("ok");
  });

  it("determinística: mesmo snapshot e compra, mesmo resultado", () => {
    const s = snapshot({ banks: [ACCOUNT, CARD], invoices: invoicesFor(2, 12) });
    const input = purchase({ amountCents: 123_456, installments: 7, bankId: 2, interestBps: 150 });
    expect(simulate(s, input).cmp).toEqual(simulate(s, input).cmp);
  });
});
