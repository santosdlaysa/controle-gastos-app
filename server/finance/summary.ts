import { addMonths, monthDiff, type Competence } from "../../shared/competence";
import { incomeFor } from "./income";
import { groupStatuses } from "./installments";
import { realBalanceCents } from "./projection";
import type { Alert, BudgetStatus, Cents, FinanceSnapshot, ProjectionMonth, StatusTotals } from "./types";

/**
 * Resumo de uma competência para a Home (docs/PLANO-EVOLUCAO.md, Fase 1).
 * Função pura sobre o snapshot e a projeção já calculada: a Home faz uma
 * chamada só e nunca soma valores no app.
 *
 * Três números nunca se misturam:
 * - saldo real: Σ saldo informado das contas (sem cartão, sem vale);
 * - saldo previsto: saldo real + entradas − saídas pendentes até o fim do mês;
 * - limite de cartão: só informativo, nunca somado a dinheiro.
 */

/** Competências de fatura mostradas em "Próximas faturas" (a partir do mês atual). */
export const UPCOMING_INVOICE_MONTHS = 3;
/** Parcelamentos mostrados em "Parcelas terminando". */
export const ENDING_INSTALLMENTS_LIMIT = 5;
/** Alertas mostrados na Home (o restante fica no Planejamento). */
export const HOME_ALERTS_LIMIT = 3;

/**
 * Despesa lançada (valor, se está marcada como paga e se é compra no cartão,
 * que conta só pela fatura: cardPurchaseMatcher).
 */
export type MonthExpenseRow = { month: Competence; valueCents: Cents; paid: boolean; onCard: boolean };

export type ExpenseTotals = {
  count: number;
  totalCents: Cents;
  paidCount: number;
  paidCents: Cents;
  /** A pagar uma a uma: não pagas fora do cartão. */
  pendingCount: number;
  pendingCents: Cents;
  /** Compras no cartão ainda não pagas: saem pela fatura, não entram em "a pagar". */
  onCardCount: number;
  onCardCents: Cents;
};

/**
 * Totais das despesas lançadas em `month`: pagas = marcadas como pagas;
 * compras no cartão não pagas ficam à parte (já estão na fatura, contá-las
 * também como "a pagar" seria contar duas vezes); pendentes = o resto.
 * total = pagas + pendentes + no cartão.
 */
export function expenseTotals(rows: MonthExpenseRow[], month: Competence): ExpenseTotals {
  const t: ExpenseTotals = { count: 0, totalCents: 0, paidCount: 0, paidCents: 0, pendingCount: 0, pendingCents: 0, onCardCount: 0, onCardCents: 0 };
  for (const r of rows) {
    if (r.month !== month) continue;
    t.count += 1;
    t.totalCents += r.valueCents;
    if (r.paid) {
      t.paidCount += 1;
      t.paidCents += r.valueCents;
    } else if (r.onCard) {
      t.onCardCount += 1;
      t.onCardCents += r.valueCents;
    } else {
      t.pendingCount += 1;
      t.pendingCents += r.valueCents;
    }
  }
  return t;
}

export type MonthSummaryInput = {
  s: FinanceSnapshot;
  /** projectMonths(s, mês atual, n): o primeiro é o mês atual. */
  projection: ProjectionMonth[];
  month: Competence;
  budget: BudgetStatus | null;
  alerts: Alert[];
  /** Despesas lançadas em `month` e no mês seguinte. */
  expenses: MonthExpenseRow[];
  /** budgets.incomeOverride de `month` (null = usa a renda cadastrada). */
  overrideCents: Cents | null;
};

export type UpcomingInvoice = {
  bankId: number;
  bankName: string;
  competence: Competence;
  dueDate: string | null;
  totalCents: Cents;
  paidCents: Cents;
  /** Total − pago. */
  remainingCents: Cents;
  /** Recorrências no crédito ainda não lançadas nesta fatura. */
  forecastCents: Cents;
  /** O que ainda vai sair: restante + previsão. */
  amountCents: Cents;
  status: "open" | "partial";
};

export type EndingInstallment = {
  groupId: string;
  name: string;
  bank: string | null;
  installmentCents: Cents;
  total: number;
  remainingCount: number;
  remainingCents: Cents;
  endMonth: Competence;
  freedFromMonth: Competence;
};

