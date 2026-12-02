import { TRPCError } from "@trpc/server";
import { and, asc, eq, gt, gte, inArray, sql } from "drizzle-orm";
import { banks, expenseRecurrences, expenseRecurrenceSkips, expenses, type DbExpenseRecurrence } from "../drizzle/schema";
import { addMonths, type Competence } from "../shared/competence";
import { centsToDecimal } from "../shared/money";
import type { Db, DbTx } from "./db";
import { deleteRowsInTx, lockRows, updateRowInTx, type ExpenseRowPatch } from "./expense-rows";
import { occurrenceDate } from "./finance/materialize";
import type { ExpenseType, PaymentType } from "./finance/types";

/**
 * Regras de despesa recorrente (expense_recurrences) e as operações com
 * escopo sobre as ocorrências já materializadas. Tudo em transação.
 */

export type RecurrenceFields = {
  name: string;
  category: string;
  amountCents: number;
  amountIsEstimate: boolean;
  dayOfMonth: number | null;
  endMonth: Competence | null;
  paymentType: PaymentType | null;
  paidWithBenefit: boolean;
  bankId: number | null;
  expenseType: ExpenseType;
};

export type RecurrenceChanges = Partial<RecurrenceFields>;

/** paid é anulável: NULL conta como não paga. */
const notPaid = sql`${expenses.paid} IS NOT TRUE`;

const notFound = () => new TRPCError({ code: "NOT_FOUND", message: "Recorrência não encontrada" });

/** Confirma que a conta é do usuário (null = sem conta, permitido). */
async function assertBankOwned(tx: Db | DbTx, userId: number, bankId: number | null | undefined) {
  if (bankId == null) return;
  const rows = await tx
    .select({ id: banks.id })
    .from(banks)
    .where(and(eq(banks.id, bankId), eq(banks.userId, userId)))
    .limit(1);
  if (rows.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Conta não encontrada" });
}

function assertEndAfterStart(startMonth: Competence, endMonth: Competence | null | undefined) {
  if (endMonth != null && endMonth < startMonth) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "O término não pode ser antes do início" });
  }
}

function toColumns(c: RecurrenceChanges) {
  return {
    ...(c.name !== undefined && { name: c.name }),
    ...(c.category !== undefined && { category: c.category }),
    ...(c.amountCents !== undefined && { amount: centsToDecimal(c.amountCents) }),
    ...(c.amountIsEstimate !== undefined && { amountIsEstimate: c.amountIsEstimate }),
    ...(c.dayOfMonth !== undefined && { dayOfMonth: c.dayOfMonth }),
    ...(c.endMonth !== undefined && { endMonth: c.endMonth }),
    ...(c.paymentType !== undefined && { paymentType: c.paymentType }),
    ...(c.paidWithBenefit !== undefined && { paidWithBenefit: c.paidWithBenefit }),
    ...(c.bankId !== undefined && { bankId: c.bankId }),
    ...(c.expenseType !== undefined && { expenseType: c.expenseType }),
  };
}

export async function createRecurrence(
  db: Db,
  userId: number,
  input: RecurrenceFields & { startMonth: Competence },
): Promise<number> {
  assertEndAfterStart(input.startMonth, input.endMonth);
  await assertBankOwned(db, userId, input.bankId);
  const [row] = await db
    .insert(expenseRecurrences)
    .values({
      ...toColumns(input),
      userId,
      name: input.name,
      category: input.category,
      amount: centsToDecimal(input.amountCents),
      startMonth: input.startMonth,
    })
    .returning({ id: expenseRecurrences.id });
  return row.id;
}

export async function listRecurrences(db: Db, userId: number) {
  return db
    .select({
      id: expenseRecurrences.id,
      name: expenseRecurrences.name,
      category: expenseRecurrences.category,
      amount: expenseRecurrences.amount,
      amountIsEstimate: expenseRecurrences.amountIsEstimate,
      dayOfMonth: expenseRecurrences.dayOfMonth,
      startMonth: expenseRecurrences.startMonth,
      endMonth: expenseRecurrences.endMonth,
      paymentType: expenseRecurrences.paymentType,
      paidWithBenefit: expenseRecurrences.paidWithBenefit,
      bankId: expenseRecurrences.bankId,
      bankName: banks.name,
      expenseType: expenseRecurrences.expenseType,
      active: expenseRecurrences.active,
    })
    .from(expenseRecurrences)
    .leftJoin(banks, and(eq(banks.id, expenseRecurrences.bankId), eq(banks.userId, expenseRecurrences.userId)))
    .where(eq(expenseRecurrences.userId, userId))
    .orderBy(asc(expenseRecurrences.startMonth), asc(expenseRecurrences.id));
}

