import { and, eq, inArray } from "drizzle-orm";
import { budgetDefaults, budgets, categoryBudgetDefaults, categoryBudgets, expenses } from "../drizzle/schema";
import type { Competence } from "../shared/competence";
import { centsToDecimal, toCents } from "../shared/money";
import type { Db, DbTx } from "./db";
import { resolveBudget, type BudgetDefaultsInput, type BudgetExpense, type CategoryAmount } from "./finance/budget";
import type { Cents, ResolvedBudget } from "./finance/types";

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

/** Orçamento resolvido (ajuste do mês sobre o padrão) de cada competência de `months`. */
export async function loadResolvedBudgets(db: Executor, userId: number, months: Competence[]): Promise<ResolvedBudget[]> {
  if (months.length === 0) return [];
  const [defaults, monthRows, catMonth] = await Promise.all([
    loadBudgetDefaults(db, userId),
    db
      .select({ month: budgets.month, totalBudget: budgets.totalBudget, variableBudget: budgets.variableBudget })
      .from(budgets)
      .where(and(eq(budgets.userId, userId), inArray(budgets.month, months))),
    db
      .select({ month: categoryBudgets.month, category: categoryBudgets.category, amount: categoryBudgets.amount })
      .from(categoryBudgets)
      .where(and(eq(categoryBudgets.userId, userId), inArray(categoryBudgets.month, months))),
  ]);
  return months.map((month) => {
    const row = monthRows.find((r) => r.month === month);
    return resolveBudget(
      month,
      defaults,
      row
        ? {
            totalBudgetCents: row.totalBudget == null ? null : toCents(row.totalBudget),
            variableBudgetCents: row.variableBudget == null ? null : toCents(row.variableBudget),
          }
        : null,
      defaults.categories,
      catMonth.filter((c) => c.month === month).map((c) => ({ category: c.category, amountCents: toCents(c.amount) })),
    );
  });
}

/** Orçamento da competência: ajuste do mês sobre o padrão. */
export async function loadResolvedBudget(db: Executor, userId: number, month: Competence): Promise<ResolvedBudget> {
  const [resolved] = await loadResolvedBudgets(db, userId, [month]);
  return resolved;
}

/** Despesas da competência como o status do orçamento as soma (todas as do mês). */
export async function loadBudgetExpenses(db: Executor, userId: number, month: Competence): Promise<BudgetExpense[]> {
  const rows = await db
    .select({
      category: expenses.category,
      value: expenses.value,
      expenseType: expenses.expenseType,
      paidWithBenefit: expenses.paidWithBenefit,
    })
    .from(expenses)
    .where(and(eq(expenses.userId, userId), eq(expenses.month, month)));
  return rows.map((e) => ({
    category: e.category,
    valueCents: toCents(e.value),
    expenseType: e.expenseType,
    paidWithBenefit: e.paidWithBenefit,
  }));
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
