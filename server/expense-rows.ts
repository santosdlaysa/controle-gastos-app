import { and, asc, eq, inArray, isNotNull, notInArray, sql, type SQL } from "drizzle-orm";
import { banks, debtors, expenses, type DbExpense, type InsertExpense } from "../drizzle/schema";
import { toCents } from "../shared/money";
import { adjustDebitBalance, isDebitWithBank } from "./bank-balance";
import type { Competence } from "../shared/competence";
import type { Db, DbTx } from "./db";
import { computeInvoiceMonths, type InvoiceAnchor } from "./finance/card";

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
 * Colunas devolvidas nas listas de despesas (expense.getByMonth e itens da
 * fatura em card.getInvoice). debtorName exige
 * leftJoin(debtors, and(eq(expenses.debtorId, debtors.id), eq(debtors.userId, expenses.userId))).
 */
export const expenseListColumns = {
  id: expenses.id,
  userId: expenses.userId,
  clientId: expenses.clientId,
  name: expenses.name,
  category: expenses.category,
  value: expenses.value,
  date: expenses.date,
  month: expenses.month,
  quantity: expenses.quantity,
  paid: expenses.paid,
  source: expenses.source,
  bank: expenses.bank,
  paymentType: expenses.paymentType,
  expenseType: expenses.expenseType,
  debtorId: expenses.debtorId,
  debtorName: debtors.name,
  bankId: expenses.bankId,
  installmentGroupId: expenses.installmentGroupId,
  installmentNumber: expenses.installmentNumber,
  installmentTotal: expenses.installmentTotal,
  installmentEndMonth: expenses.installmentEndMonth,
  recurrenceId: expenses.recurrenceId,
  paidWithBenefit: expenses.paidWithBenefit,
  invoiceMonth: expenses.invoiceMonth,
  createdAt: expenses.createdAt,
  updatedAt: expenses.updatedAt,
};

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
    .set({
      ...data,
      ...(bankId !== undefined && { bankId }),
      ...(paymentOrBankChanged && old.invoiceMonthOverride && { invoiceMonthOverride: null }),
      balanceApplied,
      updatedAt: new Date(),
    })
    .where(and(eq(expenses.id, old.id), eq(expenses.userId, userId)));

  // Fatura do cartão: muda com a data, a conta ou o tipo de pagamento. Data
  // alterada nesta linha vale por si; senão a parcela segue o grupo.
  const dateChanged = data.date !== undefined && data.date !== old.date;
  if (dateChanged || paymentOrBankChanged) {
    await refreshInvoiceMonths(tx, userId, [old.id], { useAnchors: !dateChanged });
  }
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

// ─── Fatura do cartão (expenses.invoiceMonth) ─────────────────────────────────

async function setInvoiceMonths(db: Db | DbTx, userId: number, changes: [number, Competence | null][]): Promise<void> {
  for (let i = 0; i < changes.length; i += 500) {
    const chunk = changes.slice(i, i + 500);
    const values = sql.join(
      chunk.map(([id, m]) => sql`(${id}::int, ${m}::varchar)`),
      sql`, `,
    );
    await db.execute(sql`
      UPDATE expenses AS e SET "invoiceMonth" = v.m
      FROM (VALUES ${values}) AS v(id, m)
      WHERE e.id = v.id AND e."userId" = ${userId}
    `);
  }
}

/**
 * Recalcula expenses.invoiceMonth das linhas `ids` do usuário (criação, edição
 * de data/conta/pagamento, parcelas geradas, ocorrências materializadas).
 * Parcelas seguem a fatura de outra parcela do mesmo grupo e cartão que já
 * tenha invoiceMonth (âncora), para que a parcela k caia na fatura da 1ª + k − 1.
 */
export async function refreshInvoiceMonths(
  db: Db | DbTx,
  userId: number,
  ids: number[],
  { useAnchors = true }: { useAnchors?: boolean } = {},
): Promise<void> {
  if (ids.length === 0) return;
  const rows = await db
    .select({
      id: expenses.id,
      date: expenses.date,
      paymentType: expenses.paymentType,
      installmentGroupId: expenses.installmentGroupId,
      installmentNumber: expenses.installmentNumber,
      bankId: expenses.bankId,
      invoiceMonth: expenses.invoiceMonth,
      invoiceMonthOverride: expenses.invoiceMonthOverride,
    })
    .from(expenses)
    .where(and(eq(expenses.userId, userId), inArray(expenses.id, ids)));
  if (rows.length === 0) return;

  const bankIds = [...new Set(rows.filter((r) => r.paymentType === "credit" && r.bankId != null).map((r) => r.bankId!))];
  const cards = bankIds.length
    ? await db
        .select({ id: banks.id, closingDay: banks.closingDay, dueDay: banks.dueDay })
        .from(banks)
        .where(and(eq(banks.userId, userId), inArray(banks.id, bankIds)))
    : [];
  const cardById = new Map(cards.map((c) => [c.id, c]));

  // Âncoras: outra parcela do grupo, no mesmo cartão, com fatura definida
  const anchors = new Map<string, InvoiceAnchor>();
  const groupIds = [...new Set(rows.map((r) => r.installmentGroupId).filter((g): g is string => !!g))];
  if (useAnchors && groupIds.length > 0) {
    const siblings = await db
      .select({
        groupId: expenses.installmentGroupId,
        number: expenses.installmentNumber,
        invoiceMonth: expenses.invoiceMonth,
        bankId: expenses.bankId,
      })
      .from(expenses)
      .where(
        and(
          eq(expenses.userId, userId),
          inArray(expenses.installmentGroupId, groupIds),
          notInArray(expenses.id, ids),
          isNotNull(expenses.invoiceMonth),
          isNotNull(expenses.installmentNumber),
          eq(expenses.paymentType, "credit"),
        ),
      )
      .orderBy(asc(expenses.installmentNumber));
    for (const s of siblings) {
      const key = `${s.bankId}|${s.groupId}`;
      if (!anchors.has(key)) anchors.set(key, { installmentNumber: s.number!, invoiceMonth: s.invoiceMonth! });
    }
  }

  const byBank = new Map<number | null, typeof rows>();
  for (const r of rows) {
    const key = r.paymentType === "credit" ? r.bankId : null;
    byBank.set(key, [...(byBank.get(key) ?? []), r]);
  }

  const changes: [number, Competence | null][] = [];
  for (const [bankId, list] of byBank) {
    const card = bankId != null ? (cardById.get(bankId) ?? null) : null;
    const bankAnchors = new Map<string, InvoiceAnchor>();
    for (const [key, a] of anchors) {
      const [b, g] = [key.slice(0, key.indexOf("|")), key.slice(key.indexOf("|") + 1)];
      if (b === String(bankId)) bankAnchors.set(g, a);
    }
    const computed = computeInvoiceMonths(list, card, bankAnchors);
    for (const r of list) {
      const next = computed.get(r.id) ?? null;
      if (next !== r.invoiceMonth) changes.push([r.id, next]);
    }
  }
  await setInvoiceMonths(db, userId, changes);
}

