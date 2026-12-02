import { describe, expect, it } from "vitest";
import { computeAlerts } from "../../server/finance/alerts";
import { cashPosition, currentBudgetStatus, MAX_PROJECTION_MONTHS, projectMonths, realBalanceCents } from "../../server/finance/projection";
import type {
  Deduction,
  FinanceSnapshot,
  Goal,
  IncomeProfile,
  InstallmentRow,
  ProjectionMonth,
  Recurrence,
  ResolvedBudget,
  Revenue,
  SnapshotBank,
  SnapshotExpense,
  SnapshotInvoice,
} from "../../server/finance/types";
import { monthRange } from "../../shared/competence";

/**
 * Projeção (docs/PLANO-EVOLUCAO.md, 5.2) e alertas (5.3): funções puras
 * sobre um snapshot montado à mão. Hoje = 10/12/2026.
 */

const TODAY = "2026-12-10";
const M = "2026-12";

const bank = (over: Partial<SnapshotBank>): SnapshotBank => ({
  id: 1,
  name: "Conta",
  isCard: false,
  isCredit: false,
  balanceCents: null,
  balanceUpdatedAt: null,
  creditLimitCents: null,
  availableLimitCents: null,
  ...over,
});

const expense = (over: Partial<SnapshotExpense>): SnapshotExpense => ({
  id: 1,
  name: "Despesa",
  category: "outros",
  month: M,
  date: "2026-12-20",
  valueCents: 1_000,
  paid: false,
  balanceApplied: false,
  paidWithBenefit: false,
  paymentType: "debit",
  expenseType: "fixed",
  bankId: null,
  recurrenceId: null,
  installmentNumber: null,
  installmentTotal: null,
  onCard: false,
  ...over,
});

const rec = (over: Partial<Recurrence>): Recurrence => ({
  id: 1,
  name: "Academia",
  category: "saude",
  amountCents: 9_990,
  amountIsEstimate: false,
  dayOfMonth: 5,
  startMonth: "2026-01",
  endMonth: null,
  paymentType: "debit",
  paidWithBenefit: false,
  bankId: null,
  expenseType: "fixed",
  active: true,
  ...over,
});

const revenue = (over: Partial<Revenue>): Revenue => ({
  id: 1,
  description: "Receita",
  kind: "extra",
  amountCents: 10_000,
  isEstimate: false,
  isRestricted: false,
  bankId: null,
  competence: M,
  expectedDate: null,
  receivedDate: null,
  receivedAmountCents: null,
  balanceApplied: false,
  startMonth: null,
  endMonth: null,
  dayOfMonth: null,
  ...over,
});

const profile = (over: Partial<IncomeProfile> = {}): IncomeProfile => ({
  salaryCents: 500_000,
  valeCents: 0,
  otherCents: 0,
  grossSalaryCents: null,
  salaryMode: "net",
  netReferenceMonth: M,
  salaryDay: 5,
  salaryBankId: null,
  benefitDay: null,
  ...over,
});

const budgetFor = (month: string, variableBudgetCents: number | null = null, safetyMarginCents = 0): ResolvedBudget => ({
  month,
  totalBudgetCents: null,
  totalSource: null,
  variableBudgetCents,
  variableSource: variableBudgetCents == null ? null : "default",
  safetyMarginCents,
  categories: [],
});

function snapshot(over: Partial<FinanceSnapshot> = {}, months = 12): FinanceSnapshot {
  return {
    today: TODAY,
    fromMonth: M,
    months,
    banks: [bank({ balanceCents: 100_000 })],
    income: null,
    deductions: [],
    revenues: [],
    revenueReceipts: [],
    incomeOverrides: {},
    expenses: [],
    recurrences: [],
    recurrenceSkips: new Set(),
    installments: [],
    invoices: [],
    budgets: monthRange(M, months).map((m) => budgetFor(m)),
    goals: [],
    contributions: [],
    goalTargets: [],
    ...over,
  };
}

const at = (months: ProjectionMonth[], m: string) => months.find((x) => x.month === m)!;
const sources = (pm: ProjectionMonth) => pm.lines.map((l) => `${l.source}:${l.description}:${l.amountCents}:${l.status}`);

