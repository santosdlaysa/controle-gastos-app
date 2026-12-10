import { randomUUID } from "crypto";
import { TRPCError } from "@trpc/server";
import { onceMaterialized } from "./_core/user-data-cache";
import { and, count, eq, gte, inArray, isNotNull, isNull, like, ne, or, sql } from "drizzle-orm";
import {
  banks,
  expenses,
  debtors,
  incomes,
  budgets,
  categoryBudgets,
  type DbExpense,
  type InsertExpense,
} from "../drizzle/schema";
import { addMonths } from "../shared/expense-utils";
import { centsToDecimal, fromCents, toCents } from "../shared/money";
import { todayISO } from "../shared/competence";
import { purchaseDateOf } from "./finance/card";
import { adjustDebitBalance, isDebitWithBank } from "./bank-balance";
import { getDb, type Db, type DbTx } from "./db";
import {
  deleteRowsInTx,
  expenseListColumns,
  lockRows,
  refreshInvoiceMonths,
  updateRowInTx,
  upsertBank,
  type ExpenseRowPatch,
  type ExpenseUpdate,
} from "./expense-rows";
import {
  installmentAmounts,
  installmentPlan,
  planFromQuantity,
  type InstallmentPlan,
} from "./finance/installments";
import { ensureMonthMaterialized } from "./finance/materialize";
import {
  applyRecurrenceChanges,
  deleteRecurrenceInTx,
  endRecurrenceInTx,
  skipOccurrenceInTx,
  type RecurrenceChanges,
} from "./recurrence-db";

type PaymentType = "debit" | "credit";

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db;
}

// ─── Expenses ─────────────────────────────────────────────────────────────────

/**
 * Despesas do mês. Antes, materializa as ocorrências das recorrências do mês
 * (só até o mês seguinte ao atual; idempotente).
 */
export async function getExpensesByMonth(userId: number, month: string, today: string = todayISO(), byInvoice = false) {
  const db = await getDb();
  if (!db) return [];
  const purchaseMonth = eq(expenses.month, month);
  const visibleMonth = byInvoice
    ? or(
        and(eq(expenses.paymentType, "credit"), eq(expenses.invoiceMonth, month)),
        and(purchaseMonth, or(isNull(expenses.invoiceMonth), sql`${expenses.paymentType} IS DISTINCT FROM 'credit'`)),
      )
    : purchaseMonth;
  try {
    // Uma compra no cartão pode vencer até dois meses após o lançamento.
    const months = byInvoice ? [addMonths(month, -2), addMonths(month, -1), month] : [month];
    await Promise.all(months.map((m) => onceMaterialized(userId, today, m, () => ensureMonthMaterialized(db, userId, m, today))));
    const rows = await db
      .select(expenseListColumns)
      .from(expenses)
      .leftJoin(debtors, and(eq(expenses.debtorId, debtors.id), eq(debtors.userId, expenses.userId)))
      .where(and(eq(expenses.userId, userId), visibleMonth));
    return rows;
  } catch (error) {
    if (byInvoice) throw error;
    // Fallback: select only core columns in case new columns don't exist yet in DB
    const rows = await db.execute(
      sql`SELECT id, "userId", "clientId", name, category, value, date, month, quantity, paid, source, "createdAt", "updatedAt" FROM expenses WHERE "userId" = ${userId} AND month = ${month}`,
    );
    return (rows as any[]).map((r) => ({
      ...r,
      bank: null,
      paymentType: null,
      debtorId: null,
      debtorName: null,
      bankId: null,
      installmentGroupId: null,
      installmentNumber: null,
      installmentTotal: null,
      installmentEndMonth: null,
      recurrenceId: null,
      paidWithBenefit: false,
      invoiceMonth: null,
    }));
  }
}

/**
 * Despesas de uma conta. Com `bankId` (app novo): pelo id, e as antigas sem
 * id pelo nome da conta; `bankName` sozinho mantém o comportamento de apps antigos.
 */
