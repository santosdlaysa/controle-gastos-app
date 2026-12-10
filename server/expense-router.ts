import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import {
  getExpensesByMonth,
  getExpensesByYear,
  getExpensesByBank,
  createExpense,
  updateExpense,
  deleteExpense,
  bulkCreateExpenses,
  debtorBelongsToUser,
  generateRemainingInstallments,
  copyExpenseToNextMonth,
  type ExpenseUpdate,
} from "./expense-db";
import { MAX_INSTALLMENTS } from "./finance/installments";
import { toDecimal } from "../shared/money";
import { zCompetence } from "../shared/competence";

const categoryEnum = z.string().min(1).max(100);
const sourceEnum = z.enum(["manual", "pluggy", "nubank"]);
const paymentTypeEnum = z.enum(["debit", "credit"]);
const expenseTypeZodEnum = z.enum(["fixed", "variable"]);
/** 'this' (padrão, compatível), 'thisAndFuture' ou 'all' (só exclusão). */
const scopeEnum = z.enum(["this", "thisAndFuture"]);
const deleteScopeEnum = z.enum(["this", "thisAndFuture", "all"]);

const notFound = () => new TRPCError({ code: "NOT_FOUND", message: "Despesa não encontrada" });

async function assertDebtorOwnership(userId: number, debtorId: number | null | undefined) {
  if (debtorId != null && !(await debtorBelongsToUser(userId, debtorId))) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "Devedor não encontrado" });
  }
}

