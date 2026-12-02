import { addMonths, clampDay, monthDiff, type Competence } from "../../shared/competence";
import { budgetStatus } from "./budget";
import { plannedContributions, reservedNowCents, type PlannedContribution } from "./goals";
import { freedByDeductions, incomeFor } from "./income";
import { debtsAt, groupStatuses, type GroupStatus } from "./installments";
import { occurrencesFor } from "./materialize";
import { expenseStatus } from "./status";
import type {
  BudgetStatus,
  CashPosition,
  Cents,
  FinanceSnapshot,
  FreedEvent,
  ProjectionLine,
  ProjectionMonth,
  ProjectionStatus,
  RecurrenceOccurrence,
  SnapshotBank,
  SnapshotExpense,
  SnapshotInvoice,
  StatusTotals,
} from "./types";

/**
 * Projeção financeira (docs/PLANO-EVOLUCAO.md, 5.2). Função pura e
 * determinística sobre o FinanceSnapshot: mesmo snapshot, mesmo resultado.
 *
 * - Base: o saldo real de hoje (Σ saldos das contas que não são cartão). Itens
 *   efetivos já estão nele e nunca entram de novo.
 * - R1: compra no crédito de um cartão nunca entra sozinha; conta só pela
 *   fatura (total − pago) na competência de vencimento, mais a previsão das
 *   recorrências no crédito ainda não lançadas.
 * - R2: orçamento variável entra só pelo que ainda não foi usado.
 * - R3: recorrência lançada no mês conta pela despesa; a regra é ignorada.
 * - R4: desconto em folha só reduz o salário líquido (incomeFor).
 * - R5: benefício restrito e despesas pagas com ele ficam fora do fluxo.
 * - R6: aporte em meta não é saída: reduz o saldo livre, não o saldo final.
 * - R7: despesa sem conta (dinheiro, empréstimo) é saída normal.
 */

export const MAX_PROJECTION_MONTHS = 36;

/** Σ saldo das contas que não são cartão e têm saldo informado; null se nenhuma tem. */
export function realBalanceCents(banks: SnapshotBank[]): Cents | null {
  const withBalance = banks.filter((b) => !b.isCredit && b.balanceCents != null);
  return withBalance.length > 0 ? withBalance.reduce((s, b) => s + b.balanceCents!, 0) : null;
}

/** Dados derivados do snapshot, calculados uma vez por projeção. */
type Context = {
  current: Competence;
  cardIds: ReadonlySet<number>;
  bankNames: ReadonlyMap<number, string>;
  materialized: ReadonlySet<string>;
  occurrences: RecurrenceOccurrence[];
  expensesByMonth: ReadonlyMap<Competence, SnapshotExpense[]>;
  invoicesByMonth: ReadonlyMap<Competence, SnapshotInvoice[]>;
  groups: GroupStatus[];
  planned: ReadonlyMap<Competence, PlannedContribution[]>;
};

function groupBy<T>(items: T[], key: (t: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const it of items) {
    const k = key(it);
    const list = out.get(k);
    if (list) list.push(it);
    else out.set(k, [it]);
  }
  return out;
}

function buildContext(s: FinanceSnapshot, count: number): Context {
  const current = s.today.slice(0, 7);
  const recurring = s.expenses.filter((e) => e.recurrenceId != null);
  return {
    current,
    cardIds: new Set(s.banks.filter((b) => b.isCard).map((b) => b.id)),
    bankNames: new Map(s.banks.map((b) => [b.id, b.name])),
    materialized: new Set(recurring.map((e) => `${e.recurrenceId}|${e.month}`)),
    occurrences: recurring.map((e) => ({ recurrenceId: e.recurrenceId!, month: e.month, valueCents: e.valueCents, paid: e.paid })),
    expensesByMonth: groupBy(s.expenses, (e) => e.month),
    invoicesByMonth: groupBy(s.invoices, (i) => i.competence),
    groups: groupStatuses(s.installments, current),
    planned: groupBy(plannedContributions(s.goals, s.contributions, s.goalTargets, current, count), (p) => p.competence),
  };
}