describe("saldo real", () => {
  it("soma só contas que não são cartão e têm saldo informado", () => {
    expect(
      realBalanceCents([
        bank({ id: 1, balanceCents: 100_000 }),
        bank({ id: 2, balanceCents: -20_000 }),
        bank({ id: 3, balanceCents: null }),
        bank({ id: 4, isCard: true, isCredit: true, balanceCents: 999_999 }),
      ]),
    ).toBe(80_000);
    expect(realBalanceCents([bank({ balanceCents: null })])).toBeNull();
  });
});

describe("projectMonths: regras de não contar duas vezes", () => {
  it("mês atual ignora efetivos (saldo aplicado, paga, data já passou); futuros contam", () => {
    const s = snapshot({
      expenses: [
        expense({ id: 1, valueCents: 1_000 }), // futura, não paga → confirmada
        expense({ id: 2, valueCents: 2_000, date: "2026-12-05" }), // já passou
        expense({ id: 3, valueCents: 4_000, paid: true }),
        expense({ id: 4, valueCents: 8_000, balanceApplied: true }),
        expense({ id: 5, valueCents: 16_000, month: "2027-01", date: "2027-01-03" }),
        expense({ id: 6, valueCents: 32_000, month: "2027-01", date: "2027-01-03", balanceApplied: true }),
      ],
    });
    const [dec, jan] = projectMonths(s, M, 2);
    expect(dec.outCents).toBe(1_000);
    expect(dec.effective.outCents).toBe(2_000 + 4_000 + 8_000);
    expect(jan.outCents).toBe(16_000);
    expect(jan.effective.outCents).toBe(0);
    expect(dec.closingCents).toBe(99_000);
    expect(jan.openingCents).toBe(99_000);
  });

  it("R1: compra no crédito do cartão conta só pela fatura (total − pago) no vencimento", () => {
    const s = snapshot({
      banks: [bank({ balanceCents: 100_000 }), bank({ id: 9, name: "Nubank", isCard: true, isCredit: true })],
      expenses: [
        expense({ id: 1, valueCents: 30_000, paymentType: "credit", bankId: 9, onCard: true }),
        // Crédito sem cartão cadastrado: despesa comum
        expense({ id: 2, valueCents: 5_000, paymentType: "credit", bankId: null, onCard: false }),
      ],
      invoices: [
        { bankId: 9, competence: M, totalCents: 50_000, paidCents: 20_000, remainingCents: 30_000, forecastCents: 0, dueDate: "2026-12-15" },
        { bankId: 9, competence: "2027-01", totalCents: 30_000, paidCents: 0, remainingCents: 30_000, forecastCents: 9_990, dueDate: "2027-01-15" },
      ],
      recurrences: [rec({ id: 4, paymentType: "credit", bankId: 9 })],
    });
    const [dec, jan] = projectMonths(s, M, 2);
    expect(sources(dec)).toEqual(["invoice:Fatura Nubank:30000:confirmado", "expense:Despesa:5000:confirmado"]);
    expect(dec.effective.outCents).toBe(20_000); // já pago da fatura
    // Recorrência no crédito do cartão: só pela previsão da fatura
    expect(sources(jan)).toEqual([
      "invoice:Fatura Nubank:30000:confirmado",
      "invoice:Fatura Nubank: recorrências a lançar:9990:previsto",
    ]);
  });

  it("R2: orçamento variável conta só o que ainda não foi usado (inclui crédito e recorrência variável)", () => {
    const s = snapshot({
      budgets: monthRange(M, 12).map((m) => budgetFor(m, 100_000)),
      expenses: [
        expense({ id: 1, valueCents: 30_000, expenseType: "variable", date: "2026-12-02" }),
        expense({ id: 2, valueCents: 20_000, expenseType: "variable", paymentType: "credit", bankId: 9, onCard: true }),
        expense({ id: 3, valueCents: 7_000, expenseType: "variable", paidWithBenefit: true }), // benefício: fora
      ],
      recurrences: [rec({ id: 1, amountCents: 15_000, expenseType: "variable", startMonth: "2027-01" })],
    });
    const [dec, jan, feb] = projectMonths(s, M, 3);
    expect(dec.lines.find((l) => l.source === "variable_budget")).toMatchObject({ amountCents: 50_000, status: "estimado" });
    expect(jan.lines.find((l) => l.source === "variable_budget")?.amountCents).toBe(85_000);
    expect(jan.outCents).toBe(15_000 + 85_000);
    expect(feb.outCents).toBe(100_000);
  });

  it("R2: gasto variável acima do orçamento não gera saída negativa", () => {
    const s = snapshot({
      budgets: [budgetFor(M, 10_000)],
      expenses: [expense({ valueCents: 30_000, expenseType: "variable", date: "2026-12-02" })],
    }, 1);
    const [dec] = projectMonths(s, M, 1);
    expect(dec.lines.some((l) => l.source === "variable_budget")).toBe(false);
  });

  it("R3: recorrência lançada conta pela despesa; mês pulado não gera nada", () => {
    const s = snapshot({
      recurrences: [rec({ id: 1, amountCents: 10_000, dayOfMonth: 20 }), rec({ id: 2, amountCents: 5_000, amountIsEstimate: true })],
      expenses: [expense({ id: 50, recurrenceId: 1, valueCents: 12_000, date: "2026-12-20" })],
      recurrenceSkips: new Set(["2|2027-01"]),
    });
    const [dec, jan, feb] = projectMonths(s, M, 3);
    expect(sources(dec)).toEqual(["recurrence:Academia:5000:estimado", "expense:Despesa:12000:confirmado"]);
    expect(sources(jan)).toEqual(["recurrence:Academia:10000:previsto"]);
    expect(feb.outCents).toBe(15_000);
  });

  it("R4: desconto em folha nunca vira saída; ao terminar, o líquido sobe e aparece como liberado", () => {
    const consignado: Deduction = {
      id: 7,
      description: "Consignado Caixa",
      nature: "consignado",
      amountCents: 50_000,
      startMonth: "2026-01",
      endMonth: "2027-01",
      installmentTotal: null,
      status: "active",
      notes: null,
    };
    const s = snapshot({ income: profile(), deductions: [consignado] });
    const [, jan, feb] = projectMonths(s, M, 3);
    expect(jan.lines.every((l) => l.direction === "in")).toBe(true);
    expect(jan.inCents).toBe(500_000);
    expect(feb.inCents).toBe(550_000);
    expect(feb.freed).toEqual([{ kind: "deduction", refId: 7, description: "Consignado Caixa", amountCents: 50_000 }]);
    expect(jan.debtRemainingCents).toBe(0);
  });

  it("R5: vale e receita restrita ficam fora do fluxo; despesa paga com benefício não sai do banco", () => {
    const s = snapshot({
      income: profile({ valeCents: 60_000 }),
      revenues: [revenue({ id: 2, amountCents: 30_000, isRestricted: true, competence: "2027-01" })],
      expenses: [expense({ valueCents: 5_000, paidWithBenefit: true })],
    });
    const [dec, jan] = projectMonths(s, M, 2);
    expect(dec.outCents).toBe(0);
    expect(dec.restrictedBenefitCents).toBe(60_000);
    expect(jan.restrictedBenefitCents).toBe(90_000);
    expect(jan.inCents).toBe(500_000);
  });

  it("R6: aporte previsto em meta reduz o saldo livre, não o saldo final", () => {
    const goal: Goal = {
      id: 3,
      name: "Viagem",
      kind: "travel",
      icon: null,
      targetCents: 40_000,
      initialCents: 10_000,
      plannedMonthlyCents: 20_000,
      targetMonth: null,
      bankId: null,
      priority: 0,
      status: "active",
    };
    const s = snapshot({ goals: [goal] });
    const [dec, jan, feb] = projectMonths(s, M, 3);
    expect(dec.closingCents).toBe(100_000);
    expect(dec.goalContributionsCents).toBe(20_000);
    expect(dec.outCents).toBe(0);
    expect(dec.reservedForGoalsCents).toBe(30_000);
    expect(dec.freeCents).toBe(70_000);
    // Faltavam 10.000 depois de dezembro: o aporte é limitado ao alvo
    expect(jan.goalContributionsCents).toBe(10_000);
    expect(feb.goalContributionsCents).toBe(0);
    expect(feb.freeCents).toBe(100_000 - 40_000);
  });

  it("R7: despesa sem conta (dinheiro, empréstimo) é saída normal", () => {
    const s = snapshot({ expenses: [expense({ bankId: null, paymentType: null, valueCents: 7_500 })] });
    expect(projectMonths(s, M, 1)[0].outCents).toBe(7_500);
  });

  it("renda: salário pendente só antes do dia; sem dia informado, já recebido; valor do mês substitui", () => {
    const pending = snapshot({ income: profile({ salaryDay: 15, otherCents: 20_000 }) });
    expect(sources(projectMonths(pending, M, 1)[0])).toEqual([
      "salary:Salário líquido:500000:previsto",
      "other_income:Outras rendas:20000:previsto",
    ]);
    const received = snapshot({ income: profile({ salaryDay: null }) });
    const [dec, jan] = projectMonths(received, M, 2);
    expect(dec.inCents).toBe(0);
    expect(dec.effective.inCents).toBe(500_000);
    expect(jan.inCents).toBe(500_000);
    const override = snapshot({ income: profile(), incomeOverrides: { "2027-01": 420_000 } });
    expect(sources(projectMonths(override, M, 2)[1])).toEqual(["salary:Renda do mês (valor específico):420000:previsto"]);
  });

  it("receitas: extraordinária confirmada, recorrente prevista ou estimada, recebida fora", () => {
    const s = snapshot({
      revenues: [
        revenue({ id: 1, description: "Bônus", kind: "extraordinary", amountCents: 100_000, competence: "2027-01", expectedDate: "2027-01-20" }),
        revenue({ id: 2, description: "Freela", kind: "recurring", amountCents: 20_000, isEstimate: true, competence: null, startMonth: "2026-12", dayOfMonth: 25 }),
        revenue({ id: 3, description: "Venda", amountCents: 40_000, receivedDate: "2026-12-02" }),
      ],
    });
    const [dec, jan] = projectMonths(s, M, 2);
    expect(sources(dec)).toEqual(["revenue:Freela:20000:estimado"]);
    expect(dec.effective.inCents).toBe(40_000);
    expect(sources(jan)).toEqual(["revenue:Bônus:100000:confirmado", "revenue:Freela:20000:estimado"]);
    expect(jan.byStatus.confirmado.inCents).toBe(100_000);
    expect(jan.byStatus.estimado.inCents).toBe(20_000);
  });

  it("`from` posterior descarta os meses anteriores, mas o saldo de abertura vem do mês atual", () => {
    const s = snapshot({ expenses: [expense({ valueCents: 10_000 })] });
    const [jan] = projectMonths(s, "2027-01", 1);
    expect(jan.month).toBe("2027-01");
    expect(jan.openingCents).toBe(90_000);
    // `from` no passado vira o mês atual
    expect(projectMonths(s, "2026-06", 1)[0].month).toBe(M);
  });

  it("36 meses, determinística e sem alterar o snapshot", () => {
    const s = snapshot({ income: profile(), recurrences: [rec({ amountCents: 100_000 })], budgets: monthRange(M, 36).map((m) => budgetFor(m, 50_000)) }, 36);
    const before = JSON.stringify({ ...s, recurrenceSkips: [...s.recurrenceSkips] });
    const a = projectMonths(s, M, MAX_PROJECTION_MONTHS);
    const b = projectMonths(s, M, MAX_PROJECTION_MONTHS);
    expect(a).toHaveLength(36);
    expect(a[35].month).toBe("2029-11");
    expect(b).toEqual(a);
    expect(JSON.stringify({ ...s, recurrenceSkips: [...s.recurrenceSkips] })).toBe(before);
    // Dez: recorrência (dia 5 já passou, mas não foi lançada) + orçamento; salário já recebido
    expect(a[0].closingCents).toBe(100_000 - 150_000);
    expect(a[35].closingCents).toBe(-50_000 + 35 * (500_000 - 150_000));
  });

  it("recusa período maior que o snapshot", () => {
    expect(() => projectMonths(snapshot({}, 3), M, 4)).toThrow();
  });
});