async function lockRecurrence(tx: DbTx, userId: number, id: number): Promise<DbExpenseRecurrence | undefined> {
  const [rec] = await tx
    .select()
    .from(expenseRecurrences)
    .where(and(eq(expenseRecurrences.id, id), eq(expenseRecurrences.userId, userId)))
    .for("update");
  return rec;
}

/** Alterações da regra → patch das ocorrências materializadas não pagas. */
async function rowPatchFor(tx: DbTx, userId: number, c: RecurrenceChanges): Promise<ExpenseRowPatch> {
  const patch: ExpenseRowPatch = {};
  if (c.name !== undefined) patch.name = c.name;
  if (c.category !== undefined) patch.category = c.category;
  if (c.amountCents !== undefined) patch.value = centsToDecimal(c.amountCents);
  if (c.paymentType !== undefined) patch.paymentType = c.paymentType;
  if (c.expenseType !== undefined) patch.expenseType = c.expenseType;
  if (c.paidWithBenefit !== undefined) patch.paidWithBenefit = c.paidWithBenefit;
  if (c.bankId !== undefined) {
    if (c.bankId == null) {
      patch.bank = null;
    } else {
      const [bank] = await tx
        .select({ name: banks.name })
        .from(banks)
        .where(and(eq(banks.id, c.bankId), eq(banks.userId, userId)));
      patch.bank = bank?.name ?? null;
    }
  }
  return patch;
}

/**
 * Aplica `changes` à recorrência a partir da competência `fromMonth`
 * ("esta e as próximas"):
 * - se `fromMonth` é o início da regra (ou antes), ou se só o término muda,
 *   altera a própria regra;
 * - senão DIVIDE: a regra antiga termina em fromMonth − 1 e uma regra nova
 *   começa em fromMonth com os valores novos (e o término antigo, salvo se
 *   `changes.endMonth` vier).
 * As ocorrências materializadas a partir de fromMonth passam para a regra
 * resultante; as não pagas recebem os valores novos (as pagas ficam como
 * estão). Meses pulados também passam. Devolve o id da regra resultante.
 */