export type MonthSummary = {
  today: string;
  currentMonth: Competence;
  month: Competence;
  nextMonth: Competence;
  period: "past" | "current" | "future";

  // ── Saldo real (hoje) ──
  hasBalance: boolean;
  realBalanceCents: Cents;
  /** Atualização mais antiga entre as contas com saldo (ISO); null se nenhuma tem data. */
  balanceUpdatedAt: string | null;
  accountsWithBalance: number;
  accountsWithoutBalance: number;
  /** Vale e receitas restritas do mês: fora do saldo bancário. */
  restrictedBenefitCents: Cents;

  // ── Renda do mês ──
  income: {
    salaryMode: "net" | "gross";
    grossSalaryCents: Cents | null;
    deductionsCents: Cents;
    netSalaryCents: Cents;
    otherCents: Cents;
    /** Valor específico do mês (substitui salário líquido + outras). */
    overrideCents: Cents | null;
    /** Renda fixa líquida que conta no mês. */
    baseCents: Cents;
    revenuesReceivedCents: Cents;
    revenuesExpectedCents: Cents;
    /** Renda que entra nas contas no mês: fixa + receitas (sem benefício). */
    totalCents: Cents;
    salaryDate: string | null;
  };

  // ── Despesas lançadas ──
  expenses: ExpenseTotals;
  nextMonthExpenses: ExpenseTotals;

  // ── Saldo previsto (projeção; null em mês passado) ──
  forecast: {
    openingCents: Cents;
    inCents: Cents;
    outCents: Cents;
    closingCents: Cents;
    reservedForGoalsCents: Cents;
    freeCents: Cents;
    byStatus: StatusTotals;
    negative: boolean;
  } | null;
  /** Saldo previsto ao fim do mês seguinte; null se fora do horizonte ou mês passado. */
  nextMonthClosingCents: Cents | null;

  // ── Orçamento variável e limite seguro ──
  budget: Omit<BudgetStatus, "categories" | "cash"> | null;

  // ── Cartões (limite só informativo) ──
  /** `names`: bancos que são cartão (a Home tira as compras deles da lista "A pagar"). */
  cards: { count: number; names: string[]; creditLimitCents: Cents; availableLimitCents: Cents | null };
  upcomingInvoices: UpcomingInvoice[];
  endingInstallments: EndingInstallment[];

  alertsCount: number;
  alerts: Alert[];
};

function periodOf(month: Competence, current: Competence): MonthSummary["period"] {
  if (month < current) return "past";
  return month === current ? "current" : "future";
}