describe("caixa do mês atual para o limite seguro (Fase 6)", () => {
  it("entradas sem estimadas, saídas sem o orçamento variável, metas separadas", () => {
    const s = snapshot({
      income: profile({ salaryDay: 15, valeCents: 80_000, otherCents: 20_000 }),
      banks: [bank({ balanceCents: 280_000 }), bank({ id: 9, name: "Nubank", isCard: true, isCredit: true })],
      revenues: [
        revenue({ id: 1, amountCents: 10_000 }),
        revenue({ id: 2, amountCents: 20_000, isEstimate: true }),
        revenue({ id: 3, amountCents: 40_000, receivedDate: "2026-12-02" }),
        revenue({ id: 4, amountCents: 80_000, isRestricted: true }),
      ],
      expenses: [
        expense({ id: 1, valueCents: 1_000 }),
        expense({ id: 2, valueCents: 2_000, date: "2026-12-05" }),
        expense({ id: 3, valueCents: 4_000, paid: true }),
        expense({ id: 4, valueCents: 8_000, balanceApplied: true }),
        expense({ id: 5, valueCents: 16_000, onCard: true, paymentType: "credit", bankId: 9 }),
        expense({ id: 6, valueCents: 32_000, paidWithBenefit: true }),
        expense({ id: 7, recurrenceId: 2, valueCents: 9_990 }),
      ],
      invoices: [
        { bankId: 9, competence: M, totalCents: 50_000, paidCents: 0, remainingCents: 50_000, forecastCents: 3_000, dueDate: "2026-12-15" },
      ],
      recurrences: [
        rec({ id: 1 }),
        rec({ id: 2 }),
        rec({ id: 3 }),
        rec({ id: 4, paymentType: "credit", bankId: 9 }),
        rec({ id: 5, startMonth: "2027-01" }),
        rec({ id: 6, paidWithBenefit: true }),
      ],
      recurrenceSkips: new Set([`3|${M}`]),
      budgets: [budgetFor(M, 100_000)],
    }, 1);
    const [dec] = projectMonths(s, M, 1);
    expect(cashPosition(s, dec)).toEqual({
      realBalanceCents: 280_000,
      pendingInCents: 520_000 + 10_000,
      pendingOutCents: 1_000 + 9_990 + 50_000 + 3_000 + 9_990,
      plannedGoalsCents: 0,
      reservedGoalsCents: 0,
    });
    // Depois do dia do salário, só a receita
    const after = { ...s, today: "2026-12-15" };
    expect(cashPosition(after, projectMonths(after, M, 1)[0]).pendingInCents).toBe(10_000);

    const status = currentBudgetStatus(s, dec)!;
    expect(status.cash).toEqual(cashPosition(s, dec));
    expect(status.safeBasis).toBe("cash_and_budget");
  });
});