const emptyTotals = (): StatusTotals => ({
  confirmado: { inCents: 0, outCents: 0 },
  previsto: { inCents: 0, outCents: 0 },
  estimado: { inCents: 0, outCents: 0 },
});

function expenseDescription(e: SnapshotExpense): string {
  return e.installmentNumber != null && e.installmentTotal != null ? `${e.name} (${e.installmentNumber}/${e.installmentTotal})` : e.name;
}

type MonthFlows = {
  lines: ProjectionLine[];
  restrictedBenefitCents: Cents;
  effective: { inCents: Cents; outCents: Cents };
};

/** Linhas não efetivas da competência `m` (entradas, saídas e aportes previstos em metas). */
function monthFlows(s: FinanceSnapshot, ctx: Context, m: Competence): MonthFlows {
  const isCurrent = m === ctx.current;
  const lines: ProjectionLine[] = [];
  const effective = { inCents: 0, outCents: 0 };
  const push = (line: Omit<ProjectionLine, "amountCents"> & { amountCents: Cents }) => {
    if (line.amountCents > 0) lines.push(line);
  };

  // ── Entradas ──
  const inc = incomeFor(m, {
    income: s.income,
    deductions: s.deductions,
    revenues: s.revenues,
    receipts: s.revenueReceipts,
    overrideCents: s.incomeOverrides[m] ?? null,
  });
  // Mês atual: renda fixa já recebida se o dia do salário passou (ou não foi informado)
  const basePending = !isCurrent || (inc.salaryDate != null && inc.salaryDate > s.today);
  if (!basePending) {
    effective.inCents += inc.baseCents;
  } else if (inc.overrideCents != null) {
    push({ source: "salary", refId: null, description: "Renda do mês (valor específico)", direction: "in", amountCents: inc.overrideCents, status: "previsto", date: inc.salaryDate });
  } else {
    push({ source: "salary", refId: null, description: "Salário líquido", direction: "in", amountCents: inc.netSalaryCents, status: "previsto", date: inc.salaryDate });
    push({ source: "other_income", refId: null, description: "Outras rendas", direction: "in", amountCents: inc.otherCents, status: "previsto", date: inc.salaryDate });
  }
  for (const r of inc.revenues) {
    if (r.isRestricted) continue; // R5: vai para restrictedBenefitCents (via incomeFor)
    if (r.received) {
      if (isCurrent) effective.inCents += r.amountCents;
      continue;
    }
    push({ source: "revenue", refId: r.revenueId, description: r.description, direction: "in", amountCents: r.amountCents, status: r.status as ProjectionStatus, date: r.expectedDate });
  }

  // ── Saídas: despesas lançadas (fora do cartão) ──
  let variableSpent = 0;
  for (const e of ctx.expensesByMonth.get(m) ?? []) {
    if (e.expenseType === "variable" && !e.paidWithBenefit) variableSpent += e.valueCents;
    if (e.onCard || e.paidWithBenefit) continue; // R1, R5
    // Compra simulada ainda não aconteceu: só está no saldo se o simulador já a
    // descontou da conta (débito, como faz a confirmação)
    const status = e.simulated && !e.balanceApplied ? "confirmado" : expenseStatus({ date: e.date, paid: e.paid, balanceApplied: e.balanceApplied, onCard: false }, s.today);
    if (status === "confirmado") {
      push({ source: "expense", refId: e.id, description: expenseDescription(e), direction: "out", amountCents: e.valueCents, status, date: e.date.slice(0, 10), ...(e.simulated && { simulated: true }) });
    } else if (isCurrent) {
      effective.outCents += e.valueCents;
    }
  }

  // ── Saídas: faturas que vencem no mês (R1) ──
  for (const inv of ctx.invoicesByMonth.get(m) ?? []) {
    const name = ctx.bankNames.get(inv.bankId) ?? "cartão";
    if (isCurrent) effective.outCents += inv.paidCents;
    push({ source: "invoice", refId: inv.bankId, description: `Fatura ${name}`, direction: "out", amountCents: inv.remainingCents, status: "confirmado", date: inv.dueDate });
    push({ source: "invoice", refId: inv.bankId, description: `Fatura ${name}: recorrências a lançar`, direction: "out", amountCents: inv.forecastCents, status: "previsto", date: inv.dueDate });
    push({ source: "invoice", refId: inv.bankId, description: `Fatura ${name}: compra simulada`, direction: "out", amountCents: inv.simulatedCents ?? 0, status: "confirmado", date: inv.dueDate, simulated: true });
  }

  // ── Saídas: recorrências ainda não lançadas (R3) ──
  for (const r of s.recurrences) {
    const key = `${r.id}|${m}`;
    if (ctx.materialized.has(key) || s.recurrenceSkips.has(key) || !occurrencesFor(r, m) || r.paidWithBenefit) continue;
    if (r.expenseType === "variable") variableSpent += r.amountCents;
    // No crédito de um cartão: já está na previsão da fatura
    if (r.paymentType === "credit" && r.bankId != null && ctx.cardIds.has(r.bankId)) continue;
    // Mesmo com o dia já passado: nunca foi lançada, então ainda é uma obrigação (conservador)
    push({ source: "recurrence", refId: r.id, description: r.name, direction: "out", amountCents: r.amountCents, status: r.amountIsEstimate ? "estimado" : "previsto", date: clampDay(m, r.dayOfMonth ?? 1) });
  }

  // ── Saídas: orçamento variável ainda não usado (R2) ──
  const V = s.budgets.find((b) => b.month === m)?.variableBudgetCents ?? null;
  if (V != null) {
    push({ source: "variable_budget", refId: null, description: "Gastos variáveis ainda não feitos (orçamento)", direction: "out", amountCents: Math.max(0, V - variableSpent), status: "estimado", date: null });
  }

  // ── Aportes previstos em metas (R6: não entram nas saídas) ──
  for (const p of ctx.planned.get(m) ?? []) {
    push({ source: "goal", refId: p.goalId, description: `Aporte na meta ${p.name}`, direction: "out", amountCents: p.amountCents, status: "previsto", date: null });
  }

  lines.sort((a, b) => {
    if (a.direction !== b.direction) return a.direction === "in" ? -1 : 1;
    if (a.date !== b.date) return a.date == null ? 1 : b.date == null ? -1 : a.date.localeCompare(b.date);
    return 0;
  });
  return { lines, restrictedBenefitCents: inc.restrictedBenefitCents, effective };
}

