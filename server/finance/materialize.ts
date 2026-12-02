import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { banks, expenseRecurrences, expenseRecurrenceSkips, expenses } from "../../drizzle/schema";
import { addMonths, clampDay, type Competence } from "../../shared/competence";
import type { Db, DbTx } from "../db";
import { toRecurrence } from "./loader";
import type { Recurrence } from "./types";

/**
 * Recorrências de despesa: a regra fica em expense_recurrences e cada mês
 * vira uma linha em `expenses` só quando é consultado (getByMonth/getByBank),
 * e apenas até o mês seguinte ao atual. Meses mais distantes nunca são
 * gravados: a projeção (Fase 5) usa a própria regra.
 */

/** A regra tem ocorrência na competência `m`? (pura) */
export function occurrencesFor(rec: Recurrence, m: Competence, skipped: ReadonlySet<Competence> = new Set()): boolean {
  if (!rec.active) return false;
  if (m < rec.startMonth) return false;
  if (rec.endMonth != null && m > rec.endMonth) return false;
  return !skipped.has(m);
}

/** Último mês que pode ser materializado: o seguinte ao de `today`. */
export function materializationLimit(today: string): Competence {
  return addMonths(today.slice(0, 7), 1);
}

/** clientId da ocorrência: estável, para o índice (userId, clientId). */
export function recurrenceClientId(recurrenceId: number, m: Competence): string {
  return `rec_${recurrenceId}_${m}`;
}

/** Data ISO (meio-dia UTC) da ocorrência no mês `m`. */
export function occurrenceDate(m: Competence, dayOfMonth: number | null): string {
  return `${clampDay(m, dayOfMonth ?? 1)}T12:00:00.000Z`;
}

/**
 * Garante as ocorrências das recorrências do usuário no mês `m`. Idempotente
 * e seguro com chamadas concorrentes: INSERT ... ON CONFLICT DO NOTHING sobre
 * o índice único (recurrenceId, month). Meses em expense_recurrence_skips são
 * pulados. Não faz nada para meses depois do seguinte ao atual.
 */
export async function ensureMonthMaterialized(db: Db | DbTx, userId: number, m: Competence, today: string): Promise<number> {
  if (m > materializationLimit(today)) return 0;

  const rules = await db
    .select({ rec: expenseRecurrences, bankName: banks.name })
    .from(expenseRecurrences)
    .leftJoin(banks, and(eq(banks.id, expenseRecurrences.bankId), eq(banks.userId, expenseRecurrences.userId)))
    .where(
      and(
        eq(expenseRecurrences.userId, userId),
        eq(expenseRecurrences.active, true),
        lte(expenseRecurrences.startMonth, m),
        or(isNull(expenseRecurrences.endMonth), gte(expenseRecurrences.endMonth, m)),
      ),
    );
  if (rules.length === 0) return 0;

  const skips = await db
    .select({ recurrenceId: expenseRecurrenceSkips.recurrenceId })
    .from(expenseRecurrenceSkips)
    .where(
      and(
        eq(expenseRecurrenceSkips.month, m),
        inArray(expenseRecurrenceSkips.recurrenceId, rules.map((r) => r.rec.id)),
      ),
    );
  const skippedIds = new Set(skips.map((s) => s.recurrenceId));

  const values = rules
    .filter(({ rec }) => !skippedIds.has(rec.id) && occurrencesFor(toRecurrence(rec), m))
    .map(({ rec, bankName }) => ({
      userId,
      clientId: recurrenceClientId(rec.id, m),
      name: rec.name,
      category: rec.category,
      value: rec.amount,
      date: occurrenceDate(m, rec.dayOfMonth),
      month: m,
      quantity: null,
      paid: false,
      source: "manual" as const,
      bank: rec.bankId != null ? (bankName ?? null) : null,
      bankId: rec.bankId != null && bankName != null ? rec.bankId : null,
      paymentType: rec.paymentType,
      expenseType: rec.expenseType,
      paidWithBenefit: rec.paidWithBenefit,
      recurrenceId: rec.id,
    }));
  if (values.length === 0) return 0;

  // Sem alvo: cobre o índice (recurrenceId, month) e o (userId, clientId)
  const inserted = await db.insert(expenses).values(values).onConflictDoNothing().returning({ id: expenses.id });
  return inserted.length;
}