// ─── Cenário completo ─────────────────────────────────────────────────────────

/**
 * Hoje 10/12/2026, R$ 4.000 na conta, salário líquido R$ 5.000 (dia 5, já
 * recebido), consignado de R$ 500 até jan/2027, aluguel recorrente R$ 2.000
 * (dezembro lançado e vencido), empréstimo sem conta de R$ 1.500 até fev/2027,
 * celular parcelado em 3x de R$ 400 no Nubank (faturas jan–mar), dentista de
 * R$ 2.000 em jan, freela estimado de R$ 200/mês, bônus de R$ 1.000 em abr,
 * orçamento variável de R$ 1.000 e meta Viagem (R$ 3.000 até mar/2027).
 */
function fullScenario(): FinanceSnapshot {
  const months = 6;
  const g1 = (n: number, month: string, id: number): InstallmentRow => ({
    id,
    name: "Celular",
    month,
    valueCents: 40_000,
    paid: false,
    installmentGroupId: "g1",
    installmentNumber: n,
    installmentTotal: 3,
    installmentEndMonth: "2027-02",
    bank: "Nubank",
    paymentType: "credit",
  });
  const celular = (n: number, month: string, id: number) =>
    expense({ id, name: "Celular", month, date: `${month}-08`, valueCents: 40_000, paymentType: "credit", bankId: 2, onCard: true, installmentNumber: n, installmentTotal: 3 });
  return snapshot(
    {
      banks: [
        bank({ id: 1, name: "Conta", balanceCents: 400_000, balanceUpdatedAt: "2026-12-01T12:00:00.000Z" }),
        bank({ id: 2, name: "Nubank", isCard: true, isCredit: true, creditLimitCents: 500_000, availableLimitCents: 40_000 }),
      ],
      income: profile({ valeCents: 60_000 }),
      deductions: [
        { id: 7, description: "Consignado Caixa", nature: "consignado", amountCents: 50_000, startMonth: "2026-01", endMonth: "2027-01", installmentTotal: null, status: "active", notes: null },
      ],
      revenues: [
        revenue({ id: 1, description: "Freela", kind: "recurring", amountCents: 20_000, isEstimate: true, competence: null, startMonth: "2027-01", dayOfMonth: 25 }),
        revenue({ id: 2, description: "Bônus", kind: "extraordinary", amountCents: 100_000, competence: "2027-04", expectedDate: "2027-04-20" }),
      ],
      recurrences: [
        rec({ id: 10, name: "Aluguel", amountCents: 200_000, dayOfMonth: 10, bankId: 1 }),
        rec({ id: 11, name: "Empréstimo", amountCents: 150_000, dayOfMonth: 20, paymentType: null, startMonth: "2026-06", endMonth: "2027-02" }),
      ],
      expenses: [
        expense({ id: 100, name: "Aluguel", recurrenceId: 10, valueCents: 200_000, date: "2026-12-10", bankId: 1 }),
        expense({ id: 101, name: "Mercado", valueCents: 30_000, expenseType: "variable", date: "2026-12-03", bankId: 1, balanceApplied: true }),
        celular(1, "2026-12", 102),
        celular(2, "2027-01", 103),
        celular(3, "2027-02", 104),
        expense({ id: 105, name: "Dentista", month: "2027-01", date: "2027-01-15", valueCents: 200_000, paymentType: null }),
        expense({ id: 106, name: "Lanche", valueCents: 5_000, paidWithBenefit: true }),
      ],
      installments: [g1(1, "2026-12", 102), g1(2, "2027-01", 103), g1(3, "2027-02", 104)],
      invoices: [
        { bankId: 2, competence: "2026-12", totalCents: 80_000, paidCents: 0, remainingCents: 80_000, forecastCents: 0, dueDate: "2026-12-15" },
        { bankId: 2, competence: "2027-01", totalCents: 40_000, paidCents: 0, remainingCents: 40_000, forecastCents: 0, dueDate: "2027-01-15" },
        { bankId: 2, competence: "2027-02", totalCents: 40_000, paidCents: 0, remainingCents: 40_000, forecastCents: 0, dueDate: "2027-02-15" },
        { bankId: 2, competence: "2027-03", totalCents: 40_000, paidCents: 0, remainingCents: 40_000, forecastCents: 0, dueDate: "2027-03-15" },
      ],
      budgets: monthRange(M, months).map((m) => budgetFor(m, 100_000)),
      goals: [
        { id: 3, name: "Viagem", kind: "travel", icon: null, targetCents: 300_000, initialCents: 0, plannedMonthlyCents: null, targetMonth: "2027-03", bankId: null, priority: 0, status: "active" },
      ],
      contributions: [
        { id: 1, goalId: 3, amountCents: 50_000, competence: "2026-11", date: "2026-11-05", fromBankId: null, toBankId: null, note: null },
      ],
    },
    months,
  );
}