/** O que deixa de sair (ou volta ao salário) a partir de `m`: dívidas que terminaram em m − 1. */
function freedIn(s: FinanceSnapshot, ctx: Context, m: Competence): FreedEvent[] {
  const prev = addMonths(m, -1);
  const out: FreedEvent[] = [];
  for (const g of ctx.groups) {
    if (g.endMonth === prev) out.push({ kind: "installment", refId: g.groupId, description: g.name, amountCents: g.installmentCents });
  }
  for (const r of s.recurrences) {
    if (r.active && r.endMonth === prev && r.startMonth <= prev) out.push({ kind: "recurrence", refId: r.id, description: r.name, amountCents: r.amountCents });
  }
  for (const d of freedByDeductions(m, s.deductions)) {
    const desc = s.deductions.find((x) => x.id === d.deductionId)?.description ?? "Desconto em folha";
    out.push({ kind: "deduction", refId: d.deductionId, description: desc, amountCents: d.amountCents });
  }
  return out;
}

/**
 * Projeta `count` competências a partir de `from` (1..36). A base é sempre o
 * mês atual: se `from` for posterior, os meses anteriores são calculados e
 * descartados; se for anterior, vira o mês atual.
 */
export function projectMonths(s: FinanceSnapshot, from: Competence, count: number): ProjectionMonth[] {
  const current = s.today.slice(0, 7);
  const start = from < current ? current : from;
  const total = monthDiff(current, start) + count;
  if (current !== s.fromMonth || total > s.months) {
    throw new Error(`projectMonths: snapshot cobre ${s.months} meses a partir de ${s.fromMonth}; pedido ${total} a partir de ${current}`);
  }
  const ctx = buildContext(s, total);
  const debtData = {
    installments: s.installments,
    recurrences: s.recurrences,
    occurrences: ctx.occurrences,
    skips: s.recurrenceSkips,
    deductions: s.deductions,
  };

  const months: ProjectionMonth[] = [];
  let opening = realBalanceCents(s.banks) ?? 0;
  let reserved = reservedNowCents(s.goals, s.contributions);
  for (let i = 0; i < total; i++) {
    const m = addMonths(current, i);
    const flows = monthFlows(s, ctx, m);
    const byStatus = emptyTotals();
    let inCents = 0;
    let outCents = 0;
    let goalContributionsCents = 0;
    for (const l of flows.lines) {
      if (l.source === "goal") {
        goalContributionsCents += l.amountCents;
        continue;
      }
      if (l.direction === "in") {
        inCents += l.amountCents;
        byStatus[l.status].inCents += l.amountCents;
      } else {
        outCents += l.amountCents;
        byStatus[l.status].outCents += l.amountCents;
      }
    }
    const netCents = inCents - outCents;
    const resultCents = netCents + flows.effective.inCents - flows.effective.outCents;
    const closingCents = opening + netCents;
    reserved += goalContributionsCents;
    const freed = freedIn(s, ctx, m);
    months.push({
      month: m,
      openingCents: opening,
      inCents,
      outCents,
      netCents,
      resultCents,
      closingCents,
      goalContributionsCents,
      reservedForGoalsCents: reserved,
      freeCents: closingCents - reserved,
      restrictedBenefitCents: flows.restrictedBenefitCents,
      freedCents: freed.reduce((sum, f) => sum + f.amountCents, 0),
      freed,
      debtRemainingCents: debtsAt(addMonths(m, 1), debtData).totalRemainingCents,
      byStatus,
      effective: flows.effective,
      deficit: resultCents < 0,
      negative: closingCents < 0,
      lines: flows.lines,
    });
    opening = closingCents;
  }
  return months.filter((pm) => pm.month >= start);
}