export async function getExpensesByBank(
  userId: number,
  bankName: string | undefined,
  paymentType?: PaymentType,
  bankId?: number,
) {
  const db = await getDb();
  if (!db) return [];
  let byBank;
  if (bankId != null) {
    const [bank] = await db
      .select({ name: banks.name })
      .from(banks)
      .where(and(eq(banks.id, bankId), eq(banks.userId, userId)))
      .limit(1);
    if (!bank) return [];
    byBank = or(eq(expenses.bankId, bankId), and(isNull(expenses.bankId), eq(expenses.bank, bank.name)));
  } else if (bankName) {
    byBank = eq(expenses.bank, bankName);
  } else {
    return [];
  }
  // Recorrências do mês atual e do seguinte aparecem também na tela do banco
  const today = todayISO();
  for (const month of [today.slice(0, 7), addMonths(today.slice(0, 7), 1)]) {
    await onceMaterialized(userId, today, month, () => ensureMonthMaterialized(db, userId, month, today));
  }
  const conditions = [eq(expenses.userId, userId), byBank];
  if (paymentType) conditions.push(eq(expenses.paymentType, paymentType));
  return db.select().from(expenses).where(and(...conditions)).orderBy(expenses.date);
}

export async function getExpensesByYear(userId: number, year: string) {
  const db = await getDb();
  if (!db) return [];
  try {
    return await db
      .select()
      .from(expenses)
      .where(and(eq(expenses.userId, userId), like(expenses.month, `${year}-%`)));
  } catch {
    const rows = await db.execute(
      sql`SELECT id, "userId", "clientId", name, category, value, date, month, quantity, paid, source, "createdAt", "updatedAt" FROM expenses WHERE "userId" = ${userId} AND month LIKE ${year + '-%'}`,
    );
    return (rows as any[]).map((r) => ({ ...r, bank: null, paymentType: null }));
  }
}

type ExpenseInput = Omit<
  InsertExpense,
  | "id"
  | "userId"
  | "createdAt"
  | "updatedAt"
  | "balanceApplied"
  | "bankId"
  | "installmentGroupId"
  | "installmentNumber"
  | "installmentTotal"
  | "installmentEndMonth"
  | "recurrenceId"
  | "invoiceMonthOverride"
>;
export type { ExpenseUpdate };

/** Escopo de edição/exclusão de parcela ou ocorrência de recorrência. */
export type ExpenseScope = "this" | "thisAndFuture" | "all";

/** true se o devedor existe e pertence ao usuário. */
export async function debtorBelongsToUser(userId: number, debtorId: number): Promise<boolean> {
  const db = await requireDb();
  const rows = await db
    .select({ id: debtors.id })
    .from(debtors)
    .where(and(eq(debtors.id, debtorId), eq(debtors.userId, userId)))
    .limit(1);
  return rows.length > 0;
}

// ─── Parcelas: grupo estável ──────────────────────────────────────────────────

/**
 * Grupo de uma parcela "n/m" vinda sem grupo (apps antigos, importação):
 * 1. herda o grupo de outra parcela da MESMA compra (mesmo usuário, mesmo
 *    nome normalizado, mesmo total e mesmo mês da última parcela);
 * 2. senão, id determinístico (mesma fórmula do backfill em db-migrate.ts):
 *    md5(userId|nome|total|1º mês|banco) formatado como uuid. Determinístico
 *    para que requisições concorrentes da mesma compra caiam no mesmo grupo.
 */
