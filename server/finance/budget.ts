import { daysInMonth, type Competence } from "../../shared/competence";
import type { MonthIncome } from "./income";
import { occurrencesFor } from "./materialize";
import { expenseStatus, type StatusExpense } from "./status";
import type {
  BudgetSource,
  BudgetStatus,
  CashPosition,
  Cents,
  ExpenseType,
  Recurrence,
  ResolvedBudget,
  SafeBasis,
} from "./types";

/**
 * Orçamento (docs/PLANO-EVOLUCAO.md, Fase 6): funções puras e determinísticas.
 * "Hoje" sempre chega como parâmetro; só o router chama todayISO().
 */

// ─── Resolução: ajuste do mês sobre o padrão ─────────────────────────────────

export type BudgetDefaultsInput = {
  totalBudgetCents: Cents | null;
  variableBudgetCents: Cents | null;
  safetyMarginCents: Cents;
};

/** Linha de `budgets` do mês (ajuste). totalBudget 0 = não definido (a linha também nasce do incomeOverride). */
export type BudgetMonthInput = { totalBudgetCents: Cents | null; variableBudgetCents: Cents | null };

export type CategoryAmount = { category: string; amountCents: Cents };

/**
 * Orçamento da competência `m`:
 * - total: o do mês se > 0; senão o padrão (> 0); senão null;
 * - variável: o do mês se não nulo (0 vale: "nada de variável este mês"); senão o padrão;
 * - por categoria: a linha do mês, se existir; senão a do padrão.
 */
export function resolveBudget(
  m: Competence,
  defaults: BudgetDefaultsInput | null,
  monthRow: BudgetMonthInput | null,
  catDefaults: CategoryAmount[],
  catMonth: CategoryAmount[],
): ResolvedBudget {
  let totalBudgetCents: Cents | null = null;
  let totalSource: BudgetSource | null = null;
  if (monthRow?.totalBudgetCents != null && monthRow.totalBudgetCents > 0) {
    totalBudgetCents = monthRow.totalBudgetCents;
    totalSource = "month";
  } else if (defaults?.totalBudgetCents != null && defaults.totalBudgetCents > 0) {
    totalBudgetCents = defaults.totalBudgetCents;
    totalSource = "default";
  }

  let variableBudgetCents: Cents | null = null;
  let variableSource: BudgetSource | null = null;
  if (monthRow?.variableBudgetCents != null) {
    variableBudgetCents = monthRow.variableBudgetCents;
    variableSource = "month";
  } else if (defaults?.variableBudgetCents != null) {
    variableBudgetCents = defaults.variableBudgetCents;
    variableSource = "default";
  }

  const byCategory = new Map<string, { category: string; budgetCents: Cents; source: BudgetSource }>();
  for (const c of catDefaults) byCategory.set(c.category, { category: c.category, budgetCents: c.amountCents, source: "default" });
  for (const c of catMonth) byCategory.set(c.category, { category: c.category, budgetCents: c.amountCents, source: "month" });

  return {
    month: m,
    totalBudgetCents,
    totalSource,
    variableBudgetCents,
    variableSource,
    safetyMarginCents: Math.max(0, defaults?.safetyMarginCents ?? 0),
    categories: [...byCategory.values()].sort((a, b) => a.category.localeCompare(b.category)),
  };
}

// ─── Caixa do mês (entradas e saídas pendentes) ──────────────────────────────

/**
 * Dias que ainda restam para gastar na competência `m`, contando hoje:
 * mês corrente D − d + 1; meses futuros D; meses passados 0.
 */
export function daysRemaining(m: Competence, today: string): number {
  const current = today.slice(0, 7);
  if (m < current) return 0;
  const total = daysInMonth(m);
  if (m > current) return total;
  return total - parseInt(today.slice(8, 10), 10) + 1;
}

/**
 * Entradas do mês corrente ainda não recebidas que entram nas contas:
 * - renda fixa (override do mês, ou líquido + outras): pendente só se o dia do
 *   salário ainda não chegou (sem dia informado, considera já recebida);
 * - receitas não recebidas e não restritas, confirmadas ou previstas. As
 *   marcadas como estimativa ficam de fora (o limite seguro é conservador).
 * Benefício restrito (vale) nunca entra: não está no saldo bancário.
 */
export function pendingInflows(income: MonthIncome, today: string): Cents {
  const current = today.slice(0, 7);
  let total = 0;
  if (income.month > current) total += income.baseCents;
  else if (income.month === current && income.salaryDate != null && income.salaryDate > today) total += income.baseCents;
  if (income.month >= current) {
    for (const r of income.revenues) {
      if (r.received || r.isRestricted || r.status === "estimado") continue;
      total += r.amountCents;
    }
  }
  return total;
}

export type CashExpense = StatusExpense & { valueCents: Cents; paidWithBenefit: boolean };

/** Fatura de um cartão que vence no mês: o que falta pagar e a previsão das recorrências ainda não lançadas. */
export type CashInvoice = { remainingCents: Cents; forecastCents: Cents };

/**
 * Obrigações do mês `m` ainda não pagas (sem a linha do orçamento variável):
 * - despesas com status confirmado (0.3), exceto as pagas com benefício;
 *   crédito de cartão não entra sozinho (R1);
 * - faturas que vencem no mês: total − pago, mais a previsão das recorrências;
 * - recorrências fora de cartão ainda não lançadas no mês (nem puladas).
 * Desconto em folha nunca é saída (R4).
 */