describe("cenário completo", () => {
  const s = fullScenario();
  const months = projectMonths(s, M, 6);

  it("saldo mês a mês: negativo em janeiro, recupera com o fim do consignado e do empréstimo", () => {
    expect(months.map((m) => [m.month, m.inCents, m.outCents, m.closingCents])).toEqual([
      // Dez: salário já recebido; fatura 800 + empréstimo 1.500 + variável 1.000 − 300 usados
      ["2026-12", 0, 80_000 + 150_000 + 70_000, 100_000],
      // Jan: salário + freela; aluguel, empréstimo, dentista, fatura do celular, variável
      ["2027-01", 520_000, 200_000 + 150_000 + 200_000 + 40_000 + 100_000, -70_000],
      // Fev: consignado acabou (+500 no líquido)
      ["2027-02", 570_000, 200_000 + 150_000 + 40_000 + 100_000, 10_000],
      // Mar: empréstimo acabou; última fatura do celular
      ["2027-03", 570_000, 200_000 + 40_000 + 100_000, 240_000],
      ["2027-04", 670_000, 300_000, 610_000],
      ["2027-05", 570_000, 300_000, 880_000],
    ]);
  });

  it("nunca conta a compra do cartão e a fatura juntas", () => {
    for (const m of months) {
      expect(m.lines.some((l) => l.source === "expense" && l.description.startsWith("Celular"))).toBe(false);
    }
    expect(at(months, "2027-01").lines.filter((l) => l.source === "invoice").map((l) => l.amountCents)).toEqual([40_000]);
  });

  it("efetivo, confirmado, previsto e estimado separados", () => {
    const dec = at(months, "2026-12");
    expect(dec.effective).toEqual({ inCents: 500_000, outCents: 200_000 + 30_000 });
    expect(dec.resultCents).toBe(500_000 - 230_000 - 300_000);
    expect(dec.deficit).toBe(true);
    const jan = at(months, "2027-01");
    expect(jan.byStatus).toEqual({
      confirmado: { inCents: 0, outCents: 200_000 + 40_000 },
      previsto: { inCents: 500_000, outCents: 200_000 + 150_000 },
      estimado: { inCents: 20_000, outCents: 100_000 },
    });
    expect(at(months, "2027-04").byStatus.confirmado.inCents).toBe(100_000);
  });

  it("meses deficitários e saldo negativo", () => {
    expect(months.filter((m) => m.deficit).map((m) => m.month)).toEqual(["2026-12", "2027-01"]);
    expect(months.filter((m) => m.negative).map((m) => m.month)).toEqual(["2027-01"]);
  });

  it("evolução das dívidas e valor liberado no fim do empréstimo", () => {
    // fim de dez: celular (2 × 400) + empréstimo (2 × 1.500) + consignado (1 × 500)
    expect(months.map((m) => m.debtRemainingCents)).toEqual([430_000, 190_000, 0, 0, 0, 0]);
    expect(at(months, "2027-02").freed).toEqual([{ kind: "deduction", refId: 7, description: "Consignado Caixa", amountCents: 50_000 }]);
    expect(at(months, "2027-03").freed).toEqual([
      { kind: "installment", refId: "g1", description: "Celular", amountCents: 40_000 },
      { kind: "recurrence", refId: 11, description: "Empréstimo", amountCents: 150_000 },
    ]);
    expect(at(months, "2027-03").freedCents).toBe(190_000);
    expect(at(months, "2027-03").lines.some((l) => l.description === "Empréstimo")).toBe(false);
  });

  it("metas: aportes automáticos até a data limite reduzem só o livre", () => {
    expect(months.map((m) => m.goalContributionsCents)).toEqual([62_500, 62_500, 62_500, 62_500, 0, 0]);
    expect(months.map((m) => m.reservedForGoalsCents)).toEqual([112_500, 175_000, 237_500, 300_000, 300_000, 300_000]);
    expect(at(months, "2026-12").freeCents).toBe(100_000 - 112_500);
    expect(months.map((m) => m.restrictedBenefitCents)).toEqual(Array(6).fill(60_000));
  });

  it("alertas: déficit, saldo negativo, fatura, limite, meta atrasada e fim de dívidas", () => {
    const alerts = computeAlerts(s, months, currentBudgetStatus(s, months[0]));
    expect(alerts[0]).toMatchObject({ code: "negative_balance", severity: "danger", month: "2027-01", amountCents: -70_000 });
    expect(alerts[0].message).toBe("Seu saldo previsto fica negativo em jan/2027: -R$ 700,00.");
    const codes = alerts.map((a) => `${a.code}${a.month ? `@${a.month}` : ""}`);
    expect(codes).toEqual([
      "negative_balance@2027-01",
      "card_limit_high",
      "goal_behind",
      "deficit_months@2026-12",
      "low_free_balance@2026-12",
      "invoice_due_soon@2026-12",
      "debt_ending@2027-01",
      "installment_ending@2027-02",
      "debt_ending@2027-02",
    ]);
    const byCode = (code: string) => alerts.filter((a) => a.code === code);
    expect(byCode("deficit_months")[0].message).toContain("2 meses têm mais saídas que entradas");
    expect(byCode("invoice_due_soon")[0].message).toBe("A fatura Nubank de R$ 800,00 vence em 15/12.");
    expect(byCode("card_limit_high")[0].message).toContain("92% do limite");
    expect(byCode("goal_behind")[0].message).toContain("guarde R$ 625,00 por mês");
    const loan = byCode("debt_ending").find((a) => a.refId === 11)!;
    expect(loan.message).toBe("Empréstimo termina em fev/2027: sobram R$ 1.500,00 por mês a partir de mar/2027.");
  });
});