export async function resolveInstallmentGroup(
  tx: Db | DbTx,
  userId: number,
  name: string,
  bank: string | null | undefined,
  plan: InstallmentPlan,
): Promise<string> {
  const [existing] = await tx
    .select({ groupId: expenses.installmentGroupId })
    .from(expenses)
    .where(
      and(
        eq(expenses.userId, userId),
        isNotNull(expenses.installmentGroupId),
        eq(expenses.installmentTotal, plan.total),
        eq(expenses.installmentEndMonth, plan.endMonth),
        sql`lower(trim(${expenses.name})) = lower(trim(${name}::text))`,
      ),
    )
    .orderBy(expenses.id)
    .limit(1);
  if (existing?.groupId) return existing.groupId;

  const rows = (await tx.execute(sql`
    SELECT md5(${String(userId)}::text || '|' || lower(trim(${name}::text)) || '|' || ${String(plan.total)}::text
      || '|' || ${plan.startMonth}::text || '|' || ${bank ?? ""}::text) AS h
  `)) as unknown as { h: string }[];
  const h = rows[0].h;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

export function installmentColumns(groupId: string, plan: InstallmentPlan, n: number) {
  return {
    installmentGroupId: groupId,
    installmentNumber: n,
    installmentTotal: plan.total,
    installmentEndMonth: plan.endMonth,
    quantity: `${n}/${plan.total}`,
  };
}

const NO_INSTALLMENT = {
  installmentGroupId: null,
  installmentNumber: null,
  installmentTotal: null,
  installmentEndMonth: null,
} as const;

/** Plano de parcelas de uma linha: pelas colunas do grupo ou pelo texto "n/m". */
function planOf(row: DbExpense): InstallmentPlan | null {
  if (row.installmentGroupId && row.installmentNumber && row.installmentTotal) {
    return installmentPlan(row.month, row.installmentNumber, row.installmentTotal);
  }
  return planFromQuantity(row.quantity, row.month);
}

/** Mesmo dia do mês em outro mês (limitado ao último dia), ao meio-dia UTC. */
function sameDayIn(date: string, month: string): string {
  const [y, m] = month.split("-").map(Number);
  const parsed = new Date(date);
  const day = Number.isNaN(parsed.getTime()) ? 1 : parsed.getUTCDate();
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1, Math.min(day, lastDay), 12)).toISOString();
}

/** Dia do mês de uma data ISO (null se inválida). */
function dayOf(date: string | undefined): number | null {
  if (!date) return null;
  const parsed = new Date(date);
  return Number.isNaN(parsed.getTime()) ? null : parsed.getUTCDate();
}

// ─── Criar / editar / excluir ─────────────────────────────────────────────────

export type CreateInstallments = { total: number; current: number; amountMode: "perInstallment" | "total" };

/**
 * Cria uma despesa. Se for débito em banco com saldo definido, desconta o
 * valor do saldo na mesma transação (regra em server/bank-balance.ts).
 * Com `clientId`, é idempotente: repetir devolve a já criada (`duplicate`).
 *
 * Parcelas:
 * - `installments` (app novo): cria a parcela `current` em `month` e as
 *   seguintes até `total` nos meses consecutivos, num grupo novo. Com
 *   amountMode 'total', `value` é o total e é dividido em centavos (resto na
 *   última parcela). As parcelas futuras não descontam saldo.
 * - `quantity` "n/m" (apps antigos): liga a despesa ao grupo da mesma compra
 *   (resolveInstallmentGroup). Se a parcela n desse grupo já existe (compra
 *   repetida), a despesa é gravada sem grupo; nada é perdido.
 */