export async function applyRecurrenceChanges(
  tx: DbTx,
  userId: number,
  recurrenceId: number,
  fromMonth: Competence,
  changes: RecurrenceChanges,
): Promise<number> {
  const rec = await lockRecurrence(tx, userId, recurrenceId);
  if (!rec) throw notFound();
  if (changes.bankId !== undefined) await assertBankOwned(tx, userId, changes.bankId);

  const from = fromMonth > rec.startMonth ? fromMonth : rec.startMonth;
  if (rec.endMonth != null && from > rec.endMonth && changes.endMonth === undefined) {
    throw new TRPCError({ code: "BAD_REQUEST", message: "A recorrência já terminou antes deste mês" });
  }
  const endMonth = changes.endMonth !== undefined ? changes.endMonth : rec.endMonth;
  assertEndAfterStart(from, endMonth);

  // Só o término muda (ou nada muda): altera a própria regra, sem dividir.
  // Ex.: "Encerrar após este mês" na tela de dívidas.
  const { endMonth: _end, ...valueChanges } = toColumns(changes);
  const changesValues = Object.entries(valueChanges).some(
    ([key, value]) => rec[key as keyof typeof valueChanges] !== value,
  );

  let targetId = rec.id;
  if (from === rec.startMonth || !changesValues) {
    await tx
      .update(expenseRecurrences)
      .set({ ...toColumns(changes), updatedAt: new Date() })
      .where(and(eq(expenseRecurrences.id, rec.id), eq(expenseRecurrences.userId, userId)));
  } else {
    const { id: _id, createdAt: _c, updatedAt: _u, ...base } = rec;
    const [created] = await tx
      .insert(expenseRecurrences)
      .values({ ...base, ...toColumns(changes), startMonth: from, endMonth })
      .returning({ id: expenseRecurrences.id });
    targetId = created.id;
    await tx
      .update(expenseRecurrences)
      .set({ endMonth: addMonths(from, -1), updatedAt: new Date() })
      .where(and(eq(expenseRecurrences.id, rec.id), eq(expenseRecurrences.userId, userId)));

    const skips = await tx
      .delete(expenseRecurrenceSkips)
      .where(and(eq(expenseRecurrenceSkips.recurrenceId, rec.id), gte(expenseRecurrenceSkips.month, from)))
      .returning({ month: expenseRecurrenceSkips.month });
    if (skips.length > 0) {
      await tx
        .insert(expenseRecurrenceSkips)
        .values(skips.map((s) => ({ recurrenceId: targetId, month: s.month })))
        .onConflictDoNothing();
    }
  }

  // Ocorrências já materializadas a partir de `from`
  const rows = await lockRows(tx, userId, and(eq(expenses.recurrenceId, rec.id), gte(expenses.month, from)));
  const patch = await rowPatchFor(tx, userId, changes);
  for (const row of rows) {
    if (endMonth != null && row.month > endMonth && !row.paid) continue; // removidas abaixo
    const rowPatch: ExpenseRowPatch = row.paid ? {} : { ...patch };
    if (!row.paid && changes.dayOfMonth !== undefined) rowPatch.date = occurrenceDate(row.month, changes.dayOfMonth);
    if (targetId !== rec.id) rowPatch.recurrenceId = targetId;
    if (Object.keys(rowPatch).length > 0) await updateRowInTx(tx, userId, row, rowPatch, { propagated: true });
  }

  // Término antecipado: ocorrências não pagas depois do novo término saem
  if (endMonth != null) {
    await deleteRowsInTx(
      tx,
      userId,
      and(
        inArray(expenses.recurrenceId, [rec.id, targetId]),
        gt(expenses.month, endMonth),
        notPaid,
      ),
    );
  }
  return targetId;
}

/**
 * "Excluir esta e as próximas": a regra termina em fromMonth − 1 e as
 * ocorrências não pagas a partir de fromMonth são excluídas.
 */
export async function endRecurrenceInTx(tx: DbTx, userId: number, recurrenceId: number, fromMonth: Competence) {
  const rec = await lockRecurrence(tx, userId, recurrenceId);
  if (!rec) return;
  const ended = fromMonth <= rec.startMonth;
  await tx
    .update(expenseRecurrences)
    .set({ endMonth: addMonths(fromMonth, -1), ...(ended && { active: false }), updatedAt: new Date() })
    .where(and(eq(expenseRecurrences.id, rec.id), eq(expenseRecurrences.userId, userId)));
  await deleteRowsInTx(
    tx,
    userId,
    and(eq(expenses.recurrenceId, rec.id), gte(expenses.month, fromMonth), notPaid),
  );
}

/**
 * Exclui a regra (e os meses pulados). Com `keepMaterialized`, as ocorrências
 * já lançadas ficam; sem, as não pagas são excluídas (as pagas sempre ficam).
 */
export async function deleteRecurrenceInTx(tx: DbTx, userId: number, recurrenceId: number, keepMaterialized: boolean) {
  const [deleted] = await tx
    .delete(expenseRecurrences)
    .where(and(eq(expenseRecurrences.id, recurrenceId), eq(expenseRecurrences.userId, userId)))
    .returning({ id: expenseRecurrences.id });
  if (!deleted) return false;
  await tx.delete(expenseRecurrenceSkips).where(eq(expenseRecurrenceSkips.recurrenceId, recurrenceId));
  if (!keepMaterialized) {
    await deleteRowsInTx(tx, userId, and(eq(expenses.recurrenceId, recurrenceId), notPaid));
  }
  return true;
}

/** "Excluir só esta": grava o mês como pulado para não ser materializado de novo. */
export async function skipOccurrenceInTx(tx: DbTx, userId: number, recurrenceId: number, month: Competence) {
  const rec = await lockRecurrence(tx, userId, recurrenceId);
  if (!rec) return;
  await tx.insert(expenseRecurrenceSkips).values({ recurrenceId, month }).onConflictDoNothing();
}
