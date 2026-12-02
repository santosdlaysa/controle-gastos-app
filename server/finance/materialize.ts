import { and, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { banks, expenseRecurrences, expenseRecurrenceSkips, expenses } from "../../drizzle/schema";
import { addMonths, clampDay, type Competence } from "../../shared/competence";
import type { Db, DbTx } from "../db";
import { hasCycle, invoiceCompetence, type CardCycle } from "./card";
import { toRecurrence } from "./loader";
import type { Cents, Recurrence } from "./types";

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
 * Fatura (competência) de uma ocorrência no crédito de um cartão com ciclo;
 * null fora do crédito ou em cartão sem fechamento/vencimento.
 */
export function occurrenceInvoiceMonth(rec: Pick<Recurrence, "paymentType" | "dayOfMonth">, m: Competence, card: CardCycle | null): Competence | null {
  if (rec.paymentType !== "credit" || !hasCycle(card)) return null;
  return invoiceCompetence(clampDay(m, rec.dayOfMonth ?? 1), card.closingDay, card.dueDay);
}

/**
 * Previsão das recorrências no crédito de um cartão ainda não lançadas: soma,
 * por competência de fatura, as ocorrências que não estão materializadas
 * (`materialized` = "recurrenceId|mês") nem puladas (`skipped`, mesmo formato).
 */
export function recurrenceForecast(
  rules: Recurrence[],
  card: CardCycle,
  competences: Competence[],
  materialized: ReadonlySet<string>,
  skipped: ReadonlySet<string>,
): Map<Competence, Cents> {
  const out = new Map<Competence, Cents>(competences.map((c) => [c, 0]));
  if (competences.length === 0) return out;
  const sorted = [...competences].sort();
  // Uma compra cai no máximo 2 meses depois (fechamento + vencimento)
  const last = sorted[sorted.length - 1];
  for (const rule of rules) {
    if (rule.paymentType !== "credit") continue;
    for (let m = addMonths(sorted[0], -2); m <= last; m = addMonths(m, 1)) {
      const key = `${rule.id}|${m}`;
      if (materialized.has(key) || skipped.has(key) || !occurrencesFor(rule, m)) continue;
      const c = occurrenceInvoiceMonth(rule, m, card) ?? m;
      if (out.has(c)) out.set(c, (out.get(c) ?? 0) + rule.amountCents);
    }
  }
  return out;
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
    .select({ rec: expenseRecurrences, bankName: banks.name, closingDay: banks.closingDay, dueDay: banks.dueDay })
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
    .map(({ rec, bankName, closingDay, dueDay }) => ({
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
      invoiceMonth: bankName != null ? occurrenceInvoiceMonth(rec, m, { closingDay, dueDay }) : null,
    }));
  if (values.length === 0) return 0;

  // Sem alvo: cobre o índice (recurrenceId, month) e o (userId, clientId)
  const inserted = await db.insert(expenses).values(values).onConflictDoNothing().returning({ id: expenses.id });
  return inserted.length;
}