/**
 * Caixa do mês atual para o limite seguro do orçamento (Fase 6), lido da
 * própria projeção para os dois cálculos nunca divergirem. Mais conservador
 * que a projeção: ignora entradas estimadas e não conta o orçamento variável
 * (é justamente o que o limite seguro calcula).
 */
export function cashPosition(s: FinanceSnapshot, currentMonth: ProjectionMonth): CashPosition {
  let pendingInCents = 0;
  let pendingOutCents = 0;
  for (const l of currentMonth.lines) {
    if (l.source === "goal") continue;
    if (l.direction === "in" && l.status !== "estimado") pendingInCents += l.amountCents;
    if (l.direction === "out" && l.source !== "variable_budget") pendingOutCents += l.amountCents;
  }
  return {
    realBalanceCents: realBalanceCents(s.banks),
    pendingInCents,
    pendingOutCents,
    plannedGoalsCents: currentMonth.goalContributionsCents,
    reservedGoalsCents: reservedNowCents(s.goals, s.contributions),
  };
}

/** Status do orçamento do mês atual a partir do snapshot (mesmo caixa da projeção). */
export function currentBudgetStatus(s: FinanceSnapshot, currentMonth: ProjectionMonth): BudgetStatus | null {
  const resolved = s.budgets.find((b) => b.month === currentMonth.month);
  if (!resolved) return null;
  const expenses = s.expenses
    .filter((e) => e.month === currentMonth.month)
    .map((e) => ({ category: e.category, valueCents: e.valueCents, expenseType: e.expenseType, paidWithBenefit: e.paidWithBenefit }));
  return budgetStatus(resolved, expenses, cashPosition(s, currentMonth), s.today);
}
