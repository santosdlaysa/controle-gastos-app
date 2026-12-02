import { TRPCError } from "@trpc/server";
import { eq, and, asc, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { banks, expenseRecurrences, expenses, incomes, revenues } from "../drizzle/schema";
import { centsToDecimal, toCents, toDecimal } from "../shared/money";
import { getDb } from "./db";


export const bankRouter = router({
  getAll: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db
      .select({ id: banks.id, name: banks.name, isCredit: banks.isCredit, creditLimit: banks.creditLimit, debitBalance: banks.debitBalance, position: banks.position })
      .from(banks)
      .where(eq(banks.userId, ctx.user.id))
      .orderBy(asc(banks.position), asc(banks.name));
  }),

  reorder: protectedProcedure
    .input(z.array(z.object({ id: z.number().int().positive(), position: z.number().int() })))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await Promise.all(
        input.map(({ id, position }) =>
          db.update(banks).set({ position }).where(and(eq(banks.id, id), eq(banks.userId, ctx.user.id)))
        )
      );
      return { ok: true };
    }),

  create: protectedProcedure
    .input(z.object({
      name: z.string().min(1).max(100).trim(),
      isCredit: z.boolean().optional(),
      creditLimit: z.number().min(0).nullable().optional(),
      debitBalance: z.number().nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const existing = await db
        .select({ id: banks.id })
        .from(banks)
        .where(and(eq(banks.userId, ctx.user.id), eq(banks.name, input.name)))
        .limit(1);
      if (existing.length > 0) throw new Error("Banco já cadastrado");
      const rows = await db
        .insert(banks)
        .values({
          userId: ctx.user.id,
          name: input.name,
          isCredit: input.isCredit ?? false,
          creditLimit: input.creditLimit != null ? toDecimal(input.creditLimit) : null,
          debitBalance: input.debitBalance != null ? toDecimal(input.debitBalance) : null,
        })
        .returning({ id: banks.id, name: banks.name, isCredit: banks.isCredit, creditLimit: banks.creditLimit, debitBalance: banks.debitBalance });
      return rows[0];
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const userId = ctx.user.id;
      await db.transaction(async (tx) => {
        const deleted = await tx
          .delete(banks)
          .where(and(eq(banks.id, input.id), eq(banks.userId, userId)))
          .returning({ id: banks.id });
        if (deleted.length === 0) return;
        // A renda deixa de apontar para a conta excluída (senão o perfil não salva mais)
        await tx
          .update(incomes)
          .set({ salaryBankId: null })
          .where(and(eq(incomes.userId, userId), eq(incomes.salaryBankId, input.id)));
        await tx
          .update(revenues)
          .set({ bankId: null })
          .where(and(eq(revenues.userId, userId), eq(revenues.bankId, input.id)));
        // Despesas mantêm o nome do banco (texto), mas perdem o vínculo pelo id
        await tx
          .update(expenses)
          .set({ bankId: null })
          .where(and(eq(expenses.userId, userId), eq(expenses.bankId, input.id)));
        await tx
          .update(expenseRecurrences)
          .set({ bankId: null })
          .where(and(eq(expenseRecurrences.userId, userId), eq(expenseRecurrences.bankId, input.id)));
      });
      return { ok: true };
    }),

  updateLimits: protectedProcedure
    .input(z.object({
      id: z.number().int().positive(),
      isCredit: z.boolean().optional(),
      creditLimit: z.number().min(0).nullable().optional(),
      debitBalance: z.number().nullable().optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const set: Record<string, any> = {};
      if (input.isCredit !== undefined) set.isCredit = input.isCredit;
      if (input.creditLimit !== undefined) set.creditLimit = input.creditLimit != null ? toDecimal(input.creditLimit) : null;
      if (input.debitBalance !== undefined) set.debitBalance = input.debitBalance != null ? toDecimal(input.debitBalance) : null;
      await db.update(banks).set(set).where(and(eq(banks.id, input.id), eq(banks.userId, ctx.user.id)));
      return { ok: true };
    }),

  /**
   * Transfere entre duas contas do usuário, de forma atômica: trava as duas
   * linhas (SELECT ... FOR UPDATE, em ordem de id para evitar deadlock),
   * valida o saldo da origem quando ele é conhecido e só então atualiza.
   * Saldo de origem não definido é tratado como 0 (comportamento anterior).
   */
  transfer: protectedProcedure
    .input(z.object({
      fromId: z.number().int().positive(),
      toId: z.number().int().positive(),
      amount: z.number().positive(),
    }).refine((v) => v.fromId !== v.toId, { message: "Origem e destino devem ser contas diferentes" }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const amountCents = toCents(input.amount);
      await db.transaction(async (tx) => {
        const rows = await tx
          .select({ id: banks.id, debitBalance: banks.debitBalance })
          .from(banks)
          .where(and(eq(banks.userId, ctx.user.id), inArray(banks.id, [input.fromId, input.toId])))
          .orderBy(asc(banks.id))
          .for("update");
        const from = rows.find((r) => r.id === input.fromId);
        const to = rows.find((r) => r.id === input.toId);
        if (!from || !to) throw new TRPCError({ code: "NOT_FOUND", message: "Conta não encontrada" });
        if (from.debitBalance != null && toCents(from.debitBalance) < amountCents) {
          throw new TRPCError({ code: "BAD_REQUEST", message: "Saldo insuficiente na conta de origem" });
        }
        const amount = centsToDecimal(amountCents);
        await tx.update(banks)
          .set({ debitBalance: sql`COALESCE(${banks.debitBalance}, 0) - ${amount}::numeric` })
          .where(and(eq(banks.id, input.fromId), eq(banks.userId, ctx.user.id)));
        await tx.update(banks)
          .set({ debitBalance: sql`COALESCE(${banks.debitBalance}, 0) + ${amount}::numeric` })
          .where(and(eq(banks.id, input.toId), eq(banks.userId, ctx.user.id)));
      });
      return { ok: true };
    }),

  getById: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) return null;
      const rows = await db
        .select({ id: banks.id, name: banks.name, isCredit: banks.isCredit, creditLimit: banks.creditLimit, debitBalance: banks.debitBalance })
        .from(banks)
        .where(and(eq(banks.id, input.id), eq(banks.userId, ctx.user.id)))
        .limit(1);
      return rows[0] ?? null;
    }),
});
