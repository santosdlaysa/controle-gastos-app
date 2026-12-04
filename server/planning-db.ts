import { and, eq, gte, inArray, isNotNull, lte } from "drizzle-orm";
import { banks, budgets, expenses } from "../drizzle/schema";
import { addMonths, monthDiff, monthRange, type Competence } from "../shared/competence";
import { toCents } from "../shared/money";
import { loadBudgetExpenses, loadResolvedBudget, loadResolvedBudgets } from "./budget-db";
import { cardAvailableLimit, listInvoices } from "./card-db";
import type { Db } from "./db";
import { computeAlerts } from "./finance/alerts";
import { cardPurchaseMatcher } from "./finance/card";
import { ensureMonthMaterialized } from "./finance/materialize";
import { budgetStatus } from "./finance/budget";
import { debtsAt, type DebtsSummary } from "./finance/installments";
import {
  loadDeductions,
  loadIncomeProfile,
  loadOpenInstallmentRows,
  loadRecurrenceActivity,
  loadRecurrences,
  loadRecurrenceSkips,
  loadRevenueReceipts,
  loadRevenues,
} from "./finance/loader";
import { currentBudgetStatus, MAX_PROJECTION_MONTHS, projectMonths, realBalanceCents } from "./finance/projection";
import {
  applyScenario,
  compareScenario,
  lastAffectedMonth,
  monthsToCover,
  planPurchase,
  type PurchaseBank,
  type PurchaseInput,
  type PurchasePlan,
  type ScenarioComparison,
} from "./finance/scenario";
import { monthSummary, summaryMonthsNeeded, type MonthSummary } from "./finance/summary";
import type { Alert, BudgetStatus, Cents, FinanceSnapshot, ProjectionMonth, SnapshotBank, SnapshotInvoice } from "./finance/types";
import { loadContributions, loadGoals, loadTargets } from "./goal-db";
import { onceMaterialized, sharedRead } from "./_core/user-data-cache";

/**
 * Serviço central de planejamento (docs/PLANO-EVOLUCAO.md, Fase 5).
 * loadSnapshot é a leitura do banco; projeção, alertas e o caixa do limite
 * seguro (Fase 6) são funções puras de server/finance/ sobre o snapshot.
 * Tudo filtrado por userId.
 */

/** Horizonte dos alertas quando ninguém pede um período. */
export const ALERTS_HORIZON_MONTHS = 12;

/**
 * Lê tudo o que a projeção de `count` competências a partir do mês de hoje
 * precisa. Despesas: de 2 meses antes (compras no crédito vencem até 2 meses
 * depois) até a última competência (no mínimo o mês seguinte, o último que
 * pode ter recorrências lançadas).
 */
/**
 * Snapshot compartilhado: resumo, projeção, orçamento e alertas da Home pedem
 * o mesmo quadro ao mesmo tempo. Carrega pelo menos ALERTS_HORIZON_MONTHS meses
 * (cobre os pedidos menores; projectMonths aceita snapshot maior que o pedido)
 * e reaproveita por alguns segundos — qualquer gravação do usuário descarta.
 * Somente leitura: quem altera o snapshot (cenários) recebe uma cópia via applyScenario.
 */
export function loadSnapshot(db: Db, userId: number, today: string, count: number): Promise<FinanceSnapshot> {
  const n = Math.max(1, count, ALERTS_HORIZON_MONTHS);
  return sharedRead(userId, `snapshot|${today}|${n}`, () => loadSnapshotFromDb(db, userId, today, n));
}

