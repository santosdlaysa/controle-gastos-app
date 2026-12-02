import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { toDecimal } from "../shared/money";
import {
  getBudget,
  upsertBudget,
  upsertIncomeOverride,
  getCategoryBudgets,
  upsertCategoryBudgets,
} from "./expense-db";
const categoryEnum = z.string().min(1).max(100);

export const budgetRouter = router({
  get: protectedProcedure
    .input(z.object({ month: z.string().regex(/^\d{4}-\d{2}$/) }))
    .query(async ({ ctx, input }) => {
      const [budget, catBudgets] = await Promise.all([
        getBudget(ctx.user.id, input.month),
        getCategoryBudgets(ctx.user.id, input.month),
      ]);
      return { budget, categoryBudgets: catBudgets };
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