describe("computeAlerts: orçamento e dados", () => {
  it("orçamento estourado, saldo desatualizado, consignado sem término e parcelamento duplicado", () => {
    const dup = (id: number, group: string): InstallmentRow => ({
      id,
      name: "TV",
      month: "2027-01",
      valueCents: 25_000,
      paid: false,
      installmentGroupId: group,
      installmentNumber: 2,
      installmentTotal: 10,
      installmentEndMonth: "2027-09",
      bank: null,
      paymentType: "debit",
    });
    const s = snapshot({
      banks: [bank({ balanceCents: 10_000_000, balanceUpdatedAt: "2026-10-01T12:00:00.000Z" })],
      budgets: [{ ...budgetFor(M, 10_000), categories: [{ category: "lazer", budgetCents: 5_000, source: "default" }] }],
      expenses: [expense({ category: "lazer", expenseType: "variable", valueCents: 18_000, date: "2026-12-02" })],
      deductions: [
        { id: 8, description: "Empréstimo Banco X", nature: "consignado", amountCents: 30_000, startMonth: "2026-05", endMonth: null, installmentTotal: null, status: "active", notes: null },
      ],
      installments: [dup(1, "a"), dup(2, "b")],
    }, 1);
    const months = projectMonths(s, M, 1);
    const codes = computeAlerts(s, months, currentBudgetStatus(s, months[0])).map((a) => a.code);
    // Alertas sem mês vêm antes dos com mês na mesma gravidade; o gasto já feito deixa o mês deficitário
    expect(codes).toEqual([
      "possible_duplicate_installments",
      "deficit_months",
      "variable_budget_exceeded",
      "category_budget_exceeded",
      "deduction_end_pending",
      "balance_stale",
    ]);
  });

  it("sem nada a avisar, nenhum alerta", () => {
    const s = snapshot({ income: profile() }, 3);
    expect(computeAlerts(s, projectMonths(s, M, 3), null)).toEqual([]);
  });
});

