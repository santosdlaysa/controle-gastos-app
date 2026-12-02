import { createHash } from "crypto";
import { and, count, eq, inArray, isNotNull, like, sql } from "drizzle-orm";
import {
  banks,
  expenses,
  debtors,
  incomes,
  budgets,
  categoryBudgets,
  InsertExpense,
} from "../drizzle/schema";
import { addMonths, parseQuantity } from "../shared/expense-utils";
import { fromCents, toCents } from "../shared/money";
import { todayISO } from "../shared/competence";
import { adjustDebitBalance, isDebitWithBank } from "./bank-balance";
import { getDb, type Db, type DbTx } from "./db";

type PaymentType = "debit" | "credit";

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new Error("Database not available");
  return db;
}

// ─── Expenses ─────────────────────────────────────────────────────────────────

export async function getExpensesByMonth(userId: number, month: string) {
  const db = await getDb();
  if (!db) return [];
  try {
    const rows = await db
      .select({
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
        createdAt: expenses.createdAt,
        updatedAt: expenses.updatedAt,
      })
      .from(expenses)
      .leftJoin(debtors, and(eq(expenses.debtorId, debtors.id), eq(debtors.userId, expenses.userId)))
      .where(and(eq(expenses.userId, userId), eq(expenses.month, month)));
    return rows;
  } catch {
    // Fallback: select only core columns in case new columns don't exist yet in DB
    const rows = await db.execute(
      sql`SELECT id, "userId", "clientId", name, category, value, date, month, quantity, paid, source, "createdAt", "updatedAt" FROM expenses WHERE "userId" = ${userId} AND month = ${month}`,
    );
    return (rows as any[]).map((r) => ({ ...r, bank: null, paymentType: null, debtorId: null, debtorName: null }));
  }
}

export async function getExpensesByBank(
  userId: number,
  bankName: string,
  paymentType?: PaymentType,
) {
  const db = await getDb();
  if (!db) return [];
  const conditions = [eq(expenses.userId, userId), eq(expenses.bank, bankName)];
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

type ExpenseInput = Omit<InsertExpense, "id" | "userId" | "createdAt" | "updatedAt" | "balanceApplied">;
export type ExpenseUpdate = Partial<
  Pick<InsertExpense, "name" | "category" | "value" | "date" | "quantity" | "paid" | "bank" | "paymentType" | "expenseType" | "debtorId">
>;

/** Cadastra o banco (por nome) se ainda não existir para o usuário. */
async function ensureBank(tx: DbTx, userId: number, name: string): Promise<void> {
  await tx.insert(banks).values({ userId, name }).onConflictDoNothing();
}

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

/**
 * Cria uma despesa e, se for débito em banco com saldo definido, desconta o
 * valor do saldo na mesma transação (regra em server/bank-balance.ts).
 */
export async function createExpense(userId: number, data: ExpenseInput): Promise<number> {
  const db = await requireDb();
  return db.transaction(async (tx) => {
    if (data.bank) await ensureBank(tx, userId, data.bank);
    const balanceApplied = isDebitWithBank(data)
      ? await adjustDebitBalance(tx, userId, data.bank, -toCents(data.value))
      : false;
    const result = await tx
      .insert(expenses)
      .values({ ...data, userId, balanceApplied })
      .returning({ id: expenses.id });
    return result[0].id;
  });
}

/**
 * Atualiza uma despesa do usuário. Retorna false se ela não existe (ou é de
 * outro usuário). Estorna/reaplica o efeito no saldo bancário.
 */
export async function updateExpense(userId: number, id: number, data: ExpenseUpdate): Promise<boolean> {
  const db = await requireDb();
  return db.transaction(async (tx) => {
    const [old] = await tx
      .select()
      .from(expenses)
      .where(and(eq(expenses.id, id), eq(expenses.userId, userId)))
      .for("update");
    if (!old) return false;

    if (data.bank) await ensureBank(tx, userId, data.bank);
    if (old.balanceApplied && old.bank) {
      await adjustDebitBalance(tx, userId, old.bank, toCents(old.value));
    }

    const next = { ...old, ...data };
    const paymentOrBankChanged =
      (data.bank !== undefined && data.bank !== old.bank) ||
      (data.paymentType !== undefined && data.paymentType !== old.paymentType);
    const balanceApplied =
      isDebitWithBank(next) && (old.balanceApplied || paymentOrBankChanged)
        ? await adjustDebitBalance(tx, userId, next.bank, -toCents(next.value))
        : false;

    await tx
      .update(expenses)
      .set({ ...data, balanceApplied, updatedAt: new Date() })
      .where(and(eq(expenses.id, id), eq(expenses.userId, userId)));
    return true;
  });
}

/** Exclui uma despesa do usuário, devolvendo ao saldo o que foi descontado. */
export async function deleteExpense(userId: number, id: number): Promise<boolean> {
  const db = await requireDb();
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(expenses)
      .where(and(eq(expenses.id, id), eq(expenses.userId, userId)))
      .returning({ bank: expenses.bank, value: expenses.value, balanceApplied: expenses.balanceApplied });
    if (!deleted) return false;
    if (deleted.balanceApplied && deleted.bank) {
      await adjustDebitBalance(tx, userId, deleted.bank, toCents(deleted.value));
    }
    return true;
  });
}

// ─── Parcelas ─────────────────────────────────────────────────────────────────

/**
 * Chave estável de uma parcela: a mesma compra (nome + total de parcelas +
 * mês da 1ª parcela) gera sempre a mesma chave para a parcela n, não importa
 * a partir de qual parcela a geração foi pedida. Gravada em
 * expenses.clientId, o índice único (userId, clientId) impede duplicatas
 * mesmo com requisições concorrentes.
 */