export async function loadSnapshotFromDb(db: Db, userId: number, today: string, count: number): Promise<FinanceSnapshot> {
  const current = today.slice(0, 7);
  const n = Math.max(1, count);
  const months = monthRange(current, n);
  const last = months[n - 1];
  const expensesTo = last > addMonths(current, 1) ? last : addMonths(current, 1);

  const [
    bankRows,
    income,
    deductions,
    revenues,
    revenueReceipts,
    overrides,
    expenseRows,
    recurrences,
    installments,
    resolvedBudgets,
    goals,
    contributions,
    goalTargets,
  ] = await Promise.all([
    db.select().from(banks).where(eq(banks.userId, userId)),
    loadIncomeProfile(db, userId),
    loadDeductions(db, userId),
    loadRevenues(db, userId),
    loadRevenueReceipts(db, userId),
    db
      .select({ month: budgets.month, incomeOverride: budgets.incomeOverride })
      .from(budgets)
      .where(and(eq(budgets.userId, userId), inArray(budgets.month, months), isNotNull(budgets.incomeOverride))),
    db
      .select({
        id: expenses.id,
        name: expenses.name,
        category: expenses.category,
        month: expenses.month,
        date: expenses.date,
        value: expenses.value,
        paid: expenses.paid,
        balanceApplied: expenses.balanceApplied,
        paidWithBenefit: expenses.paidWithBenefit,
        paymentType: expenses.paymentType,
        expenseType: expenses.expenseType,
        bankId: expenses.bankId,
        bank: expenses.bank,
        recurrenceId: expenses.recurrenceId,
        installmentNumber: expenses.installmentNumber,
        installmentTotal: expenses.installmentTotal,
      })
      .from(expenses)
      .where(and(eq(expenses.userId, userId), gte(expenses.month, addMonths(current, -2)), lte(expenses.month, expensesTo))),
    loadRecurrences(db, userId),
    // Desde o mês anterior: um parcelamento que terminou nele libera o valor no mês atual
    loadOpenInstallmentRows(db, userId, addMonths(current, -1)),
    loadResolvedBudgets(db, userId, months),
    loadGoals(db, userId),
    loadContributions(db, userId),
    loadTargets(db, userId),
  ]);

  // Cartão: marcado como crédito ou com limite (mesma regra de card.getSummaries)
  const cards = bankRows.filter((b) => b.isCredit || b.creditLimit != null);
  const cardIds = new Set(cards.map((c) => c.id));
  const isCardPurchase = cardPurchaseMatcher(cards);

  const [recurrenceSkips, cardData] = await Promise.all([
    loadRecurrenceSkips(db, recurrences.map((r) => r.id), current),
    Promise.all(
      cards.map(async (card) => {
        const [invoices, availableLimitCents] = await Promise.all([
          listInvoices(db, userId, card.id, current, n, today),
          cardAvailableLimit(db, userId, card, today),
        ]);
        return { card, invoices, availableLimitCents };
      }),
    ),
  ]);
  const available = new Map(cardData.map((c) => [c.card.id, c.availableLimitCents]));

  const snapshotBanks: SnapshotBank[] = bankRows.map((b) => ({
    id: b.id,
    name: b.name,
    isCard: cardIds.has(b.id),
    isCredit: b.isCredit,
    balanceCents: b.debitBalance == null ? null : toCents(b.debitBalance),
    balanceUpdatedAt: b.balanceUpdatedAt ? b.balanceUpdatedAt.toISOString() : null,
    creditLimitCents: b.creditLimit == null ? null : toCents(b.creditLimit),
    availableLimitCents: available.get(b.id) ?? null,
    closingDay: b.closingDay,
    dueDay: b.dueDay,
  }));

  const invoices: SnapshotInvoice[] = cardData.flatMap(({ card, invoices }) =>
    invoices.map((inv) => ({
      bankId: card.id,
      competence: inv.competence,
      totalCents: inv.totalCents,
      paidCents: inv.paidCents,
      remainingCents: inv.remainingCents,
      forecastCents: inv.forecastCents,
      dueDate: inv.dueDate,
    })),
  );

  return {
    today,
    fromMonth: current,
    months: n,
    banks: snapshotBanks,
    income,
    deductions,
    revenues,
    revenueReceipts,
    incomeOverrides: Object.fromEntries(overrides.map((o) => [o.month, toCents(o.incomeOverride)])),
    expenses: expenseRows.map((e) => ({
      id: e.id,
      name: e.name,
      category: e.category,
      month: e.month,
      date: e.date,
      valueCents: toCents(e.value),
      paid: e.paid ?? false,
      balanceApplied: e.balanceApplied,
      paidWithBenefit: e.paidWithBenefit,
      paymentType: e.paymentType,
      expenseType: e.expenseType,
      bankId: e.bankId,
      recurrenceId: e.recurrenceId,
      installmentNumber: e.installmentNumber,
      installmentTotal: e.installmentTotal,
      // Crédito de um cartão conta pela fatura (mesma regra de card-db.cardExpensesWhere)
      onCard: isCardPurchase(e),
    })),
    recurrences,
    recurrenceSkips,
    installments,
    invoices,
    budgets: resolvedBudgets,
    goals,
    contributions,
    goalTargets,
  };
}

export type ProjectionResult = {
  today: string;
  currentMonth: Competence;
  from: Competence;
  /** Alguma conta tem saldo informado? Sem saldo, a projeção parte de R$ 0. */
  hasBalance: boolean;
  realBalanceCents: Cents;
  months: ProjectionMonth[];
  alerts: Alert[];
  summary: {
    totalInCents: Cents;
    totalOutCents: Cents;
    goalContributionsCents: Cents;
    finalClosingCents: Cents;
    finalFreeCents: Cents;
    lowest: { month: Competence; closingCents: Cents };
    deficitMonths: Competence[];
    negativeMonths: Competence[];
  };
};

