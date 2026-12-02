import { z } from "zod";
import { eq, inArray } from "drizzle-orm";
import { router, protectedProcedure } from "./_core/trpc";
import { upsertUser, getDb } from "./db";
import {
  users,
  expenses,
  incomes,
  budgets,
  categoryBudgets,
  budgetDefaults,
  categoryBudgetDefaults,
  uberEarnings,
  banks,
  debtors,
  userCategories,
  passwordResetTokens,
  payrollDeductions,
  revenues,
  revenueReceipts,
  expenseRecurrences,
  expenseRecurrenceSkips,
  creditCardInvoices,
  creditCardPayments,
  cardCredits,
  financialGoals,
  goalContributions,
  goalMonthlyTargets,
} from "../drizzle/schema";
import { COOKIE_NAME } from "../shared/const";
import { getSessionCookieOptions } from "./_core/cookies";

export const profileRouter = router({
  updateName: protectedProcedure
    .input(z.object({ name: z.string().min(1).max(80).trim() }))
    .mutation(async ({ ctx, input }) => {
      await upsertUser({ openId: ctx.user.openId, name: input.name });
      return { name: input.name };
    }),

  deleteAccount: protectedProcedure
    .mutation(async ({ ctx }) => {
      const db = await getDb();
      if (!db) throw new Error("Banco de dados não disponível.");

      const userId = ctx.user.id;

      // Apaga TODOS os dados do usuário de uma vez (exigência das lojas).
      // Ao criar uma tabela nova com "userId", inclua-a aqui.
      await db.transaction(async (tx) => {
        await tx.delete(expenses).where(eq(expenses.userId, userId));
        await tx.delete(expenseRecurrenceSkips).where(
          inArray(
            expenseRecurrenceSkips.recurrenceId,
            tx.select({ id: expenseRecurrences.id }).from(expenseRecurrences).where(eq(expenseRecurrences.userId, userId)),
          ),
        );
        await tx.delete(expenseRecurrences).where(eq(expenseRecurrences.userId, userId));
        await tx.delete(incomes).where(eq(incomes.userId, userId));
        await tx.delete(payrollDeductions).where(eq(payrollDeductions.userId, userId));
        await tx.delete(revenueReceipts).where(eq(revenueReceipts.userId, userId));
        await tx.delete(revenues).where(eq(revenues.userId, userId));
        await tx.delete(budgets).where(eq(budgets.userId, userId));
        await tx.delete(categoryBudgets).where(eq(categoryBudgets.userId, userId));
        await tx.delete(budgetDefaults).where(eq(budgetDefaults.userId, userId));
        await tx.delete(categoryBudgetDefaults).where(eq(categoryBudgetDefaults.userId, userId));
        await tx.delete(uberEarnings).where(eq(uberEarnings.userId, userId));
        await tx.delete(creditCardPayments).where(eq(creditCardPayments.userId, userId));
        await tx.delete(creditCardInvoices).where(eq(creditCardInvoices.userId, userId));
        await tx.delete(cardCredits).where(eq(cardCredits.userId, userId));
        await tx.delete(goalContributions).where(eq(goalContributions.userId, userId));
        await tx.delete(goalMonthlyTargets).where(eq(goalMonthlyTargets.userId, userId));
        await tx.delete(financialGoals).where(eq(financialGoals.userId, userId));
        await tx.delete(banks).where(eq(banks.userId, userId));
        await tx.delete(debtors).where(eq(debtors.userId, userId));
        await tx.delete(userCategories).where(eq(userCategories.userId, userId));
        if (ctx.user.email) {
          await tx.delete(passwordResetTokens).where(eq(passwordResetTokens.email, ctx.user.email));
        }
        await tx.delete(users).where(eq(users.id, userId));
      });

      // Clear session cookie
      const cookieOptions = getSessionCookieOptions(ctx.req);
      ctx.res.clearCookie(COOKIE_NAME, { ...cookieOptions, maxAge: -1 });

      return { success: true };
    }),
});
