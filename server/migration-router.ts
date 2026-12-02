import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { bulkCreateExpenses, upsertIncome, upsertBudget, upsertCategoryBudgets, countExpenses } from "./expense-db";
import { toDecimal } from "../shared/money";

const categoryEnum = z.string().min(1).max(100);

const expenseSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: categoryEnum,
  value: z.number(),
  date: z.string(),
  month: z.string(),
  quantity: z.string().optional().nullable(),
  paid: z.boolean().optional(),
});

const monthlyDataSchema = z.object({
  month: z.string(),
  expenses: z.array(expenseSchema),
  budget: z.number().optional().nullable(),
  categoryBudgets: z.record(z.string(), z.number()).optional().nullable(),
});

export const migrationRouter = router({
  status: protectedProcedure.query(async ({ ctx }) => {
    const expenseCount = await countExpenses(ctx.user.id);
    return {
      hasMigrated: expenseCount > 0,
      expenseCount,
    };
  }),

  importAll: protectedProcedure
    .input(
      z.object({
        income: z
          .object({
            salary: z.number(),
            vale: z.number(),
            other: z.number(),
          })
          .optional()
          .nullable(),
        months: z.record(z.string(), monthlyDataSchema),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const userId = ctx.user.id;

      // Import income
      if (input.income) {
        await upsertIncome(userId, {
          salary: toDecimal(input.income.salary),
          vale: toDecimal(input.income.vale),
          other: toDecimal(input.income.other),
        });
      }

      // Import each month's data
      const monthEntries = Object.values(input.months);
      let totalExpenses = 0;

      for (const monthData of monthEntries) {
        // Import budget
        if (monthData.budget != null && monthData.budget > 0) {
          await upsertBudget(userId, monthData.month, toDecimal(monthData.budget));
        }

        // Import category budgets
        if (monthData.categoryBudgets) {
          const catItems = Object.entries(monthData.categoryBudgets)
            .filter(([, amount]) => amount > 0)
            .map(([category, amount]) => ({
              category: category as z.infer<typeof categoryEnum>,
              amount: toDecimal(amount),
            }));
          if (catItems.length > 0) {
            await upsertCategoryBudgets(userId, monthData.month, catItems);
          }
        }

        // Import expenses (clientId = original id for dedup)
        if (monthData.expenses.length > 0) {
          await bulkCreateExpenses(
            monthData.expenses.map((e) => ({
              userId,
              clientId: e.id,
              name: e.name,
              category: e.category,
              value: toDecimal(e.value),
              date: e.date,
              month: e.month,
              quantity: e.quantity ?? null,
              paid: e.paid ?? false,
              source: "manual" as const,
            })),
          );
          totalExpenses += monthData.expenses.length;
        }
      }

      return {
        success: true,
        importedExpenses: totalExpenses,
        importedMonths: monthEntries.length,
      };
    }),
});
