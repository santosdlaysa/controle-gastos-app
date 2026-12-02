import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { toDecimal } from "../shared/money";
import { todayISO, zCompetence } from "../shared/competence";
import { getDb, type Db } from "./db";
import {
  loadBudgetDefaults,
  loadResolvedBudget,
  updateBudgetDefaults,
  updateBudgetMonth,
} from "./budget-db";
import { getBudgetStatus } from "./planning-db";
import {
  getBudget,
  upsertBudget,
  upsertIncomeOverride,
  getCategoryBudgets,
  upsertCategoryBudgets,
} from "./expense-db";
const categoryEnum = z.string().min(1).max(100);

/** Centavos de orçamento: inteiro, ≥ 0 e dentro de numeric(10,2) (colunas antigas de budgets). */
const zBudgetCents = z.number().int().min(0).max(9_999_999_999);
/** null = remover (o mês volta a usar o padrão; no padrão, sem limite). */
const zCategoryCents = z
  .array(z.object({ category: categoryEnum, amountCents: zBudgetCents.nullable() }))
  .max(200)
  .refine((items) => new Set(items.map((i) => i.category)).size === items.length, "Categoria repetida");

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });
  return db;
}

export const budgetRouter = router({
  get: protectedProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ ctx, input }) => {
      const db = await requireDb();
      const [budget, catBudgets, resolved] = await Promise.all([
        getBudget(ctx.user.id, input.month),
        getCategoryBudgets(ctx.user.id, input.month),
        loadResolvedBudget(db, ctx.user.id, input.month),
      ]);
      // budget/categoryBudgets: só o ajuste do mês (apps antigos); resolved: ajuste sobre o padrão
      return { budget, categoryBudgets: catBudgets, resolved };
    }),

  /** Limite planejado, utilizado, restante, limite seguro, diário e semanal (calculados no servidor). */
  getStatus: protectedProcedure
    .input(z.object({ month: zCompetence }))
    .query(async ({ ctx, input }) => getBudgetStatus(await requireDb(), ctx.user.id, input.month, todayISO())),

  /** Orçamento padrão (vale para todo mês). */
  getDefaults: protectedProcedure.query(async ({ ctx }) => loadBudgetDefaults(await requireDb(), ctx.user.id)),

  updateDefaults: protectedProcedure
    .input(
      z.object({
        totalBudgetCents: zBudgetCents.nullable().optional(),
        variableBudgetCents: zBudgetCents.nullable().optional(),
        safetyMarginCents: zBudgetCents.optional(),
        categories: zCategoryCents.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await updateBudgetDefaults(await requireDb(), ctx.user.id, input);
      return { success: true };
    }),

  /** Ajuste só de um mês; nunca altera o padrão. */
  updateMonth: protectedProcedure
    .input(
      z.object({
        month: zCompetence,
        totalBudgetCents: zBudgetCents.nullable().optional(),
        variableBudgetCents: zBudgetCents.nullable().optional(),
        categories: zCategoryCents.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await updateBudgetMonth(await requireDb(), ctx.user.id, input);
      return { success: true };
    }),

  updateTotal: protectedProcedure
    .input(
      z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
        totalBudget: z.number().min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await upsertBudget(ctx.user.id, input.month, toDecimal(input.totalBudget));
      return { success: true };
    }),

  updateIncomeOverride: protectedProcedure
    .input(
      z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
        incomeOverride: z.number().min(0).nullable(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await upsertIncomeOverride(
        ctx.user.id,
        input.month,
        input.incomeOverride !== null ? toDecimal(input.incomeOverride) : null,
      );
      return { success: true };
    }),

  updateCategories: protectedProcedure
    .input(
      z.object({
        month: z.string().regex(/^\d{4}-\d{2}$/),
        budgets: z.array(
          z.object({
            category: categoryEnum,
            amount: z.number().min(0),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await upsertCategoryBudgets(
        ctx.user.id,
        input.month,
        input.budgets.map((b) => ({ category: b.category, amount: toDecimal(b.amount) })),
      );
      return { success: true };
    }),
});