export function installmentClientId(name: string, total: number, month: string, current: number, n: number): string {
  const firstMonth = addMonths(month, -(current - 1));
  const hash = createHash("sha256")
    .update(`${name.trim().toLowerCase()}|${total}|${firstMonth}`)
    .digest("hex")
    .slice(0, 24);
  return `inst:${hash}:${n}`;
}

/** Mesmo dia do mês em outro mês (limitado ao último dia), ao meio-dia UTC. */
function sameDayIn(date: string, month: string): string {
  const [y, m] = month.split("-").map(Number);
  const parsed = new Date(date);
  const day = Number.isNaN(parsed.getTime()) ? 1 : parsed.getUTCDate();
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1, Math.min(day, lastDay), 12)).toISOString();
}

type DedupKey = { name: string; quantity?: string | null; month: string };

/** Remove itens que já existem com o mesmo nome, parcela e mês (dados antigos sem clientId). */
async function withoutLegacyDuplicates<T extends DedupKey>(db: Db, userId: number, items: T[]): Promise<T[]> {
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

/**
 * Gera as parcelas restantes (n+1 até m) de uma despesa "n/m" nos meses
 * seguintes. Idempotente: chamadas repetidas ou concorrentes não duplicam.
 * Retorna quantas parcelas foram criadas agora.
 */
export async function generateRemainingInstallments(
  userId: number,
  expenseId: number,
): Promise<{ found: boolean; created: number }> {
  const db = await requireDb();
  const [source] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.userId, userId)))
    .limit(1);
  if (!source) return { found: false, created: 0 };

  const parsed = parseQuantity(source.quantity);
  if (!parsed || parsed.installmentCurrent >= parsed.installmentTotal) return { found: true, created: 0 };
  const { installmentCurrent: current, installmentTotal: total } = parsed;

  const items: Omit<InsertExpense, "id" | "createdAt" | "updatedAt">[] = [];
  for (let n = current + 1; n <= total; n++) {
    const month = addMonths(source.month, n - current);
    items.push({
      userId,
      clientId: installmentClientId(source.name, total, source.month, current, n),
      name: source.name,
      category: source.category,
      value: source.value,
      date: sameDayIn(source.date, month),
      month,
      quantity: `${n}/${total}`,
      paid: false,
      source: "manual",
      bank: source.bank,
      paymentType: source.paymentType,
      expenseType: source.expenseType,
    });
  }

  const toInsert = await withoutLegacyDuplicates(db, userId, items);
  if (toInsert.length === 0) return { found: true, created: 0 };
  const inserted = await db.insert(expenses).values(toInsert).onConflictDoNothing().returning({ id: expenses.id });
  return { found: true, created: inserted.length };
}

/**
 * "Mandar para o próximo mês": cria uma cópia no mês seguinte com a próxima
 * parcela ("3/12" → "4/12"). Não cria se já existir. Idempotente.
 */
export async function copyExpenseToNextMonth(
  userId: number,
  expenseId: number,
): Promise<{ found: boolean; created: boolean }> {
  const db = await requireDb();
  const [source] = await db
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), eq(expenses.userId, userId)))
    .limit(1);
  if (!source) return { found: false, created: false };

  const month = addMonths(source.month, 1);
  const parsed = parseQuantity(source.quantity);
  const next = parsed && parsed.installmentCurrent < parsed.installmentTotal ? parsed.installmentCurrent + 1 : null;
  const quantity = parsed && next ? `${next}/${parsed.installmentTotal}` : source.quantity;
  const clientId = parsed && next
    ? installmentClientId(source.name, parsed.installmentTotal, source.month, parsed.installmentCurrent, next)
    : `copy:${source.id}:${month}`;

  const [item] = await withoutLegacyDuplicates(db, userId, [{
    userId,
    clientId,
    name: source.name,
    category: source.category,
    value: source.value,
    date: sameDayIn(source.date, month),
    month,
    quantity,
    paid: false,
    source: "manual" as const,
    bank: source.bank,
    paymentType: source.paymentType,
    expenseType: source.expenseType,
  }]);
  if (!item) return { found: true, created: false };
  const inserted = await db.insert(expenses).values(item).onConflictDoNothing().returning({ id: expenses.id });
  return { found: true, created: inserted.length > 0 };
}

/**
 * Inserção em lote (importação, Pluggy e versões antigas do app que geravam
 * parcelas no cliente). Não altera saldo bancário. Itens "n/m" sem clientId
 * recebem a chave estável de parcela, o que torna a operação idempotente.
 */
export async function bulkCreateExpenses(
  items: Omit<InsertExpense, "id" | "createdAt" | "updatedAt">[],
): Promise<void> {
  if (items.length === 0) return;
  const db = await requireDb();

  const keyed = items.map((item) => {
    if (item.clientId) return item;
    const parsed = parseQuantity(item.quantity);
    if (!parsed) return item;
    const n = parsed.installmentCurrent;
    return { ...item, clientId: installmentClientId(item.name, parsed.installmentTotal, item.month, n, n) };
  });

  const byUser = new Map<number, typeof keyed>();
  for (const item of keyed) byUser.set(item.userId, [...(byUser.get(item.userId) ?? []), item]);

  for (const [userId, userItems] of byUser) {
    const fresh = new Set(await withoutLegacyDuplicates(db, userId, userItems.filter((i) => i.quantity)));
    const filtered = userItems.filter((i) => !i.quantity || fresh.has(i));
    if (filtered.length === 0) continue;
    // ON CONFLICT DO NOTHING deduplica pelo índice único (userId, clientId)
    await db.insert(expenses).values(filtered).onConflictDoNothing();
  }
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