/** Projeção de `count` meses a partir de `from` (≥ mês atual), com os alertas do período. */
export async function getProjection(
  db: Db,
  userId: number,
  today: string,
  from: Competence,
  count: number,
): Promise<ProjectionResult> {
  const current = today.slice(0, 7);
  const total = monthDiff(current, from) + count;
  const s = await loadSnapshot(db, userId, today, total);
  const all = projectMonths(s, current, total);
  const alerts = computeAlerts(s, all, currentBudgetStatus(s, all[0]));
  const months = all.filter((m) => m.month >= from);
  const real = realBalanceCents(s.banks);
  const lastMonth = months[months.length - 1];

  return {
    today,
    currentMonth: current,
    from,
    hasBalance: real != null,
    realBalanceCents: real ?? 0,
    months,
    alerts,
    summary: {
      totalInCents: months.reduce((sum, m) => sum + m.inCents, 0),
      totalOutCents: months.reduce((sum, m) => sum + m.outCents, 0),
      goalContributionsCents: months.reduce((sum, m) => sum + m.goalContributionsCents, 0),
      finalClosingCents: lastMonth.closingCents,
      finalFreeCents: lastMonth.freeCents,
      lowest: months.reduce(
        (low, m) => (m.closingCents < low.closingCents ? { month: m.month, closingCents: m.closingCents } : low),
        { month: months[0].month, closingCents: months[0].closingCents },
      ),
      deficitMonths: months.filter((m) => m.deficit).map((m) => m.month),
      negativeMonths: months.filter((m) => m.negative).map((m) => m.month),
    },
  };
}

/** Alertas dos próximos ALERTS_HORIZON_MONTHS meses (a partir do mês atual). */
export async function getAlerts(db: Db, userId: number, today: string): Promise<Alert[]> {
  const current = today.slice(0, 7);
  const s = await loadSnapshot(db, userId, today, ALERTS_HORIZON_MONTHS);
  const months = projectMonths(s, current, ALERTS_HORIZON_MONTHS);
  return computeAlerts(s, months, currentBudgetStatus(s, months[0]));
}

/**
 * Status do orçamento da competência. No mês atual o caixa do limite seguro
 * vem da projeção (mesmas regras, nunca diverge); nos demais não há caixa.
 */
export async function getBudgetStatus(db: Db, userId: number, month: Competence, today: string): Promise<BudgetStatus> {
  const current = today.slice(0, 7);
  if (month === current) {
    const s = await loadSnapshot(db, userId, today, 1);
    const status = currentBudgetStatus(s, projectMonths(s, current, 1)[0]);
    if (status) return status;
  }
  const [resolved, monthExpenses] = await Promise.all([
    loadResolvedBudget(db, userId, month),
    loadBudgetExpenses(db, userId, month),
  ]);
  return budgetStatus(resolved, monthExpenses, null, today);
}

/**
 * Resumo da competência para a Home (Fase 1): uma leitura só com saldo real,
 * renda, despesas do mês e do seguinte, saldo previsto, orçamento e limite
 * seguro, próximas faturas, parcelas terminando e alertas. Lança as
 * recorrências do mês e do seguinte como expense.getByMonth (idempotente),
 * para os totais baterem com as listas.
 */
export async function getMonthSummary(db: Db, userId: number, today: string, month: Competence): Promise<MonthSummary> {
  // Lançar recorrências é idempotente; feito uma vez por mês e dia, as aberturas seguintes pulam essa etapa
  await onceMaterialized(userId, today, month, () => ensureMonthMaterialized(db, userId, month, today));
  const next = addMonths(month, 1);
  await onceMaterialized(userId, today, next, () => ensureMonthMaterialized(db, userId, next, today));
  return readMonthSummary(db, userId, today, month);
}

/**
 * O mesmo resumo SEM lançar recorrências (só lê o banco; usado pelo
 * assistente, que nunca grava). Recorrências ainda não lançadas ficam fora dos
 * totais de despesas lançadas, mas entram no saldo previsto pela projeção.
 */
