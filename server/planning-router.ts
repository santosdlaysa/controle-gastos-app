import { TRPCError } from "@trpc/server";
import { and, eq, gte, inArray, isNotNull } from "drizzle-orm";
import { z } from "zod";
import { expenseRecurrenceSkips, expenses } from "../drizzle/schema";
import { todayISO, zCompetence, type Competence } from "../shared/competence";
import { toCents } from "../shared/money";
import { protectedProcedure, router } from "./_core/trpc";
import { getDb } from "./db";
import {
  deductionDebts,
  groupStatuses,
  recurrenceDebt,
  summarizeDebts,
  type RecurrenceDebt,
} from "./finance/installments";
import { loadDeductions, loadOpenInstallmentRows, loadRecurrences } from "./finance/loader";

/**
 * Planejamento. Fase 3: dívidas (parcelamentos, recorrências com término e
 * consignados), saldo restante e valor mensal liberado. As fases 1 e 5
 * acrescentam getMonthSummary/getProjection/getAlerts aqui.
 */
export const planningRouter = router({
  getDebts: protectedProcedure
    .input(z.object({ month: zCompetence.optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });
      const userId = ctx.user.id;
      const asOf: Competence = input?.month ?? todayISO().slice(0, 7);

      const [rows, recurrences, deductions] = await Promise.all([
        loadOpenInstallmentRows(db, userId, asOf),
        loadRecurrences(db, userId),
        loadDeductions(db, userId),
      ]);

      // Recorrências com término: ocorrências já lançadas e meses pulados
      const finite = recurrences.filter((r) => r.active && r.endMonth != null && r.endMonth >= asOf);
      const ids = finite.map((r) => r.id);
      const [occurrences, skips] = ids.length
        ? await Promise.all([
            db
              .select({ recurrenceId: expenses.recurrenceId, month: expenses.month, value: expenses.value, paid: expenses.paid })
              .from(expenses)
              .where(
                and(
                  eq(expenses.userId, userId),
                  isNotNull(expenses.recurrenceId),
                  inArray(expenses.recurrenceId, ids),
                  gte(expenses.month, asOf),
                ),
              ),
            db
              .select()
              .from(expenseRecurrenceSkips)
              .where(and(inArray(expenseRecurrenceSkips.recurrenceId, ids), gte(expenseRecurrenceSkips.month, asOf))),
          ])
        : [[], []];

      const recurrenceDebts = finite
        .map((r) => {
          const materialized = new Map(
            occurrences
              .filter((o) => o.recurrenceId === r.id)
              .map((o) => [o.month, { valueCents: toCents(o.value), paid: o.paid ?? false }]),
          );
          const skipped = new Set(skips.filter((s) => s.recurrenceId === r.id).map((s) => s.month));
          return recurrenceDebt(r, asOf, materialized, skipped);
        })
        .filter((d): d is RecurrenceDebt => d != null);

      return summarizeDebts(asOf, groupStatuses(rows, asOf), recurrenceDebts, deductionDebts(deductions, asOf));
    }),
});
