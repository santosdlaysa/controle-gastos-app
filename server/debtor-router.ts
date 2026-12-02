import { TRPCError } from "@trpc/server";
import { eq, and, asc, sql } from "drizzle-orm";
import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { debtors } from "../drizzle/schema";
import { toDecimal } from "../shared/money";
import { getDb } from "./db";

export const debtorRouter = router({
  getAll: protectedProcedure.query(async ({ ctx }) => {
    const db = await getDb();
    if (!db) return [];
    return db
      .select()
      .from(debtors)
      .where(eq(debtors.userId, ctx.user.id))
      .orderBy(asc(debtors.name));
  }),

  create: protectedProcedure
    .input(z.object({
      name: z.string().min(1).max(100).trim(),
      totalOwed: z.number().min(0).default(0),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      const existing = await db
        .select({ id: debtors.id })
        .from(debtors)
        .where(and(eq(debtors.userId, ctx.user.id), eq(debtors.name, input.name)))
        .limit(1);
      if (existing.length > 0) throw new Error("Devedor já cadastrado");
      const rows = await db
        .insert(debtors)
        .values({
          userId: ctx.user.id,
          name: input.name,
          totalOwed: toDecimal(input.totalOwed),
        })
        .returning();
      return rows[0];
    }),

  update: protectedProcedure
    .input(z.object({
      id: z.number().int().positive(),
      name: z.string().min(1).max(100).trim().optional(),
      amount: z.number().min(0).optional(),
      mode: z.enum(["add", "subtract", "set", "rename"]),
    }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      // UPDATE único e atômico: o novo total é calculado pelo próprio
      // Postgres (numeric exato), sem ler-modificar-gravar no servidor.
      const amount = toDecimal(input.amount ?? 0);
      const totalOwed =
        input.mode === "add" ? sql`${debtors.totalOwed} + ${amount}::numeric`
        : input.mode === "subtract" ? sql`GREATEST(0, ${debtors.totalOwed} - ${amount}::numeric)`
        : input.mode === "set" ? amount
        : undefined;
      const rows = await db
        .update(debtors)
        .set({
          updatedAt: sql`now()`,
          ...(input.name !== undefined && { name: input.name }),
          ...(totalOwed !== undefined && { totalOwed }),
        })
        .where(and(eq(debtors.id, input.id), eq(debtors.userId, ctx.user.id)))
        .returning({ id: debtors.id });
      if (rows.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Devedor não encontrado" });
      return { ok: true };
    }),

  delete: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new Error("DB unavailable");
      await db
        .delete(debtors)
        .where(and(eq(debtors.id, input.id), eq(debtors.userId, ctx.user.id)));
      return { ok: true };
    }),
});