export function pendingOutflows(
  m: Competence,
  today: string,
  data: {
    expenses: CashExpense[];
    invoices: CashInvoice[];
    recurrences: Recurrence[];
    /** "recurrenceId|mês" já lançados em expenses. */
    materialized: ReadonlySet<string>;
    /** "recurrenceId|mês" pulados. */
    skipped: ReadonlySet<string>;
    /** Ids das contas que são cartão: recorrência no crédito delas vai pela fatura. */
    cardIds: ReadonlySet<number>;
  },
): Cents {
  let total = 0;
  for (const e of data.expenses) {
    if (e.paidWithBenefit) continue;
    if (expenseStatus(e, today) === "confirmado") total += e.valueCents;
  }
  for (const inv of data.invoices) total += Math.max(0, inv.remainingCents) + Math.max(0, inv.forecastCents);
  for (const r of data.recurrences) {
    if (r.paidWithBenefit) continue;
    if (r.paymentType === "credit" && r.bankId != null && data.cardIds.has(r.bankId)) continue;
    const key = `${r.id}|${m}`;
    if (data.materialized.has(key) || data.skipped.has(key) || !occurrencesFor(r, m)) continue;
    // Mesmo com o dia já passado: nunca foi lançada, então ainda é uma obrigação (conservador)
    total += r.amountCents;
  }
  return total;
}

// ─── Status do orçamento ─────────────────────────────────────────────────────

export type BudgetExpense = {
  category: string;
  valueCents: Cents;
  expenseType: ExpenseType | null;
  paidWithBenefit: boolean;
};

/**
 * Fórmulas (6.2), para a competência `m` e hoje `today`:
 *   S  = Σ despesas variáveis do mês (exceto pagas com benefício)
 *   restanteVariavel = max(0, V − S)
 *   caixaDisponivel  = saldoReal + entradasPendentes − saídasPendentes − guardadoEmMetas
 *                      − aportesDeMetaQueFaltamNoMês − margem
 *   limiteSeguro     = V definido ? max(0, min(restante, caixa)) : max(0, caixa)
 *   limiteDiario     = floor(limiteSeguro / r); limiteSemanal = diário × min(7, r)
 * Sem saldo informado (ou mês futuro, sem projeção) o caixa é desconhecido e o
 * limite usa só o orçamento variável. Mês passado: tudo zero.
 */
export function budgetStatus(
  resolved: ResolvedBudget,
  expenses: BudgetExpense[],
  cash: CashPosition | null,
  today: string,
): BudgetStatus {
  const m = resolved.month;
  const r = daysRemaining(m, today);

  let totalSpentCents = 0;
  let variableSpentCents = 0;
  const spentByCategory = new Map<string, Cents>();
  for (const e of expenses) {
    totalSpentCents += e.valueCents;
    spentByCategory.set(e.category, (spentByCategory.get(e.category) ?? 0) + e.valueCents);
    if (e.expenseType === "variable" && !e.paidWithBenefit) variableSpentCents += e.valueCents;
  }
  let variableTypeCents = 0;
  for (const e of expenses) if (e.expenseType === "variable") variableTypeCents += e.valueCents;

  const V = resolved.variableBudgetCents;
  const variableRemainingCents = V == null ? 0 : Math.max(0, V - variableSpentCents);

  const cashAvailableCents =
    cash && cash.realBalanceCents != null && r > 0
      ? cash.realBalanceCents + cash.pendingInCents - cash.pendingOutCents - cash.reservedGoalsCents - cash.plannedGoalsCents - resolved.safetyMarginCents
      : null;

  let safeBasis: SafeBasis;
  let safeToSpendCents: Cents;
  if (r === 0) {
    safeBasis = "closed";
    safeToSpendCents = 0;
  } else if (V != null && cashAvailableCents != null) {
    safeBasis = "cash_and_budget";
    safeToSpendCents = Math.max(0, Math.min(variableRemainingCents, cashAvailableCents));
  } else if (cashAvailableCents != null) {
    safeBasis = "cash";
    safeToSpendCents = Math.max(0, cashAvailableCents);
  } else if (V != null) {
    safeBasis = "budget";
    safeToSpendCents = variableRemainingCents;
  } else {
    safeBasis = "none";
    safeToSpendCents = 0;
  }

  const dailyLimitCents = r > 0 ? Math.floor(safeToSpendCents / r) : 0;
  const weeklyLimitCents = dailyLimitCents * Math.min(7, r);

  const budgets = new Map(resolved.categories.map((c) => [c.category, c]));
  const names = new Set([...budgets.keys(), ...spentByCategory.keys()]);
  const categories = [...names]
    .map((category) => {
      const b = budgets.get(category);
      const spentCents = spentByCategory.get(category) ?? 0;
      const budgetCents = b?.budgetCents ?? null;
      return {
        category,
        budgetCents,
        spentCents,
        remainingCents: budgetCents == null ? null : budgetCents - spentCents,
        source: b?.source ?? null,
        exceeded: budgetCents != null && budgetCents > 0 && spentCents > budgetCents,
      };
    })
    .sort((a, b) => b.spentCents - a.spentCents || a.category.localeCompare(b.category));

  return {
    month: m,
    totalBudgetCents: resolved.totalBudgetCents,
    totalSource: resolved.totalSource,
    totalSpentCents,
    totalRemainingCents: resolved.totalBudgetCents == null ? null : resolved.totalBudgetCents - totalSpentCents,
    fixedSpentCents: totalSpentCents - variableTypeCents,
    variableBudgetCents: V,
    variableSource: resolved.variableSource,
    variableSpentCents,
    variableRemainingCents,
    safetyMarginCents: resolved.safetyMarginCents,
    cashAvailableCents,
    cash,
    safeBasis,
    safeToSpendCents,
    dailyLimitCents,
    weeklyLimitCents,
    daysRemaining: r,
    exceeded: V != null && variableSpentCents > V,
    categories,
  };
}
