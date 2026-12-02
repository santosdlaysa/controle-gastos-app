import { and, eq, inArray } from "drizzle-orm";
import {
  banks,
  budgetDefaults,
  budgets,
  categoryBudgetDefaults,
  categoryBudgets,
  expenseRecurrenceSkips,
  expenses,
} from "../drizzle/schema";
import type { Competence } from "../shared/competence";
import { centsToDecimal, toCents } from "../shared/money";
import { listInvoices } from "./card-db";
import { goalsCashForMonth } from "./goal-db";
import type { Db, DbTx } from "./db";
import {
  budgetStatus,
  pendingInflows,
  pendingOutflows,
  resolveBudget,
  type BudgetDefaultsInput,
  type CategoryAmount,
} from "./finance/budget";
import { incomeFor } from "./finance/income";
import {
  loadDeductions,
  loadIncomeOverride,
  loadIncomeProfile,
  loadRecurrences,
  loadRevenueReceipts,
  loadRevenues,
} from "./finance/loader";
import type { BudgetStatus, CashPosition, Cents, ResolvedBudget } from "./finance/types";

/**
 * Orçamento (docs/PLANO-EVOLUCAO.md, Fase 6): leitura do banco e escritas.
 * Padrão (budget_defaults/category_budget_defaults) vale para todo mês;
 * budgets/category_budgets guardam só os ajustes de um mês. As fórmulas
 * ficam em server/finance/budget.ts. Tudo filtrado por userId.
 */

type Executor = Db | DbTx;

export type BudgetDefaultsView = BudgetDefaultsInput & { categories: CategoryAmount[] };

export async function loadBudgetDefaults(db: Executor, userId: number): Promise<BudgetDefaultsView> {
  const [[row], cats] = await Promise.all([
    db.select().from(budgetDefaults).where(eq(budgetDefaults.userId, userId)).limit(1),
    db
      .select({ category: categoryBudgetDefaults.category, amount: categoryBudgetDefaults.amount })
      .from(categoryBudgetDefaults)
      .where(eq(categoryBudgetDefaults.userId, userId)),
  ]);
  return {
    totalBudgetCents: row?.totalBudget == null ? null : toCents(row.totalBudget),
    variableBudgetCents: row?.variableBudget == null ? null : toCents(row.variableBudget),
    safetyMarginCents: row ? toCents(row.safetyMargin) : 0,
    categories: cats.map((c) => ({ category: c.category, amountCents: toCents(c.amount) })),
  };
}

/** Orçamento da competência: ajuste do mês sobre o padrão. */
export async function loadResolvedBudget(db: Executor, userId: number, month: Competence): Promise<ResolvedBudget> {
  const [defaults, [monthRow], catMonth] = await Promise.all([
    loadBudgetDefaults(db, userId),
    db
      .select({ totalBudget: budgets.totalBudget, variableBudget: budgets.variableBudget })
      .from(budgets)
      .where(and(eq(budgets.userId, userId), eq(budgets.month, month)))
      .limit(1),
    db
      .select({ category: categoryBudgets.category, amount: categoryBudgets.amount })
      .from(categoryBudgets)
      .where(and(eq(categoryBudgets.userId, userId), eq(categoryBudgets.month, month))),
  ]);
  return resolveBudget(
    month,
    defaults,
    monthRow
      ? {
          totalBudgetCents: monthRow.totalBudget == null ? null : toCents(monthRow.totalBudget),
          variableBudgetCents: monthRow.variableBudget == null ? null : toCents(monthRow.variableBudget),
        }
      : null,
    defaults.categories,
    catMonth.map((c) => ({ category: c.category, amountCents: toCents(c.amount) })),
  );
}

type MonthExpense = {
  category: string;
  value: string;
  date: string;
  paid: boolean | null;
  balanceApplied: boolean;
  paidWithBenefit: boolean;
  paymentType: "debit" | "credit" | null;
  expenseType: "fixed" | "variable" | null;
  bankId: number | null;
  bank: string | null;
  recurrenceId: number | null;
};

