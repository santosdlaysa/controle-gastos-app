import { and, eq, sql, type SQL } from "drizzle-orm";
import { banks, expenses, type DbExpense, type InsertExpense } from "../drizzle/schema";
import { toCents } from "../shared/money";
import { adjustDebitBalance, isDebitWithBank } from "./bank-balance";
import type { DbTx } from "./db";

/**
 * Operações de linha de despesa usadas dentro de transações (expense-db.ts e
 * recurrence-db.ts). Toda alteração de saldo segue server/bank-balance.ts.
 */

export type ExpenseUpdate = Partial<
  Pick<
    InsertExpense,
    "name" | "category" | "value" | "date" | "quantity" | "paid" | "bank" | "paymentType" | "expenseType" | "debtorId"
  >
>;

/** Campos que só o servidor grava (vínculos de parcela/recorrência). */
export type ExpenseRowPatch = ExpenseUpdate &
  Partial<
    Pick<
      InsertExpense,
      | "installmentGroupId"
      | "installmentNumber"
      | "installmentTotal"
      | "installmentEndMonth"
      | "recurrenceId"
      | "paidWithBenefit"
    >
  >;

/**
 * Cadastra a conta (por nome) se ainda não existir e devolve o id.
 * ON CONFLICT ... DO UPDATE faz o RETURNING funcionar também quando ela já existe.
 */
export async function upsertBank(tx: DbTx, userId: number, name: string): Promise<number> {
  const [row] = await tx
    .insert(banks)
    .values({ userId, name })
    .onConflictDoUpdate({ target: [banks.userId, banks.name], set: { name: sql`excluded.name` } })
    .returning({ id: banks.id });
  return row.id;
}

/**
 * Atualiza uma linha já travada (SELECT ... FOR UPDATE) do usuário. Estorna o
 * que foi descontado do saldo e reaplica com os dados novos. Uma despesa ainda
 * não aplicada só passa a descontar quando a edição muda o banco ou o tipo de
 * pagamento para débito.
 *
 * `propagated`: a linha recebe a alteração de outra (parcelas seguintes em
 * "esta e as próximas", ocorrências de uma recorrência). Parcelas e
 * ocorrências materializadas não descontam do saldo (PLANO 0.7): só
 * reaplica o que já estava descontado, nunca passa a descontar.
 */
export async function updateRowInTx(
  tx: DbTx,
  userId: number,
  old: DbExpense,
  data: ExpenseRowPatch,
  { propagated = false }: { propagated?: boolean } = {},
): Promise<void> {
  const bankId =
    data.bank === undefined ? undefined : data.bank ? await upsertBank(tx, userId, data.bank) : null;

  if (old.balanceApplied && old.bank) {
    await adjustDebitBalance(tx, userId, old.bank, toCents(old.value));
  }

  const next = { ...old, ...data };
  const paymentOrBankChanged =
    (data.bank !== undefined && data.bank !== old.bank) ||
    (data.paymentType !== undefined && data.paymentType !== old.paymentType);
  const balanceApplied =
    isDebitWithBank(next) && (old.balanceApplied || (paymentOrBankChanged && !propagated))
      ? await adjustDebitBalance(tx, userId, next.bank, -toCents(next.value))
      : false;

  await tx
    .update(expenses)
    .set({ ...data, ...(bankId !== undefined && { bankId }), balanceApplied, updatedAt: new Date() })
    .where(and(eq(expenses.id, old.id), eq(expenses.userId, userId)));
}

/** Exclui as despesas do usuário que satisfazem `where`, devolvendo ao saldo o que foi descontado. */
export async function deleteRowsInTx(tx: DbTx, userId: number, where: SQL | undefined): Promise<number> {
  const deleted = await tx
    .delete(expenses)
    .where(and(eq(expenses.userId, userId), where))
    .returning({ bank: expenses.bank, value: expenses.value, balanceApplied: expenses.balanceApplied });
  for (const row of deleted) {
    if (row.balanceApplied && row.bank) {
      await adjustDebitBalance(tx, userId, row.bank, toCents(row.value));
    }
  }
  return deleted.length;
}

/** Linhas do usuário que satisfazem `where`, travadas para atualização (ordem por id). */
export async function lockRows(tx: DbTx, userId: number, where: SQL | undefined): Promise<DbExpense[]> {
  return tx
    .select()
    .from(expenses)
    .where(and(eq(expenses.userId, userId), where))
    .orderBy(expenses.id)
    .for("update");
}
