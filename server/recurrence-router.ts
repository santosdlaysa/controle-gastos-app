import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { protectedProcedure, router } from "./_core/trpc";
import { todayISO, zCompetence } from "../shared/competence";
import { toCents } from "../shared/money";
import { getDb, type Db } from "./db";
import {
  applyRecurrenceChanges,
  createRecurrence,
  deleteRecurrenceInTx,
  listRecurrences,
  type RecurrenceChanges,
} from "./recurrence-db";

/** Teto de expenses.value (numeric(10,2)), onde a ocorrência é gravada. */
const MAX_AMOUNT_CENTS = 9_999_999_999;

const amountCents = z.number().int().positive().max(MAX_AMOUNT_CENTS);
const fields = {
  name: z.string().trim().min(1).max(255),
  category: z.string().min(1).max(100),
  amountCents,
  amountIsEstimate: z.boolean(),
  dayOfMonth: z.number().int().min(1).max(31).nullable(),
  endMonth: zCompetence.nullable(),
  paymentType: z.enum(["debit", "credit"]).nullable(),
  paidWithBenefit: z.boolean(),
  /** Conta opcional (despesa em dinheiro/sem conta é válida) */
  bankId: z.number().int().positive().nullable(),
  expenseType: z.enum(["fixed", "variable"]),
};

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });
  return db;
}

export const recurrenceRouter = router({
  list: protectedProcedure.query(async ({ ctx }) => {
    const db = await requireDb();
    const rows = await listRecurrences(db, ctx.user.id);
    return rows.map(({ amount, ...r }) => ({ ...r, amountCents: toCents(amount) }));
  }),

  create: protectedProcedure
    .input(
      z.object({
        name: fields.name,
        category: fields.category,
        amountCents,
        amountIsEstimate: fields.amountIsEstimate.optional(),
        dayOfMonth: fields.dayOfMonth.optional(),
        startMonth: zCompetence,
        endMonth: fields.endMonth.optional(),
        paymentType: fields.paymentType.optional(),
        paidWithBenefit: fields.paidWithBenefit.optional(),
        bankId: fields.bankId.optional(),
        expenseType: fields.expenseType.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const id = await createRecurrence(db, ctx.user.id, {
        name: input.name,
        category: input.category,
        amountCents: input.amountCents,
        amountIsEstimate: input.amountIsEstimate ?? false,
        dayOfMonth: input.dayOfMonth ?? null,
        startMonth: input.startMonth,
        endMonth: input.endMonth ?? null,
        paymentType: input.paymentType ?? null,
        paidWithBenefit: input.paidWithBenefit ?? false,
        bankId: input.bankId ?? null,
        expenseType: input.expenseType ?? "fixed",
      });
      return { id };
    }),

  /**
   * Altera a regra a partir de `fromMonth` (padrão: mês atual). Se a regra
   * começou antes, ela é dividida: a antiga termina no mês anterior e uma nova
   * começa em `fromMonth` com os valores novos.
   */
  update: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive(),
        fromMonth: zCompetence.optional(),
        name: fields.name.optional(),
        category: fields.category.optional(),
        amountCents: amountCents.optional(),
        amountIsEstimate: fields.amountIsEstimate.optional(),
        dayOfMonth: fields.dayOfMonth.optional(),
        endMonth: fields.endMonth.optional(),
        paymentType: fields.paymentType.optional(),
        paidWithBenefit: fields.paidWithBenefit.optional(),
        bankId: fields.bankId.optional(),
        expenseType: fields.expenseType.optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const { id, fromMonth, ...changes } = input;
      const from = fromMonth ?? todayISO().slice(0, 7);
      const targetId = await db.transaction((tx) =>
        applyRecurrenceChanges(tx, ctx.user.id, id, from, changes satisfies RecurrenceChanges),
      );
      return { id: targetId };
    }),

  /** Exclui a regra. Sem `keepMaterialized`, exclui também as ocorrências não pagas. */
  delete: protectedProcedure
    .input(z.object({ id: z.number().int().positive(), keepMaterialized: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const deleted = await db.transaction((tx) =>
        deleteRecurrenceInTx(tx, ctx.user.id, input.id, input.keepMaterialized ?? false),
      );
      if (!deleted) throw new TRPCError({ code: "NOT_FOUND", message: "Recorrência não encontrada" });
      return { success: true };
    }),
});