async function loadMonthExpenses(db: Executor, userId: number, month: Competence): Promise<MonthExpense[]> {
  return db
    .select({
      category: expenses.category,
      value: expenses.value,
      date: expenses.date,
      paid: expenses.paid,
      balanceApplied: expenses.balanceApplied,
      paidWithBenefit: expenses.paidWithBenefit,
      paymentType: expenses.paymentType,
      expenseType: expenses.expenseType,
      bankId: expenses.bankId,
      bank: expenses.bank,
      recurrenceId: expenses.recurrenceId,
    })
    .from(expenses)
    .where(and(eq(expenses.userId, userId), eq(expenses.month, month)));
}

/**
 * Dinheiro do mês corrente: saldo real das contas, entradas pendentes e
 * obrigações pendentes (despesas, faturas que vencem no mês e recorrências
 * ainda não lançadas), além do dinheiro guardado e a guardar em metas.
 */
async function loadCashPosition(
  db: Executor,
  userId: number,
  month: Competence,
  today: string,
  monthExpenses: MonthExpense[],
): Promise<CashPosition> {
  const [accounts, income, deductions, revenueRows, receipts, overrideCents, recurrences, goals] = await Promise.all([
    db
      .select({
        id: banks.id,
        name: banks.name,
        isCredit: banks.isCredit,
        creditLimit: banks.creditLimit,
        debitBalance: banks.debitBalance,
      })
      .from(banks)
      .where(eq(banks.userId, userId)),
    loadIncomeProfile(db, userId),
    loadDeductions(db, userId),
    loadRevenues(db, userId),
    loadRevenueReceipts(db, userId),
    loadIncomeOverride(db, userId, month),
    loadRecurrences(db, userId),
    goalsCashForMonth(db, userId, month),
  ]);

  // Mesma regra de saldo real do plano (5.2) e de cartão de card-db.getCardSummaries
  const withBalance = accounts.filter((a) => !a.isCredit && a.debitBalance != null);
  const realBalanceCents = withBalance.length > 0 ? withBalance.reduce((s, a) => s + toCents(a.debitBalance), 0) : null;
  const cards = accounts.filter((a) => a.isCredit || a.creditLimit != null);
  const cardIds = new Set(cards.map((c) => c.id));
  const cardNames = new Set(cards.map((c) => c.name));

  const invoices = await Promise.all(
    cards.map(async (card) => {
      const [inv] = await listInvoices(db as Db, userId, card.id, month, 1, today);
      return { remainingCents: inv.remainingCents, forecastCents: inv.forecastCents };
    }),
  );

  const ruleIds = recurrences.filter((r) => r.active).map((r) => r.id);
  const skips = ruleIds.length
    ? await db
        .select({ recurrenceId: expenseRecurrenceSkips.recurrenceId })
        .from(expenseRecurrenceSkips)
        .where(and(inArray(expenseRecurrenceSkips.recurrenceId, ruleIds), eq(expenseRecurrenceSkips.month, month)))
    : [];

  const pendingOutCents = pendingOutflows(month, today, {
    expenses: monthExpenses.map((e) => ({
      date: e.date,
      paid: e.paid ?? false,
      balanceApplied: e.balanceApplied,
      paidWithBenefit: e.paidWithBenefit,
      valueCents: toCents(e.value),
      // Crédito de um cartão conta pela fatura (mesma regra de cardExpensesWhere)
      onCard:
        e.paymentType === "credit" &&
        (e.bankId != null ? cardIds.has(e.bankId) : e.bank != null && cardNames.has(e.bank)),
    })),
    invoices,
    recurrences,
    materialized: new Set(monthExpenses.filter((e) => e.recurrenceId != null).map((e) => `${e.recurrenceId}|${month}`)),
    skipped: new Set(skips.map((s) => `${s.recurrenceId}|${month}`)),
    cardIds,
  });

  const monthIncome = incomeFor(month, { income, deductions, revenues: revenueRows, receipts, overrideCents });
  return {
    realBalanceCents,
    pendingInCents: pendingInflows(monthIncome, today),
    pendingOutCents,
    plannedGoalsCents: goals.plannedCents,
    reservedGoalsCents: goals.reservedCents,
  };
}

/** Status do orçamento da competência (limite seguro só no mês corrente, onde há saldo real). */
export async function getBudgetStatus(db: Db, userId: number, month: Competence, today: string): Promise<BudgetStatus> {
  const [resolved, monthExpenses] = await Promise.all([
    loadResolvedBudget(db, userId, month),
    loadMonthExpenses(db, userId, month),
  ]);
  const cash = month === today.slice(0, 7) ? await loadCashPosition(db, userId, month, today, monthExpenses) : null;
  return budgetStatus(
    resolved,
    monthExpenses.map((e) => ({
      category: e.category,
      valueCents: toCents(e.value),
      expenseType: e.expenseType,
      paidWithBenefit: e.paidWithBenefit,
    })),
    cash,
    today,
  );
}