export const expenseRouter = router({
  getByMonth: protectedProcedure
    .input(z.object({ month: zCompetence, byInvoice: z.boolean().optional() }))
    .query(async ({ ctx, input }) => {
      return getExpensesByMonth(ctx.user.id, input.month, undefined, input.byInvoice);
    }),

  getByYear: protectedProcedure
    .input(z.object({ year: z.string().regex(/^\d{4}$/) }))
    .query(async ({ ctx, input }) => {
      return getExpensesByYear(ctx.user.id, input.year);
    }),

  getByBank: protectedProcedure
    .input(z.object({
      /** Apps antigos: pelo nome. App novo: bankId (inclui as antigas sem id, pelo nome da conta). */
      bankName: z.string().min(1).optional(),
      bankId: z.number().int().positive().optional(),
      paymentType: paymentTypeEnum.optional(),
    }).refine((v) => v.bankName != null || v.bankId != null, { message: "Informe a conta" }))
    .query(async ({ ctx, input }) => {
      return getExpensesByBank(ctx.user.id, input.bankName, input.paymentType, input.bankId);
    }),

  create: protectedProcedure
    .input(
      z.object({
        name: z.string().min(1),
        category: categoryEnum,
        value: z.number().positive(),
        date: z.string(),
        month: zCompetence,
        quantity: z.string().optional(),
        paid: z.boolean().optional(),
        source: sourceEnum.optional(),
        clientId: z.string().optional(),
        bank: z.string().max(100).optional(),
        paymentType: paymentTypeEnum.optional(),
        invoice: z.object({ cardId: z.number().int().positive(), month: zCompetence }).optional(),
        expenseType: expenseTypeZodEnum.optional(),
        debtorId: z.number().int().positive().nullable().optional(),
        /**
         * Parcelado: cria a parcela `current` (padrão 1) neste mês e as
         * seguintes até `total`. amountMode 'total' = `value` é o valor total.
         */
        installments: z
          .object({
            total: z.number().int().min(2).max(MAX_INSTALLMENTS),
            current: z.number().int().min(1).optional(),
            amountMode: z.enum(["perInstallment", "total"]),
          })
          .refine((i) => (i.current ?? 1) <= i.total, { message: "Parcela inicial maior que o total" })
          .optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertDebtorOwnership(ctx.user.id, input.debtorId);
      const installments = input.installments
        ? { total: input.installments.total, current: input.installments.current ?? 1, amountMode: input.installments.amountMode }
        : undefined;
      return createExpense(ctx.user.id, {
        name: input.name,
        category: input.category,
        value: toDecimal(input.value),
        date: input.date,
        month: input.month,
        quantity: input.quantity ?? null,
        paid: input.paid ?? false,
        source: input.source ?? "manual",
        clientId: input.clientId ?? null,
        bank: input.bank ?? null,
        paymentType: input.paymentType ?? null,
        expenseType: input.expenseType ?? null,
        debtorId: input.debtorId ?? null,
      }, installments, input.invoice);
    }),

  update: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        name: z.string().min(1).optional(),
        category: categoryEnum.optional(),
        value: z.number().positive().optional(),
        date: z.string().optional(),
        quantity: z.string().nullable().optional(),
        paid: z.boolean().optional(),
        bank: z.string().max(100).nullable().optional(),
        paymentType: paymentTypeEnum.nullable().optional(),
        expenseType: expenseTypeZodEnum.nullable().optional(),
        debtorId: z.number().int().positive().nullable().optional(),
        scope: scopeEnum.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const { id, scope, ...updates } = input;
      await assertDebtorOwnership(ctx.user.id, updates.debtorId);
      const data: ExpenseUpdate = {};
      if (updates.name !== undefined) data.name = updates.name;
      if (updates.category !== undefined) data.category = updates.category;
      if (updates.value !== undefined) data.value = toDecimal(updates.value);
      if (updates.date !== undefined) data.date = updates.date;
      if (updates.quantity !== undefined) data.quantity = updates.quantity;
      if (updates.paid !== undefined) data.paid = updates.paid;
      if (updates.bank !== undefined) data.bank = updates.bank;
      if (updates.paymentType !== undefined) data.paymentType = updates.paymentType;
      if (updates.expenseType !== undefined) data.expenseType = updates.expenseType;
      if ("debtorId" in updates) data.debtorId = updates.debtorId ?? null;
      if (!(await updateExpense(ctx.user.id, id, data, scope))) throw notFound();
      return { success: true };
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.number().int().positive(), scope: deleteScopeEnum.optional() }))
    .mutation(async ({ ctx, input }) => {
      if (!(await deleteExpense(ctx.user.id, input.id, input.scope))) throw notFound();
      return { success: true };
    }),

  /** Gera as parcelas restantes de um parcelamento (ou de uma despesa "n/m" antiga). Idempotente. */
  generateInstallments: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const result = await generateRemainingInstallments(ctx.user.id, input.id);
      if (!result.found) throw notFound();
      return { created: result.created };
    }),

  /** Copia a despesa (próxima parcela) para o mês seguinte, se ainda não existir. */
  copyToNextMonth: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const result = await copyExpenseToNextMonth(ctx.user.id, input.id);
      if (!result.found) throw notFound();
      return { created: result.created };
    }),

  /**
   * Inserção em lote. Mantida para versões antigas do app, que geravam as
   * parcelas no cliente; é idempotente para itens "n/m".
   */
  bulkCreate: protectedProcedure
    .input(
      z.object({
        expenses: z.array(
          z.object({
            name: z.string().min(1),
            category: categoryEnum,
            value: z.number().positive(),
            date: z.string(),
            month: z.string().regex(/^\d{4}-\d{2}$/),
            quantity: z.string().optional(),
            paid: z.boolean().optional(),
            source: sourceEnum.optional(),
            clientId: z.string().optional(),
            bank: z.string().optional(),
            paymentType: z.enum(["debit", "credit"]).optional(),
            expenseType: z.enum(["fixed", "variable"]).optional(),
          }),
        ),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await bulkCreateExpenses(
        ctx.user.id,
        input.expenses.map((e) => ({
          name: e.name,
          category: e.category,
          value: toDecimal(e.value),
          date: e.date,
          month: e.month,
          quantity: e.quantity ?? null,
          paid: e.paid ?? false,
          source: e.source ?? "manual",
          clientId: e.clientId ?? null,
          bank: e.bank ?? null,
          paymentType: e.paymentType ?? null,
          expenseType: e.expenseType ?? null,
        })),
      );
      return { success: true };
    }),
});