export function monthSummary({ s, projection, month, budget, alerts, expenses, overrideCents }: MonthSummaryInput): MonthSummary {
  const current = s.today.slice(0, 7);
  const nextMonth = addMonths(month, 1);
  const period = periodOf(month, current);

  // Saldo real: mesma regra da projeção (contas que não são cartão, com saldo informado)
  const accounts = s.banks.filter((b) => !b.isCredit);
  const withBalance = accounts.filter((b) => b.balanceCents != null);
  const real = realBalanceCents(s.banks);
  const updatedDates = withBalance.map((b) => b.balanceUpdatedAt).filter((d): d is string => d != null).sort();

  const inc = incomeFor(month, {
    income: s.income,
    deductions: s.deductions,
    revenues: s.revenues,
    receipts: s.revenueReceipts,
    overrideCents,
  });

  const pm = period === "past" ? undefined : projection.find((p) => p.month === month);
  const pmNext = period === "past" ? undefined : projection.find((p) => p.month === nextMonth);

  // Cartões: limite e disponível somados só entre os que têm limite informado
  const cards = s.banks.filter((b) => b.isCard);
  const withLimit = cards.filter((b) => b.creditLimitCents != null);
  const bankNames = new Map(s.banks.map((b) => [b.id, b.name]));
  const lastInvoiceMonth = addMonths(current, UPCOMING_INVOICE_MONTHS - 1);
  const upcomingInvoices: UpcomingInvoice[] = s.invoices
    .filter((i) => i.competence >= current && i.competence <= lastInvoiceMonth && i.remainingCents + i.forecastCents > 0)
    .map((i) => ({
      bankId: i.bankId,
      bankName: bankNames.get(i.bankId) ?? "Cartão",
      competence: i.competence,
      dueDate: i.dueDate,
      totalCents: i.totalCents,
      paidCents: i.paidCents,
      remainingCents: i.remainingCents,
      forecastCents: i.forecastCents,
      amountCents: i.remainingCents + i.forecastCents,
      status: i.paidCents > 0 ? ("partial" as const) : ("open" as const),
    }))
    .sort((a, b) => a.competence.localeCompare(b.competence) || a.bankName.localeCompare(b.bankName));

  const endingInstallments: EndingInstallment[] = groupStatuses(s.installments, current)
    .filter((g) => g.remainingCount > 0 && g.endMonth >= current)
    .slice(0, ENDING_INSTALLMENTS_LIMIT)
    .map((g) => ({
      groupId: g.groupId,
      name: g.name,
      bank: g.bank,
      installmentCents: g.installmentCents,
      total: g.total,
      remainingCount: g.remainingCount,
      remainingCents: g.remainingCents,
      endMonth: g.endMonth,
      freedFromMonth: g.freedFromMonth,
    }));

  let budgetOut: MonthSummary["budget"] = null;
  if (budget) {
    const { categories: _categories, cash: _cash, ...rest } = budget;
    budgetOut = rest;
  }

  return {
    today: s.today,
    currentMonth: current,
    month,
    nextMonth,
    period,

    hasBalance: real != null,
    realBalanceCents: real ?? 0,
    balanceUpdatedAt: updatedDates[0] ?? null,
    accountsWithBalance: withBalance.length,
    accountsWithoutBalance: accounts.length - withBalance.length,
    restrictedBenefitCents: inc.restrictedBenefitCents,

    income: {
      salaryMode: inc.salaryMode,
      grossSalaryCents: inc.grossSalaryCents,
      deductionsCents: inc.deductionsCents,
      netSalaryCents: inc.netSalaryCents,
      otherCents: inc.otherCents,
      overrideCents: inc.overrideCents,
      baseCents: inc.baseCents,
      revenuesReceivedCents: inc.revenuesReceivedCents,
      revenuesExpectedCents: inc.revenuesPendingCents,
      totalCents: inc.totalCents,
      salaryDate: inc.salaryDate,
    },

    expenses: expenseTotals(expenses, month),
    nextMonthExpenses: expenseTotals(expenses, nextMonth),

    forecast: pm
      ? {
          openingCents: pm.openingCents,
          inCents: pm.inCents,
          outCents: pm.outCents,
          closingCents: pm.closingCents,
          reservedForGoalsCents: pm.reservedForGoalsCents,
          freeCents: pm.freeCents,
          byStatus: pm.byStatus,
          negative: pm.negative,
        }
      : null,
    nextMonthClosingCents: pmNext?.closingCents ?? null,

    budget: budgetOut,

    cards: {
      count: cards.length,
      names: cards.map((b) => b.name),
      creditLimitCents: withLimit.reduce((sum, b) => sum + b.creditLimitCents!, 0),
      availableLimitCents: withLimit.length > 0 ? withLimit.reduce((sum, b) => sum + (b.availableLimitCents ?? 0), 0) : null,
    },
    upcomingInvoices,
    endingInstallments,

    alertsCount: alerts.length,
    alerts: alerts.slice(0, HOME_ALERTS_LIMIT),
  };
}

/** Mês mais à frente que o resumo aceita (o seguinte também precisa caber nos 36 meses da projeção). */
export const SUMMARY_MAX_MONTHS_AHEAD = 34;

/** Competência aceita pelo resumo: qualquer mês passado e até SUMMARY_MAX_MONTHS_AHEAD à frente. */
export function summaryMonthAllowed(month: Competence, current: Competence): boolean {
  return monthDiff(current, month) <= SUMMARY_MAX_MONTHS_AHEAD;
}

/** Quantos meses a projeção da Home precisa a partir do mês atual para cobrir `month` e o seguinte. */
export function summaryMonthsNeeded(month: Competence, current: Competence): number {
  return month < current ? 1 : monthDiff(current, month) + 2;
}
