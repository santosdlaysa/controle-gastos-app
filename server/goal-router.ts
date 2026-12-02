import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { GOAL_KINDS, GOAL_STATUSES } from "../drizzle/schema";
import { todayISO, zCompetence, zISODate } from "../shared/competence";
import { protectedProcedure, router } from "./_core/trpc";
import { getDb, type Db } from "./db";
import { contribute, deleteContribution, deleteGoal, getGoal, listGoals, setMonthlyTarget, upsertGoal } from "./goal-db";

/**
 * Metas financeiras (docs/PLANO-EVOLUCAO.md, Fase 7). Valores em centavos
 * inteiros; progresso, projeção e alocação calculados no servidor. Nenhuma
 * procedure recebe userId: tudo é do usuário da sessão.
 */

/** Centavos de meta: inteiro, dentro de numeric(12,2). */
const zCents = z.number().int().min(0).max(999_999_999_999);
const zPositiveCents = zCents.min(1);

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });
  return db;
}

const currentMonth = () => todayISO().slice(0, 7);

export const goalRouter = router({
  /** Metas com progresso real, projeção, meta do mês e a alocação do saldo. */
  list: protectedProcedure
    .input(z.object({ month: zCompetence.optional() }).optional())
    .query(async ({ ctx, input }) => listGoals(await requireDb(), ctx.user.id, input?.month ?? currentMonth())),

  get: protectedProcedure
    .input(z.object({ id: z.number().int().positive(), month: zCompetence.optional() }))
    .query(async ({ ctx, input }) => getGoal(await requireDb(), ctx.user.id, input.id, input.month ?? currentMonth())),

  upsert: protectedProcedure
    .input(
      z.object({
        id: z.number().int().positive().optional(),
        name: z.string().trim().min(1, "Informe o nome da meta").max(120),
        kind: z.enum(GOAL_KINDS).default("other"),
        icon: z.string().regex(/^[a-z0-9-]{1,40}$/, "Ícone inválido").nullable().optional(),
        targetAmountCents: zPositiveCents,
        initialAmountCents: zCents.default(0),
        plannedMonthlyCents: zPositiveCents.nullable().optional(),
        targetMonth: zCompetence.nullable().optional(),
        bankId: z.number().int().positive().nullable().optional(),
        priority: z.number().int().min(0).max(100).default(0),
        status: z.enum(GOAL_STATUSES).default("active"),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      upsertGoal(await requireDb(), ctx.user.id, {
        ...input,
        icon: input.icon ?? null,
        plannedMonthlyCents: input.plannedMonthlyCents ?? null,
        targetMonth: input.targetMonth ?? null,
        bankId: input.bankId ?? null,
      }),
    ),

  /** Sem aportes: exclui. Com aportes: cancela (histórico preservado, reserva liberada). */
  delete: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => deleteGoal(await requireDb(), ctx.user.id, input.id)),

  /** Guardar (amountCents > 0) ou resgatar (< 0). Transferência, nunca despesa. */
  contribute: protectedProcedure
    .input(
      z.object({
        goalId: z.number().int().positive(),
        amountCents: z
          .number()
          .int()
          .min(-999_999_999_999)
          .max(999_999_999_999)
          .refine((v) => v !== 0, "Informe um valor"),
        date: zISODate,
        fromBankId: z.number().int().positive().nullable().optional(),
        toBankId: z.number().int().positive().nullable().optional(),
        note: z.string().trim().max(255).nullable().optional(),
        clientRequestId: z.string().min(8).max(64),
      }),
    )
    .mutation(async ({ ctx, input }) =>
      contribute(await requireDb(), ctx.user.id, {
        ...input,
        fromBankId: input.fromBankId ?? null,
        toBankId: input.toBankId ?? null,
        note: input.note || null,
      }),
    ),

  deleteContribution: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const deleted = await deleteContribution(await requireDb(), ctx.user.id, input.id);
      if (!deleted) throw new TRPCError({ code: "NOT_FOUND", message: "Aporte não encontrado" });
      return { success: true };
    }),

  /** Meta mensal de uma competência; null volta para a automática. */
  setMonthlyTarget: protectedProcedure
    .input(z.object({ goalId: z.number().int().positive(), competence: zCompetence, amountCents: zCents.nullable() }))
    .mutation(async ({ ctx, input }) => {
      await setMonthlyTarget(await requireDb(), ctx.user.id, input);
      return { success: true };
    }),
});