export async function createExpense(
  userId: number,
  data: ExpenseInput,
  installments?: CreateInstallments,
  invoice?: { cardId: number; month: string },
): Promise<{ id: number; installmentsCreated: number; duplicate: boolean }> {
  const db = await requireDb();
  return db.transaction(async (tx) => {
    // Idempotência por clientId (índice único userId + clientId): a mesma
    // requisição repetida (toque duplo, nova tentativa) devolve a despesa já
    // criada, sem descontar o saldo de novo. A trava serializa as paralelas.
    if (data.clientId) {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(7010, ${userId})`);
      const [existing] = await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(and(eq(expenses.userId, userId), eq(expenses.clientId, data.clientId)))
        .limit(1);
      if (existing) return { id: existing.id, installmentsCreated: 0, duplicate: true };
    }

    let bank = data.bank ?? null;
    let bankId: number | null = null;
    let paymentType = data.paymentType ?? null;
    if (invoice) {
      const purchaseDate = purchaseDateOf(data.date);
      if (!purchaseDate || invoice.month < purchaseDate.slice(0, 7) || paymentType === "debit") {
        throw new TRPCError({ code: "BAD_REQUEST", message: "A fatura precisa ser de crédito e não pode ser anterior à compra." });
      }
      const [card] = await tx
        .select({ id: banks.id, name: banks.name })
        .from(banks)
        .where(and(eq(banks.id, invoice.cardId), eq(banks.userId, userId), or(eq(banks.isCredit, true), isNotNull(banks.creditLimit))))
        .for("share");
      if (!card) throw new TRPCError({ code: "BAD_REQUEST", message: "O cartão da fatura não está mais cadastrado." });
      bank = card.name;
      bankId = card.id;
      paymentType = "credit";
    } else if (bank) {
      bankId = await upsertBank(tx, userId, bank);
    }

    let plan: InstallmentPlan | null = null;
    let groupId: string | null = null;
    let amounts: number[] | null = null;
    if (installments) {
      plan = installmentPlan(data.month, installments.current, installments.total);
      groupId = randomUUID();
      amounts = installmentAmounts(toCents(data.value), plan.total, installments.amountMode);
    } else {
      plan = planFromQuantity(data.quantity, data.month);
      if (plan) groupId = await resolveInstallmentGroup(tx, userId, data.name, data.bank, plan);
    }

    const value = amounts && plan ? centsToDecimal(amounts[plan.current - 1]) : data.value;
    const payment = { bank, paymentType };
    const balanceApplied = isDebitWithBank(payment)
      ? await adjustDebitBalance(tx, userId, payment.bank, -toCents(value))
      : false;
    const row = { ...data, ...payment, value, userId, bankId, balanceApplied, invoiceMonthOverride: invoice?.month };

    let id: number | undefined;
    if (plan && groupId) {
      const [inserted] = await tx
        .insert(expenses)
        .values({ ...row, ...installmentColumns(groupId, plan, plan.current) })
        .onConflictDoNothing()
        .returning({ id: expenses.id });
      id = inserted?.id;
    }
    if (id === undefined) {
      const [inserted] = await tx.insert(expenses).values(row).returning({ id: expenses.id });
      id = inserted.id;
    }

    let installmentsCreated = 0;
    const createdIds: number[] = [];
    if (installments && plan && groupId && amounts) {
      const future = [];
      for (let n = plan.current + 1; n <= plan.total; n++) {
        const month = addMonths(data.month, n - plan.current);
        future.push({
          userId,
          name: data.name,
          category: data.category,
          value: centsToDecimal(amounts[n - 1]),
          date: sameDayIn(data.date, month),
          month,
          paid: false,
          source: data.source ?? "manual",
          bank,
          bankId,
          paymentType,
          invoiceMonthOverride: invoice ? addMonths(invoice.month, n - plan.current) : undefined,
          expenseType: data.expenseType ?? null,
          debtorId: data.debtorId ?? null,
          ...installmentColumns(groupId, plan, n),
        });
      }
      if (future.length > 0) {
        const inserted = await tx.insert(expenses).values(future).onConflictDoNothing().returning({ id: expenses.id });
        installmentsCreated = inserted.length;
        createdIds.push(...inserted.map((r) => r.id));
      }
    }
    createdIds.unshift(id);
    await refreshInvoiceMonths(tx, userId, createdIds);
    return { id, installmentsCreated, duplicate: false };
  });
}

/** Colunas de parcela para uma linha cujo texto "n/m" mudou na edição. */
async function installmentPatchForQuantity(
  tx: DbTx,
  userId: number,
  old: DbExpense,
  quantity: string | null,
): Promise<ExpenseRowPatch> {
  const plan = planFromQuantity(quantity, old.month);
  if (!plan) return NO_INSTALLMENT;
  if (old.installmentGroupId && old.installmentNumber === plan.current && old.installmentTotal === plan.total) {
    return {};
  }
  const groupId = await resolveInstallmentGroup(tx, userId, old.name, old.bank, plan);
  const [taken] = await tx
    .select({ id: expenses.id })
    .from(expenses)
    .where(
      and(
        eq(expenses.installmentGroupId, groupId),
        eq(expenses.installmentNumber, plan.current),
        ne(expenses.id, old.id),
      ),
    )
    .limit(1);
  if (taken) return NO_INSTALLMENT;
  const { quantity: _q, ...cols } = installmentColumns(groupId, plan, plan.current);
  return cols;
}

/** Alterações de uma ocorrência → alterações da regra de recorrência. */
async function recurrenceChangesFrom(tx: DbTx, userId: number, data: ExpenseUpdate): Promise<RecurrenceChanges> {
  const changes: RecurrenceChanges = {};
  if (data.name !== undefined) changes.name = data.name;
  if (data.category !== undefined) changes.category = data.category;
  if (data.value !== undefined) changes.amountCents = toCents(data.value);
  if (data.paymentType !== undefined) changes.paymentType = data.paymentType;
  if (data.expenseType != null) changes.expenseType = data.expenseType;
  const day = dayOf(data.date);
  if (day != null) changes.dayOfMonth = day;
  if (data.bank !== undefined) changes.bankId = data.bank ? await upsertBank(tx, userId, data.bank) : null;
  return changes;
}

/**
 * Atualiza uma despesa do usuário. Retorna false se ela não existe (ou é de
 * outro usuário). Estorna/reaplica o efeito no saldo bancário.
 *
 * Escopo 'thisAndFuture':
 * - parcela: aplica nome, categoria, valor, conta, pagamento, natureza e
 *   devedor a todas as parcelas do grupo a partir desta (a data e o "pago"
 *   só nesta);
 * - ocorrência de recorrência: divide a regra a partir deste mês
 *   (applyRecurrenceChanges) e aplica os dados a esta ocorrência;
 * - avulsa: igual a 'this'.
 */
export async function updateExpense(
  userId: number,
  id: number,
  data: ExpenseUpdate,
  scope: Exclude<ExpenseScope, "all"> = "this",
): Promise<boolean> {
  const db = await requireDb();
  return db.transaction(async (tx) => {
    const [old] = await lockRows(tx, userId, eq(expenses.id, id));
    if (!old) return false;

    if (scope === "thisAndFuture" && old.installmentGroupId && old.installmentNumber) {
      const { quantity: _q, ...own } = data;
      const { date: _d, paid: _p, ...shared } = own;
      const rows = await lockRows(
        tx,
        userId,
        and(eq(expenses.installmentGroupId, old.installmentGroupId), gte(expenses.installmentNumber, old.installmentNumber)),
      );
      for (const row of rows) {
        if (row.id === old.id) await updateRowInTx(tx, userId, row, own);
        else await updateRowInTx(tx, userId, row, shared, { propagated: true });
      }
      return true;
    }

    if (scope === "thisAndFuture" && old.recurrenceId != null) {
      const changes = await recurrenceChangesFrom(tx, userId, data);
      await applyRecurrenceChanges(tx, userId, old.recurrenceId, old.month, changes);
      const [current] = await lockRows(tx, userId, eq(expenses.id, id));
      if (current) await updateRowInTx(tx, userId, current, data);
      return true;
    }

    const patch: ExpenseRowPatch = { ...data };
    if (data.quantity !== undefined && data.quantity !== old.quantity) {
      Object.assign(patch, await installmentPatchForQuantity(tx, userId, old, data.quantity));
    }
    await updateRowInTx(tx, userId, old, patch);
    return true;
  });
}

/**
 * Exclui uma despesa do usuário, devolvendo ao saldo o que foi descontado.
 * - parcela: 'thisAndFuture' exclui esta e as seguintes do grupo; 'all', o grupo;
 * - recorrência: 'this' grava o mês como pulado (não volta a ser
 *   materializado); 'thisAndFuture' termina a regra no mês anterior e exclui
 *   as ocorrências não pagas seguintes; 'all' exclui a regra e as não pagas
 *   (as pagas ficam). A ocorrência escolhida é sempre excluída;
 * - avulsa: o escopo é ignorado.
 */
export async function deleteExpense(userId: number, id: number, scope: ExpenseScope = "this"): Promise<boolean> {
  const db = await requireDb();
  return db.transaction(async (tx) => {
    const [old] = await lockRows(tx, userId, eq(expenses.id, id));
    if (!old) return false;

    if (old.installmentGroupId && old.installmentNumber && scope !== "this") {
      const inGroup = eq(expenses.installmentGroupId, old.installmentGroupId);
      await deleteRowsInTx(
        tx,
        userId,
        scope === "all" ? inGroup : and(inGroup, gte(expenses.installmentNumber, old.installmentNumber)),
      );
      return true;
    }

    if (old.recurrenceId != null) {
      if (scope === "this") await skipOccurrenceInTx(tx, userId, old.recurrenceId, old.month);
      else if (scope === "thisAndFuture") await endRecurrenceInTx(tx, userId, old.recurrenceId, old.month);
      else await deleteRecurrenceInTx(tx, userId, old.recurrenceId, false);
    }
    await deleteRowsInTx(tx, userId, eq(expenses.id, id));
    return true;
  });
}

// ─── Gerar parcelas / mandar para o próximo mês ──────────────────────────────

type DedupKey = { name: string; quantity?: string | null; month: string };

/**
 * Remove itens que já existem com o mesmo nome, parcela e mês (proteção para
 * parcelas antigas que ficaram em outro grupo, ex.: banco diferente).
 */
async function withoutLegacyDuplicates<T extends DedupKey>(db: Db | DbTx, userId: number, items: T[]): Promise<T[]> {
  if (items.length === 0) return items;
  const existing = await db
    .select({ name: expenses.name, quantity: expenses.quantity, month: expenses.month })
    .from(expenses)
    .where(
      and(
        eq(expenses.userId, userId),
        inArray(expenses.month, [...new Set(items.map((i) => i.month))]),
        inArray(expenses.name, [...new Set(items.map((i) => i.name))]),
      ),
    );
  const key = (i: DedupKey) => JSON.stringify([i.name, i.quantity ?? null, i.month]);
  const taken = new Set(existing.map(key));
  return items.filter((i) => !taken.has(key(i)));
}

/** Linha de uma parcela futura copiada de `source`. */
function installmentCopy(source: DbExpense, groupId: string, plan: InstallmentPlan, n: number) {
  const month = addMonths(plan.startMonth, n - 1);
  return {
    userId: source.userId,
    name: source.name,
    category: source.category,
    value: source.value,
    date: sameDayIn(source.date, month),
    month,
    paid: false,
    source: "manual" as const,
    bank: source.bank,
    bankId: source.bankId,
    paymentType: source.paymentType,
    expenseType: source.expenseType,
    debtorId: source.debtorId,
    ...installmentColumns(groupId, plan, n),
  };
}

/**
 * Grupo a usar nas parcelas seguintes de `source`. Uma parcela antiga sem
 * grupo passa a ter um (se o número estiver livre no grupo da compra).
 */
async function ensureSourceGroup(tx: DbTx, source: DbExpense, plan: InstallmentPlan): Promise<string> {
  if (source.installmentGroupId) return source.installmentGroupId;
  const patch = await installmentPatchForQuantity(tx, source.userId, { ...source, quantity: null }, source.quantity);
  if (patch.installmentGroupId) {
    await tx.update(expenses).set(patch).where(eq(expenses.id, source.id));
    return patch.installmentGroupId;
  }
  return resolveInstallmentGroup(tx, source.userId, source.name, source.bank, plan);
}

/** Linha do usuário (sem trava). */
async function findRow(tx: DbTx, userId: number, id: number): Promise<DbExpense | undefined> {
  const [row] = await tx
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, id), eq(expenses.userId, userId)))
    .limit(1);
  return row;
}

/**
 * Gera as parcelas restantes (n+1 até m) de uma parcela nos meses seguintes.
 * Idempotente: o índice único (installmentGroupId, installmentNumber) com
 * ON CONFLICT DO NOTHING impede duplicatas mesmo com requisições concorrentes.
 * Retorna quantas parcelas foram criadas agora.
 */
export async function generateRemainingInstallments(
  userId: number,
  expenseId: number,
): Promise<{ found: boolean; created: number }> {
  const db = await requireDb();
  return db.transaction(async (tx) => {
    const source = await findRow(tx, userId, expenseId);
    if (!source) return { found: false, created: 0 };

    const plan = planOf(source);
    if (!plan || plan.current >= plan.total) return { found: true, created: 0 };
    const groupId = await ensureSourceGroup(tx, source, plan);

    const items = [];
    for (let n = plan.current + 1; n <= plan.total; n++) items.push(installmentCopy(source, groupId, plan, n));
    const toInsert = await withoutLegacyDuplicates(tx, userId, items);
    if (toInsert.length === 0) return { found: true, created: 0 };
    const inserted = await tx.insert(expenses).values(toInsert).onConflictDoNothing().returning({ id: expenses.id });
    await refreshInvoiceMonths(tx, userId, [source.id, ...inserted.map((r) => r.id)]);
    return { found: true, created: inserted.length };
  });
}

/**
 * "Mandar para o próximo mês": cria uma cópia no mês seguinte. Parcela: a
 * próxima do grupo ("3/12" → "4/12"); avulsa: cópia simples. Não cria se já
 * existir. Idempotente.
 */
export async function copyExpenseToNextMonth(
  userId: number,
  expenseId: number,
): Promise<{ found: boolean; created: boolean }> {
  const db = await requireDb();
  return db.transaction(async (tx) => {
    const source = await findRow(tx, userId, expenseId);
    if (!source) return { found: false, created: false };

    const month = addMonths(source.month, 1);
    const plan = planOf(source);
    const item =
      plan && plan.current < plan.total
        ? installmentCopy(source, await ensureSourceGroup(tx, source, plan), plan, plan.current + 1)
        : {
            userId,
            clientId: `copy:${source.id}:${month}`,
            name: source.name,
            category: source.category,
            value: source.value,
            date: sameDayIn(source.date, month),
            month,
            quantity: source.quantity,
            paid: false,
            source: "manual" as const,
            bank: source.bank,
            bankId: source.bankId,
            paymentType: source.paymentType,
            expenseType: source.expenseType,
          };

    const [fresh] = await withoutLegacyDuplicates(tx, userId, [item]);
    if (!fresh) return { found: true, created: false };
    const inserted = await tx.insert(expenses).values(fresh).onConflictDoNothing().returning({ id: expenses.id });
    await refreshInvoiceMonths(tx, userId, inserted.map((r) => r.id));
    return { found: true, created: inserted.length > 0 };
  });
}

/**
 * Inserção em lote (importação, Pluggy e versões antigas do app que geravam
 * parcelas no cliente). Não altera saldo bancário. Itens "n/m" sem clientId
 * entram no grupo da compra (resolveInstallmentGroup), o que torna a
 * operação idempotente pelo índice (installmentGroupId, installmentNumber).
 */
export async function bulkCreateExpenses(userId: number, items: ExpenseInput[]): Promise<void> {
  if (items.length === 0) return;
  const db = await requireDb();
  await db.transaction(async (tx) => {
    const bankIds = new Map<string, number>();
    for (const name of new Set(items.map((i) => i.bank).filter((b): b is string => !!b))) {
      bankIds.set(name, await upsertBank(tx, userId, name));
    }

    const rows = [];
    for (const item of items) {
      const row = { ...item, userId, bankId: item.bank ? (bankIds.get(item.bank) ?? null) : null };
      const plan = item.clientId ? null : planFromQuantity(item.quantity, item.month);
      if (!plan) {
        rows.push(row);
        continue;
      }
      const groupId = await resolveInstallmentGroup(tx, userId, item.name, item.bank, plan);
      rows.push({ ...row, ...installmentColumns(groupId, plan, plan.current) });
    }

    const fresh = new Set(await withoutLegacyDuplicates(tx, userId, rows.filter((r) => r.quantity)));
    const filtered = rows.filter((r) => !r.quantity || fresh.has(r));
    if (filtered.length === 0) return;
    // ON CONFLICT DO NOTHING: índices (userId, clientId) e (grupo, nº da parcela)
    const inserted = await tx.insert(expenses).values(filtered).onConflictDoNothing().returning({ id: expenses.id });
    await refreshInvoiceMonths(tx, userId, inserted.map((r) => r.id));
  });
}

// ─── Incomes ──────────────────────────────────────────────────────────────────

export async function getIncome(userId: number) {
  const db = await getDb();
  if (!db) return null;
  const result = await db
    .select()
    .from(incomes)
    .where(eq(incomes.userId, userId))
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

/**
 * Grava salário/vale/outros (income.update e migração). Quando o líquido
 * (salary) muda, netReferenceMonth passa a ser o mês atual: é a competência
 * em que o líquido informado já reflete os descontos em folha ativos.
 */
export async function upsertIncome(
  userId: number,
  data: { salary: string; vale: string; other: string },
  currentMonth: string = todayISO().slice(0, 7),
): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .insert(incomes)
    .values({ userId, ...data, netReferenceMonth: currentMonth })
    .onConflictDoUpdate({
      target: incomes.userId,
      set: {
        ...data,
        netReferenceMonth: sql`CASE WHEN ${incomes.salary} IS DISTINCT FROM excluded.salary
          OR ${incomes.netReferenceMonth} IS NULL THEN ${currentMonth} ELSE ${incomes.netReferenceMonth} END`,
        updatedAt: new Date(),
      },
    });
}

// ─── Budgets ──────────────────────────────────────────────────────────────────

export async function getBudget(userId: number, month: string) {
  const db = await getDb();
  if (!db) return null;
  const result = await db
    .select()
    .from(budgets)
    .where(and(eq(budgets.userId, userId), eq(budgets.month, month)))
    .limit(1);
  return result.length > 0 ? result[0] : null;
}

export async function upsertBudget(
  userId: number,
  month: string,
  totalBudget: string,
): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .insert(budgets)
    .values({ userId, month, totalBudget })
    .onConflictDoUpdate({
      target: [budgets.userId, budgets.month],
      set: { totalBudget, updatedAt: new Date() },
    });
}

export async function upsertIncomeOverride(
  userId: number,
  month: string,
  incomeOverride: string | null,
): Promise<void> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  await db
    .insert(budgets)
    .values({ userId, month, incomeOverride })
    .onConflictDoUpdate({
      target: [budgets.userId, budgets.month],
      set: { incomeOverride, updatedAt: new Date() },
    });
}

export async function getCategoryBudgets(userId: number, month: string) {
  const db = await getDb();
  if (!db) return [];
  return db
    .select()
    .from(categoryBudgets)
    .where(and(eq(categoryBudgets.userId, userId), eq(categoryBudgets.month, month)));
}

export async function upsertCategoryBudgets(
  userId: number,
  month: string,
  items: Array<{ category: string; amount: string }>,
): Promise<void> {
  const db = await requireDb();
  // Delete + re-insert, atômico para não deixar o mês sem orçamento em caso de erro
  await db.transaction(async (tx) => {
    await tx
      .delete(categoryBudgets)
      .where(and(eq(categoryBudgets.userId, userId), eq(categoryBudgets.month, month)));
    if (items.length > 0) {
      await tx.insert(categoryBudgets).values(
        items.map((i) => ({ userId, month, category: i.category, amount: i.amount })),
      );
    }
  });
}

// ─── History ──────────────────────────────────────────────────────────────────

type MonthSummary = {
  month: string;
  totalExpenses: number;
  /** Renda específica do mês (budgets.incomeOverride), se definida */
  incomeOverride: number | null;
  /** Renda considerada: override do mês ou renda base (salário + vale + outros) */
  totalIncome: number;
  balance: number;
};

/**
 * Resumo mensal do histórico. Cálculo em centavos inteiros; a renda do mês
 * usa o override (budgets.incomeOverride) quando existir.
 */
export async function getMonthlyHistory(userId: number): Promise<{ baseIncome: number; months: MonthSummary[] }> {
  const db = await getDb();
  if (!db) return { baseIncome: 0, months: [] };

  const [totals, overrides, income] = await Promise.all([
    db
      .select({ month: expenses.month, totalExpenses: sql<string>`SUM(${expenses.value})` })
      .from(expenses)
      .where(eq(expenses.userId, userId))
      .groupBy(expenses.month)
      .orderBy(expenses.month),
    db
      .select({ month: budgets.month, incomeOverride: budgets.incomeOverride })
      .from(budgets)
      .where(and(eq(budgets.userId, userId), isNotNull(budgets.incomeOverride))),
    getIncome(userId),
  ]);

  const baseIncomeCents = income
    ? toCents(income.salary) + toCents(income.vale) + toCents(income.other)
    : 0;
  const overrideByMonth = new Map(overrides.map((o) => [o.month, toCents(o.incomeOverride)]));

  const months = totals.map((row) => {
    const expensesCents = toCents(row.totalExpenses);
    const overrideCents = overrideByMonth.get(row.month);
    const incomeCents = overrideCents ?? baseIncomeCents;
    return {
      month: row.month,
      totalExpenses: fromCents(expensesCents),
      incomeOverride: overrideCents != null ? fromCents(overrideCents) : null,
      totalIncome: fromCents(incomeCents),
      balance: fromCents(incomeCents - expensesCents),
    };
  });
  return { baseIncome: fromCents(baseIncomeCents), months };
}

export async function countExpenses(userId: number): Promise<number> {
  const db = await getDb();
  if (!db) return 0;
  const result = await db
    .select({ total: count() })
    .from(expenses)
    .where(eq(expenses.userId, userId));
  return result[0]?.total ?? 0;
}