describe("projeção: dívidas que terminaram no mês anterior", () => {
  // Parcelamento de 3x que terminou em nov/2026 (mês anterior ao atual)
  const ended = (id: number, group: string, n: number, month: string): InstallmentRow => ({
    id,
    name: "Geladeira",
    month,
    valueCents: 30_000,
    paid: false,
    installmentGroupId: group,
    installmentNumber: n,
    installmentTotal: 3,
    installmentEndMonth: "2026-11",
    bank: null,
    paymentType: "debit",
  });

  it("o mês atual mostra o valor liberado de parcelamento e de empréstimo, sem dívida nem alerta de duplicidade", () => {
    const s = snapshot(
      {
        // Dois parcelamentos idênticos já terminados: não são mais "possível duplicidade"
        installments: [
          ended(1, "a", 1, "2026-09"), ended(2, "a", 2, "2026-10"), ended(3, "a", 3, "2026-11"),
          ended(4, "b", 1, "2026-09"), ended(5, "b", 2, "2026-10"), ended(6, "b", 3, "2026-11"),
        ],
        recurrences: [rec({ id: 9, name: "Empréstimo", amountCents: 100_000, startMonth: "2026-06", endMonth: "2026-11" })],
      },
      2,
    );
    const months = projectMonths(s, M, 2);
    expect(months[0].freed).toEqual([
      { kind: "installment", refId: "a", description: "Geladeira", amountCents: 30_000 },
      { kind: "installment", refId: "b", description: "Geladeira", amountCents: 30_000 },
      { kind: "recurrence", refId: 9, description: "Empréstimo", amountCents: 100_000 },
    ]);
    expect(months[0].freedCents).toBe(160_000);
    expect(months[1].freed).toEqual([]);
    expect(months.map((m) => m.debtRemainingCents)).toEqual([0, 0]);
    const codes = computeAlerts(s, months, null).map((a) => a.code);
    expect(codes).not.toContain("possible_duplicate_installments");
    expect(codes).not.toContain("installment_ending"); // liberado no mês atual = terminou no mês passado
  });
});
