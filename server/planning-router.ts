import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { monthDiff, todayISO, zCompetence, type Competence } from "../shared/competence";
import { protectedProcedure, router } from "./_core/trpc";
import { getDb, type Db } from "./db";
import { MAX_PROJECTION_MONTHS } from "./finance/projection";
import { SUMMARY_MAX_MONTHS_AHEAD, summaryMonthAllowed } from "./finance/summary";
import { getAlerts, getDebts, getMonthSummary, getProjection } from "./planning-db";

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });
  return db;
}

/**
 * Planejamento (docs/PLANO-EVOLUCAO.md, Fase 5): projeção de 1 a 36 meses,
 * alertas e dívidas. Os cálculos ficam em server/finance/ (funções puras sobre
 * o snapshot de planning-db.loadSnapshot); aqui só entrada e autorização.
 */
export const planningRouter = router({
  /**
   * Resumo da competência para a Home (Fase 1): saldo real, renda, despesas do
   * mês e do seguinte, saldo previsto, orçamento, faturas, parcelas e alertas.
   * Mês passado não tem previsão; futuro só dentro do horizonte da projeção.
   */
  getMonthSummary: protectedProcedure
    .input(z.object({ month: zCompetence }))
    .query(async ({ ctx, input }) => {
      const today = todayISO();
      if (!summaryMonthAllowed(input.month, today.slice(0, 7))) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Escolha um mês até ${SUMMARY_MAX_MONTHS_AHEAD} meses à frente` });
      }
      return getMonthSummary(await requireDb(), ctx.user.id, today, input.month);
    }),

  /**
   * Projeção mês a mês a partir do mês atual (o saldo real é a base). `from`
   * posterior descarta os meses anteriores a ele; anterior ao mês atual vira o
   * mês atual.
   */
  getProjection: protectedProcedure
    .input(
      z.object({
        from: zCompetence.optional(),
        months: z.number().int().min(1).max(MAX_PROJECTION_MONTHS),
      }),
    )
    .query(async ({ ctx, input }) => {
      const today = todayISO();
      const current = today.slice(0, 7);
      const from = input.from != null && input.from > current ? input.from : current;
      if (monthDiff(current, from) >= MAX_PROJECTION_MONTHS) {
        throw new TRPCError({ code: "BAD_REQUEST", message: `Início da projeção deve estar nos próximos ${MAX_PROJECTION_MONTHS} meses` });
      }
      return getProjection(await requireDb(), ctx.user.id, today, from, input.months);
    }),

  /** Alertas dos próximos 12 meses; com `month`, só os daquele mês (e os gerais). */
  getAlerts: protectedProcedure
    .input(z.object({ month: zCompetence.optional() }).optional())
    .query(async ({ ctx, input }) => {
      const alerts = await getAlerts(await requireDb(), ctx.user.id, todayISO());
      const month = input?.month;
      return month == null ? alerts : alerts.filter((a) => a.month == null || a.month === month);
    }),

  /** Dívidas (parcelamentos, recorrências com término e consignados), saldo restante e valor liberado. */
  getDebts: protectedProcedure
    .input(z.object({ month: zCompetence.optional() }).optional())
    .query(async ({ ctx, input }) => {
      const asOf: Competence = input?.month ?? todayISO().slice(0, 7);
      return getDebts(await requireDb(), ctx.user.id, asOf);
    }),
});