export async function readMonthSummary(db: Db, userId: number, today: string, month: Competence): Promise<MonthSummary> {
  const current = today.slice(0, 7);
  const next = addMonths(month, 1);

  // Alertas sempre olham 12 meses (como planning.getAlerts); mês futuro pode pedir mais
  const count = Math.min(MAX_PROJECTION_MONTHS, Math.max(ALERTS_HORIZON_MONTHS, summaryMonthsNeeded(month, current)));
  const [s, expenseRows, overrideRows] = await Promise.all([
    loadSnapshot(db, userId, today, count),
    db
      .select({ month: expenses.month, value: expenses.value, paid: expenses.paid, paymentType: expenses.paymentType, bankId: expenses.bankId, bank: expenses.bank })
      .from(expenses)
      .where(and(eq(expenses.userId, userId), inArray(expenses.month, [month, next]))),
    db
      .select({ incomeOverride: budgets.incomeOverride })
      .from(budgets)
      .where(and(eq(budgets.userId, userId), eq(budgets.month, month), isNotNull(budgets.incomeOverride))),
  ]);
  const projection = projectMonths(s, current, count);
  const currentBudget = currentBudgetStatus(s, projection[0]);
  const alerts = computeAlerts(s, projection, currentBudget);
  const budget = month === current && currentBudget ? currentBudget : await getBudgetStatus(db, userId, month, today);
  const isCardPurchase = cardPurchaseMatcher(s.banks.filter((b) => b.isCard));

  return monthSummary({
    s,
    projection,
    month,
    budget,
    alerts,
    expenses: expenseRows.map((e) => ({ month: e.month, valueCents: toCents(e.value), paid: e.paid ?? false, onCard: isCardPurchase(e) })),
    overrideCents: overrideRows[0]?.incomeOverride != null ? toCents(overrideRows[0].incomeOverride) : null,
  });
}

/** Dívidas (parcelamentos, recorrências com término e consignados) em `asOf`, com saldo restante e valor liberado. */
export async function getDebts(db: Db, userId: number, asOf: Competence): Promise<DebtsSummary> {
  const [installments, recurrences, deductions] = await Promise.all([
    loadOpenInstallmentRows(db, userId, asOf),
    loadRecurrences(db, userId),
    loadDeductions(db, userId),
  ]);
  const finiteIds = recurrences.filter((r) => r.active && r.endMonth != null && r.endMonth >= asOf).map((r) => r.id);
  const { occurrences, skips } = await loadRecurrenceActivity(db, userId, finiteIds, asOf);
  return debtsAt(asOf, { installments, recurrences, occurrences, skips, deductions });
}

export type SimulationResult = ScenarioComparison & {
  today: string;
  currentMonth: Competence;
  hasBalance: boolean;
  realBalanceCents: Cents;
  purchase: PurchasePlan;
  /** A projeção alcança a última parcela/fatura da compra? (limite de 36 meses) */
  coversAllInstallments: boolean;
  baseline: ProjectionMonth[];
  simulated: ProjectionMonth[];
};

/**
 * "Posso comprar?" (Fase 8): projeta com e sem a compra sobre o MESMO
 * snapshot e o mesmo projectMonths. Só lê; nada é gravado. O horizonte cresce
 * para alcançar a última parcela (até 36 meses).
 */
export async function simulatePurchase(
  db: Db,
  userId: number,
  today: string,
  input: PurchaseInput,
  requestedMonths: number,
): Promise<SimulationResult> {
  const current = today.slice(0, 7);
  // O plano só precisa das contas: valida antes de carregar o snapshot inteiro
  const bankRows = await db
    .select({ id: banks.id, name: banks.name, isCredit: banks.isCredit, creditLimit: banks.creditLimit, closingDay: banks.closingDay, dueDay: banks.dueDay })
    .from(banks)
    .where(eq(banks.userId, userId));
  const plan = planPurchase(input, bankRows.map(toPurchaseBank), today);
  const count = monthsToCover(current, requestedMonths, [plan], MAX_PROJECTION_MONTHS);

  const base = await loadSnapshot(db, userId, today, count);
  const sim = applyScenario(base, { purchases: [plan] });
  const baseline = projectMonths(base, current, count);
  const simulated = projectMonths(sim, current, count);
  const real = realBalanceCents(base.banks);

  return {
    today,
    currentMonth: current,
    hasBalance: real != null,
    realBalanceCents: real ?? 0,
    purchase: plan,
    coversAllInstallments: monthDiff(current, lastAffectedMonth(plan)) < count,
    baseline,
    simulated,
    ...compareScenario(base, sim, [plan], baseline, simulated),
  };
}

/** Conta como o plano da compra enxerga (cartão = crédito ou com limite, como no snapshot). */
export function toPurchaseBank(b: {
  id: number;
  name: string;
  isCredit: boolean;
  creditLimit: string | null;
  closingDay: number | null;
  dueDay: number | null;
}): PurchaseBank {
  return { id: b.id, name: b.name, isCard: b.isCredit || b.creditLimit != null, closingDay: b.closingDay, dueDay: b.dueDay };
}