// ─── Escritas ─────────────────────────────────────────────────────────────────

/** Categoria com valor null = remover o limite (do padrão ou o ajuste do mês). */
export type CategoryInput = { category: string; amountCents: Cents | null };

export type UpdateDefaultsInput = {
  totalBudgetCents?: Cents | null;
  variableBudgetCents?: Cents | null;
  safetyMarginCents?: Cents;
  categories?: CategoryInput[];
};

/** Atualiza só os campos enviados do padrão. Categoria com valor null ou 0 sai do padrão. */
export async function updateBudgetDefaults(db: Db, userId: number, input: UpdateDefaultsInput): Promise<void> {
  const dec = (c: Cents | null | undefined) => (c == null ? null : centsToDecimal(c));
  const set: Partial<typeof budgetDefaults.$inferInsert> = {};
  if (input.totalBudgetCents !== undefined) set.totalBudget = dec(input.totalBudgetCents);
  if (input.variableBudgetCents !== undefined) set.variableBudget = dec(input.variableBudgetCents);
  if (input.safetyMarginCents !== undefined) set.safetyMargin = centsToDecimal(input.safetyMarginCents);

  await db.transaction(async (tx) => {
    await tx
      .insert(budgetDefaults)
      .values({ userId, ...set })
      .onConflictDoUpdate({ target: budgetDefaults.userId, set: { ...set, updatedAt: new Date() } });

    for (const c of input.categories ?? []) {
      const where = and(eq(categoryBudgetDefaults.userId, userId), eq(categoryBudgetDefaults.category, c.category));
      if (c.amountCents == null || c.amountCents <= 0) {
        await tx.delete(categoryBudgetDefaults).where(where);
        continue;
      }
      const amount = centsToDecimal(c.amountCents);
      await tx
        .insert(categoryBudgetDefaults)
        .values({ userId, category: c.category, amount })
        .onConflictDoUpdate({
          target: [categoryBudgetDefaults.userId, categoryBudgetDefaults.category],
          set: { amount, updatedAt: new Date() },
        });
    }
  });
}

export type UpdateMonthInput = {
  month: Competence;
  totalBudgetCents?: Cents | null;
  variableBudgetCents?: Cents | null;
  categories?: CategoryInput[];
};

/**
 * Ajustes de um mês. null remove o ajuste (o mês volta a usar o padrão):
 * total null grava 0 ("não definido"; a linha pode ter incomeOverride),
 * variável null grava NULL, categoria null apaga a linha do mês. Nunca mexe
 * no padrão.
 */
export async function updateBudgetMonth(db: Db, userId: number, input: UpdateMonthInput): Promise<void> {
  const set: Partial<typeof budgets.$inferInsert> = {};
  if (input.totalBudgetCents !== undefined) set.totalBudget = centsToDecimal(input.totalBudgetCents ?? 0);
  if (input.variableBudgetCents !== undefined) {
    set.variableBudget = input.variableBudgetCents == null ? null : centsToDecimal(input.variableBudgetCents);
  }

  await db.transaction(async (tx) => {
    if (Object.keys(set).length > 0) {
      await tx
        .insert(budgets)
        .values({ userId, month: input.month, ...set })
        .onConflictDoUpdate({ target: [budgets.userId, budgets.month], set: { ...set, updatedAt: new Date() } });
    }
    for (const c of input.categories ?? []) {
      const where = and(
        eq(categoryBudgets.userId, userId),
        eq(categoryBudgets.month, input.month),
        eq(categoryBudgets.category, c.category),
      );
      if (c.amountCents == null) {
        await tx.delete(categoryBudgets).where(where);
        continue;
      }
      const amount = centsToDecimal(c.amountCents);
      await tx
        .insert(categoryBudgets)
        .values({ userId, month: input.month, category: c.category, amount })
        .onConflictDoUpdate({
          target: [categoryBudgets.userId, categoryBudgets.month, categoryBudgets.category],
          set: { amount, updatedAt: new Date() },
        });
    }
  });
}
