import type {
  FinanceSnapshot,
  IncomeProfile,
  Recurrence,
  ResolvedBudget,
  Revenue,
  SnapshotBank,
  SnapshotExpense,
} from "../../server/finance/types";
import { monthRange } from "../../shared/competence";

/** Fábricas de snapshot para os testes das funções puras de finance/. Hoje = 10/12/2026. */

export const TODAY = "2026-12-10";
export const M = "2026-12";

export const bank = (over: Partial<SnapshotBank>): SnapshotBank => ({
  id: 1,
  name: "Conta",
  isCard: false,
  isCredit: false,
  balanceCents: null,
  balanceUpdatedAt: null,
  creditLimitCents: null,
  availableLimitCents: null,
  closingDay: null,
  dueDay: null,
  ...over,
});

export const expense = (over: Partial<SnapshotExpense>): SnapshotExpense => ({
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

export const rec = (over: Partial<Recurrence>): Recurrence => ({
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

export const revenue = (over: Partial<Revenue>): Revenue => ({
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

export const profile = (over: Partial<IncomeProfile> = {}): IncomeProfile => ({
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

export const budgetFor = (month: string, variableBudgetCents: number | null = null, safetyMarginCents = 0): ResolvedBudget => ({
  month,
  totalBudgetCents: null,
  totalSource: null,
  variableBudgetCents,
  variableSource: variableBudgetCents == null ? null : "default",
  safetyMarginCents,
  categories: [],
});

export function snapshot(over: Partial<FinanceSnapshot> = {}, months = 12): FinanceSnapshot {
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
