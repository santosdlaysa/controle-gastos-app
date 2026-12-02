import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import {
  banks,
  cardCredits,
  creditCardInvoices,
  creditCardPayments,
  debtors,
  expenseRecurrences,
  expenseRecurrenceSkips,
  expenses,
  type CardCreditKind,
} from "../drizzle/schema";
import { monthRange, type Competence } from "../shared/competence";
import { centsToDecimal, toCents } from "../shared/money";
import { adjustDebitBalanceById } from "./bank-balance";
import type { Db, DbTx } from "./db";
import { expenseListColumns, refreshInvoiceMonths } from "./expense-rows";
import {
  availableLimit,
  cycleDates,
  invoiceStatus,
  type CardCycle,
  type InvoiceStatus,
} from "./finance/card";
import { toRecurrence } from "./finance/loader";
import { recurrenceForecast } from "./finance/materialize";
import type { Cents } from "./finance/types";

/**
 * Cartões de crédito e faturas (docs/PLANO-EVOLUCAO.md, Fase 4).
 *
 * - Fatura = despesas de crédito do cartão com coalesce("invoiceMonth", month)
 *   = competência + card_credits da competência. O total é sempre calculado.
 * - Despesa do cartão = bankId do cartão, ou (legado) bankId nulo e o texto
 *   `bank` igual ao nome do cartão.
 * - Pagamento de fatura não cria despesa: grava credit_card_payments e, se
 *   houver conta de pagamento, desconta o saldo dela (server/bank-balance.ts).
 */

type Executor = Db | DbTx;

export type Card = CardCycle & {
  id: number;
  name: string;
  isCredit: boolean;
  creditLimit: string | null;
};

const notFound = (message = "Cartão não encontrado") => new TRPCError({ code: "NOT_FOUND", message });

/** Cartão (conta) do usuário; NOT_FOUND se não existir ou for de outro usuário. */
export async function loadCard(db: Executor, userId: number, bankId: number): Promise<Card> {
  const [card] = await db
    .select({
      id: banks.id,
      name: banks.name,
      isCredit: banks.isCredit,
      creditLimit: banks.creditLimit,
      closingDay: banks.closingDay,
      dueDay: banks.dueDay,
    })
    .from(banks)
    .where(and(eq(banks.id, bankId), eq(banks.userId, userId)))
    .limit(1);
  if (!card) throw notFound();
  return card;
}

/** Competência da fatura de cada despesa (legado sem invoiceMonth = mês da despesa). */
export const invoiceMonthOf = sql<string>`coalesce(${expenses.invoiceMonth}, ${expenses.month})`;

/** Despesas de crédito do cartão (pelo id, ou pelo nome quando o id é nulo). */
export function cardExpensesWhere(userId: number, card: Pick<Card, "id" | "name">): SQL {
  return and(
    eq(expenses.userId, userId),
    eq(expenses.paymentType, "credit"),
    or(eq(expenses.bankId, card.id), and(isNull(expenses.bankId), eq(expenses.bank, card.name))),
  )!;
}

// ─── invoiceMonth ─────────────────────────────────────────────────────────────

/**
 * Depois de mudar o fechamento/vencimento: recalcula as compras do cartão
 * ainda não pagas a partir de `fromMonth` (as de faturas passadas ficam onde
 * estão). Itens importados de PDF mantêm a fatura do arquivo.
 */
export async function refreshCardInvoiceMonths(tx: DbTx, userId: number, bankId: number, fromMonth: Competence): Promise<void> {
  const rows = await tx
    .select({ id: expenses.id })
    .from(expenses)
    .where(
      and(
        eq(expenses.userId, userId),
        eq(expenses.bankId, bankId),
        eq(expenses.paymentType, "credit"),
        sql`${expenses.paid} IS NOT TRUE`,
        sql`${expenses.source} IS DISTINCT FROM 'import'`,
        gte(expenses.month, fromMonth),
      ),
    );
  await refreshInvoiceMonths(tx, userId, rows.map((r) => r.id), { useAnchors: false });
}

// ─── Totais ───────────────────────────────────────────────────────────────────

export type InvoiceTotals = { purchasesCents: Cents; creditsCents: Cents; paidCents: Cents };

const emptyTotals = (): InvoiceTotals => ({ purchasesCents: 0, creditsCents: 0, paidCents: 0 });

/** Compras, créditos e pagamentos do cartão por competência (todas, ou só `competences`). */
export async function invoiceTotalsByCompetence(
  db: Executor,
  userId: number,
  card: Pick<Card, "id" | "name">,
  competences?: Competence[],
): Promise<Map<Competence, InvoiceTotals>> {
  const only = competences && competences.length > 0 ? competences : null;
  const [purchases, credits, payments] = await Promise.all([
    db
      .select({ competence: invoiceMonthOf, total: sql<string>`sum(${expenses.value})` })
      .from(expenses)
      .where(and(cardExpensesWhere(userId, card), only ? inArray(invoiceMonthOf, only) : undefined))
      .groupBy(invoiceMonthOf),
    db
      .select({ competence: cardCredits.competence, total: sql<string>`sum(${cardCredits.amount})` })
      .from(cardCredits)
      .where(
        and(
          eq(cardCredits.userId, userId),
          eq(cardCredits.bankId, card.id),
          only ? inArray(cardCredits.competence, only) : undefined,
        ),
      )
      .groupBy(cardCredits.competence),
    db
      .select({ competence: creditCardInvoices.competence, total: sql<string>`sum(${creditCardPayments.amount})` })
      .from(creditCardPayments)
      .innerJoin(
        creditCardInvoices,
        and(eq(creditCardInvoices.id, creditCardPayments.invoiceId), eq(creditCardInvoices.userId, creditCardPayments.userId)),
      )
      .where(
        and(
          eq(creditCardPayments.userId, userId),
          eq(creditCardInvoices.bankId, card.id),
          only ? inArray(creditCardInvoices.competence, only) : undefined,
        ),
      )
      .groupBy(creditCardInvoices.competence),
  ]);
  const out = new Map<Competence, InvoiceTotals>();
  const at = (c: Competence) => {
    if (!out.has(c)) out.set(c, emptyTotals());
    return out.get(c)!;
  };
  for (const r of purchases) at(r.competence).purchasesCents += toCents(r.total);
  for (const r of credits) at(r.competence).creditsCents += toCents(r.total);
  for (const r of payments) at(r.competence).paidCents += toCents(r.total);
  return out;
}

export type InvoiceSummary = {
  competence: Competence;
  purchasesCents: Cents;
  creditsCents: Cents;
  totalCents: Cents;
  paidCents: Cents;
  remainingCents: Cents;
  status: InvoiceStatus;
  closingDate: string;
  dueDate: string | null;
};

export function summarize(card: CardCycle, c: Competence, t: InvoiceTotals, today: string): InvoiceSummary {
  const totalCents = t.purchasesCents + t.creditsCents;
  const { closingDate, dueDate } = cycleDates(c, card);
  return {
    competence: c,
    purchasesCents: t.purchasesCents,
    creditsCents: t.creditsCents,
    totalCents,
    paidCents: t.paidCents,
    remainingCents: Math.max(0, totalCents - t.paidCents),
    status: invoiceStatus(totalCents, t.paidCents, closingDate, today),
    closingDate,
    dueDate,
  };
}

/** Limite disponível do cartão (null se o limite não foi informado). */
export async function cardAvailableLimit(db: Executor, userId: number, card: Card, today: string): Promise<Cents | null> {
  if (card.creditLimit == null) return null;
  const totals = await invoiceTotalsByCompetence(db, userId, card);
  const invoices = [...totals].map(([competence, t]) => ({
    competence,
    totalCents: t.purchasesCents + t.creditsCents,
    paidCents: t.paidCents,
  }));
  return availableLimit(toCents(card.creditLimit), invoices, today.slice(0, 7));
}

// ─── Leituras ─────────────────────────────────────────────────────────────────

/** Resumo da fatura `month` de cada cartão do usuário (contas marcadas como crédito ou com limite). */
export async function getCardSummaries(db: Db, userId: number, month: Competence, today: string) {
  const cards = await db
    .select({
      id: banks.id,
      name: banks.name,
      isCredit: banks.isCredit,
      creditLimit: banks.creditLimit,
      closingDay: banks.closingDay,
      dueDay: banks.dueDay,
    })
    .from(banks)
    .where(and(eq(banks.userId, userId), or(eq(banks.isCredit, true), isNotNull(banks.creditLimit))))
    .orderBy(asc(banks.position), asc(banks.name));
  return Promise.all(
    cards.map(async (card) => {
      const totals = await invoiceTotalsByCompetence(db, userId, card, [month]);
      return {
        bankId: card.id,
        name: card.name,
        closingDay: card.closingDay,
        dueDay: card.dueDay,
        creditLimitCents: card.creditLimit == null ? null : toCents(card.creditLimit),
        availableLimitCents: await cardAvailableLimit(db, userId, card, today),
        invoice: summarize(card, month, totals.get(month) ?? emptyTotals(), today),
      };
    }),
  );
}

/** Faturas de `from` em diante (`count` competências), com previsão das recorrências ainda não lançadas. */
export async function listInvoices(db: Db, userId: number, bankId: number, from: Competence, count: number, today: string) {
  const card = await loadCard(db, userId, bankId);
  const competences = monthRange(from, count);
  const totals = await invoiceTotalsByCompetence(db, userId, card, competences);

  const rules = (
    await db
      .select()
      .from(expenseRecurrences)
      .where(
        and(
          eq(expenseRecurrences.userId, userId),
          eq(expenseRecurrences.bankId, card.id),
          eq(expenseRecurrences.paymentType, "credit"),
          eq(expenseRecurrences.active, true),
        ),
      )
  ).map(toRecurrence);
  let forecast = new Map<Competence, Cents>();
  if (rules.length > 0) {
    const ruleIds = rules.map((r) => r.id);
    const [materialized, skips] = await Promise.all([
      db
        .select({ recurrenceId: expenses.recurrenceId, month: expenses.month })
        .from(expenses)
        .where(and(eq(expenses.userId, userId), inArray(expenses.recurrenceId, ruleIds))),
      db
        .select({ recurrenceId: expenseRecurrenceSkips.recurrenceId, month: expenseRecurrenceSkips.month })
        .from(expenseRecurrenceSkips)
        .where(inArray(expenseRecurrenceSkips.recurrenceId, ruleIds)),
    ]);
    forecast = recurrenceForecast(
      rules,
      card,
      competences,
      new Set(materialized.map((r) => `${r.recurrenceId}|${r.month}`)),
      new Set(skips.map((r) => `${r.recurrenceId}|${r.month}`)),
    );
  }

  return competences.map((c) => ({
    ...summarize(card, c, totals.get(c) ?? emptyTotals(), today),
    forecastCents: forecast.get(c) ?? 0,
  }));
}

/** Fatura completa: itens, estornos/créditos, pagamentos, datas e status. */
export async function getInvoice(db: Db, userId: number, bankId: number, competence: Competence, today: string) {
  const card = await loadCard(db, userId, bankId);
  const [items, credits, payments, totals] = await Promise.all([
    db
      .select(expenseListColumns)
      .from(expenses)
      .leftJoin(debtors, and(eq(expenses.debtorId, debtors.id), eq(debtors.userId, expenses.userId)))
      .where(and(cardExpensesWhere(userId, card), eq(invoiceMonthOf, competence)))
      .orderBy(desc(expenses.date), desc(expenses.id)),
    db
      .select({
        id: cardCredits.id,
        kind: cardCredits.kind,
        amount: cardCredits.amount,
        description: cardCredits.description,
        relatedExpenseId: cardCredits.relatedExpenseId,
        createdAt: cardCredits.createdAt,
      })
      .from(cardCredits)
      .where(and(eq(cardCredits.userId, userId), eq(cardCredits.bankId, card.id), eq(cardCredits.competence, competence)))
      .orderBy(asc(cardCredits.id)),
    db
      .select({
        id: creditCardPayments.id,
        amount: creditCardPayments.amount,
        paymentBankId: creditCardPayments.paymentBankId,
        paymentBankName: banks.name,
        paidAt: creditCardPayments.paidAt,
      })
      .from(creditCardPayments)
      .innerJoin(
        creditCardInvoices,
        and(eq(creditCardInvoices.id, creditCardPayments.invoiceId), eq(creditCardInvoices.userId, creditCardPayments.userId)),
      )
      .leftJoin(banks, and(eq(banks.id, creditCardPayments.paymentBankId), eq(banks.userId, creditCardPayments.userId)))
      .where(
        and(
          eq(creditCardPayments.userId, userId),
          eq(creditCardInvoices.bankId, card.id),
          eq(creditCardInvoices.competence, competence),
        ),
      )
      .orderBy(asc(creditCardPayments.paidAt), asc(creditCardPayments.id)),
    invoiceTotalsByCompetence(db, userId, card, [competence]),
  ]);

  return {
    card: {
      id: card.id,
      name: card.name,
      closingDay: card.closingDay,
      dueDay: card.dueDay,
      creditLimitCents: card.creditLimit == null ? null : toCents(card.creditLimit),
      availableLimitCents: await cardAvailableLimit(db, userId, card, today),
    },
    ...summarize(card, competence, totals.get(competence) ?? emptyTotals(), today),
    items,
    credits: credits.map(({ amount, ...c }) => ({ ...c, amountCents: toCents(amount) })),
    payments: payments.map(({ amount, ...p }) => ({ ...p, amountCents: toCents(amount) })),
  };
}

// ─── Escritas ─────────────────────────────────────────────────────────────────

/** Linha da fatura (criada sob demanda), travada para atualização. */
async function ensureInvoiceLocked(tx: DbTx, userId: number, card: Card, competence: Competence) {
  const { closingDate, dueDate } = cycleDates(competence, card);
  await tx
    .insert(creditCardInvoices)
    .values({ userId, bankId: card.id, competence, closingDate, dueDate })
    .onConflictDoNothing();
  const [invoice] = await tx
    .select()
    .from(creditCardInvoices)
    .where(
      and(
        eq(creditCardInvoices.userId, userId),
        eq(creditCardInvoices.bankId, card.id),
        eq(creditCardInvoices.competence, competence),
      ),
    )
    .for("update");
  return invoice;
}

/**
 * Regrava pago/status da fatura a partir dos pagamentos. Quando ela fica
 * paga, guarda o total e marca as despesas da fatura como pagas (filtro "Não
 * pagas"); quando deixa de estar paga, desfaz as duas coisas.
 */
async function syncInvoiceRow(
  tx: DbTx,
  userId: number,
  card: Card,
  invoice: typeof creditCardInvoices.$inferSelect,
  today: string,
): Promise<InvoiceSummary> {
  const totals = (await invoiceTotalsByCompetence(tx, userId, card, [invoice.competence])).get(invoice.competence) ?? emptyTotals();
  const summary = summarize(card, invoice.competence, totals, today);
  const [lastPayment] = await tx
    .select({ paymentBankId: creditCardPayments.paymentBankId })
    .from(creditCardPayments)
    .where(and(eq(creditCardPayments.userId, userId), eq(creditCardPayments.invoiceId, invoice.id)))
    .orderBy(desc(creditCardPayments.id))
    .limit(1);
  const nowPaid = summary.status === "paid";
  const wasPaid = invoice.status === "paid";

  await tx
    .update(creditCardInvoices)
    .set({
      status: summary.status,
      paidAmount: centsToDecimal(summary.paidCents),
      paymentBankId: lastPayment?.paymentBankId ?? null,
      totalAmount: nowPaid ? centsToDecimal(summary.totalCents) : null,
      paidAt: nowPaid ? (invoice.paidAt ?? new Date()) : null,
      closingDate: summary.closingDate,
      dueDate: summary.dueDate,
      updatedAt: new Date(),
    })
    .where(and(eq(creditCardInvoices.id, invoice.id), eq(creditCardInvoices.userId, userId)));

  // Paga: marca também as compras lançadas depois do último sync (o status
  // gravado pode estar desatualizado, e a leitura mostrava "parcial").
  if (nowPaid) {
    await tx
      .update(expenses)
      .set({ paid: true, updatedAt: new Date() })
      .where(
        and(
          cardExpensesWhere(userId, card),
          eq(invoiceMonthOf, invoice.competence),
          sql`${expenses.paid} IS NOT TRUE`,
        ),
      );
  } else if (wasPaid) {
    await tx
      .update(expenses)
      .set({ paid: false, updatedAt: new Date() })
      .where(and(cardExpensesWhere(userId, card), eq(invoiceMonthOf, invoice.competence)));
  }
  return summary;
}

export type PayInvoiceInput = {
  bankId: number;
  competence: Competence;
  amountCents: Cents;
  paymentBankId: number | null;
  paidAt: string;
  clientRequestId: string;
};

export type PayInvoiceResult = InvoiceSummary & { paymentId: number; duplicate: boolean };

/**
 * Paga a fatura (total ou parcial) numa transação. Idempotente pelo
 * clientRequestId: repetir a mesma requisição devolve o pagamento anterior,
 * sem descontar de novo. Nenhuma despesa é criada.
 */
export async function payInvoice(db: Db, userId: number, input: PayInvoiceInput, today: string): Promise<PayInvoiceResult> {
  return db.transaction(async (tx) => {
    const card = await loadCard(tx, userId, input.bankId);
    if (input.paymentBankId != null) {
      const [account] = await tx
        .select({ id: banks.id })
        .from(banks)
        .where(and(eq(banks.id, input.paymentBankId), eq(banks.userId, userId)))
        .limit(1);
      if (!account) throw notFound("Conta de pagamento não encontrada");
    }

    const previous = async () => {
      const [p] = await tx
        .select({ id: creditCardPayments.id, invoiceId: creditCardPayments.invoiceId })
        .from(creditCardPayments)
        .where(and(eq(creditCardPayments.userId, userId), eq(creditCardPayments.clientRequestId, input.clientRequestId)))
        .limit(1);
      if (!p) return null;
      const [inv] = await tx
        .select({ bankId: creditCardInvoices.bankId, competence: creditCardInvoices.competence })
        .from(creditCardInvoices)
        .where(and(eq(creditCardInvoices.id, p.invoiceId), eq(creditCardInvoices.userId, userId)));
      const prevCard = inv.bankId === card.id ? card : await loadCard(tx, userId, inv.bankId);
      const totals = (await invoiceTotalsByCompetence(tx, userId, prevCard, [inv.competence])).get(inv.competence) ?? emptyTotals();
      return { ...summarize(prevCard, inv.competence, totals, today), paymentId: p.id, duplicate: true };
    };

    const repeated = await previous();
    if (repeated) return repeated;

    const invoice = await ensureInvoiceLocked(tx, userId, card, input.competence);
    // A mesma requisição repetida em paralelo esperou a trava da fatura: se a
    // outra gravou o pagamento, devolve ele (sem isso, um pagamento total
    // repetido seria recusado como "sem valor a pagar")
    const concurrent = await previous();
    if (concurrent) return concurrent;
    const totals = (await invoiceTotalsByCompetence(tx, userId, card, [input.competence])).get(input.competence) ?? emptyTotals();
    const remaining = totals.purchasesCents + totals.creditsCents - totals.paidCents;
    if (remaining <= 0) throw new TRPCError({ code: "BAD_REQUEST", message: "Esta fatura não tem valor a pagar" });
    if (input.amountCents > remaining) {
      throw new TRPCError({ code: "BAD_REQUEST", message: "O valor é maior que o restante da fatura" });
    }

    const [payment] = await tx
      .insert(creditCardPayments)
      .values({
        userId,
        invoiceId: invoice.id,
        amount: centsToDecimal(input.amountCents),
        paymentBankId: input.paymentBankId,
        paidAt: input.paidAt,
        clientRequestId: input.clientRequestId,
      })
      .onConflictDoNothing()
      .returning({ id: creditCardPayments.id });
    if (!payment) {
      // Mesma requisição concorrente (outra fatura) gravou antes
      const again = await previous();
      if (again) return again;
      throw new TRPCError({ code: "CONFLICT", message: "Pagamento já registrado" });
    }

    if (input.paymentBankId != null) {
      const applied = await adjustDebitBalanceById(tx, userId, input.paymentBankId, -input.amountCents);
      if (applied) {
        await tx.update(creditCardPayments).set({ balanceApplied: true }).where(eq(creditCardPayments.id, payment.id));
      }
    }

    const summary = await syncInvoiceRow(tx, userId, card, invoice, today);
    return { ...summary, paymentId: payment.id, duplicate: false };
  });
}

/** Desfaz um pagamento: devolve o valor à conta (se tinha sido descontado) e recalcula a fatura. */
export async function deletePayment(db: Db, userId: number, paymentId: number, today: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [payment] = await tx
      .select()
      .from(creditCardPayments)
      .where(and(eq(creditCardPayments.id, paymentId), eq(creditCardPayments.userId, userId)))
      .for("update");
    if (!payment) return false;
    const [invoice] = await tx
      .select()
      .from(creditCardInvoices)
      .where(and(eq(creditCardInvoices.id, payment.invoiceId), eq(creditCardInvoices.userId, userId)))
      .for("update");

    await tx.delete(creditCardPayments).where(and(eq(creditCardPayments.id, paymentId), eq(creditCardPayments.userId, userId)));
    if (payment.balanceApplied && payment.paymentBankId != null) {
      await adjustDebitBalanceById(tx, userId, payment.paymentBankId, toCents(payment.amount));
    }
    if (invoice) {
      const card = await loadCard(tx, userId, invoice.bankId).catch(() => null);
      if (card) await syncInvoiceRow(tx, userId, card, invoice, today);
    }
    return true;
  });
}

/** Recalcula o status gravado da fatura, se ela já existir (após estorno/crédito). */
export async function resyncIfExists(tx: DbTx, userId: number, card: Card, competence: Competence, today: string) {
  const [invoice] = await tx
    .select()
    .from(creditCardInvoices)
    .where(
      and(
        eq(creditCardInvoices.userId, userId),
        eq(creditCardInvoices.bankId, card.id),
        eq(creditCardInvoices.competence, competence),
      ),
    )
    .for("update");
  if (invoice) await syncInvoiceRow(tx, userId, card, invoice, today);
}

export type AddCreditInput = {
  bankId: number;
  competence: Competence;
  kind: CardCreditKind;
  /** refund/credit: valor positivo (gravado negativo); adjustment: com sinal (+ cobra, − abate). */
  amountCents: Cents;
  description: string;
  relatedExpenseId: number | null;
};

/** Sinal gravado em card_credits.amount: estorno e crédito abatem a fatura. */
export function signedCreditCents(kind: CardCreditKind, amountCents: Cents): Cents {
  return kind === "adjustment" ? amountCents : -Math.abs(amountCents);
}

export async function addCredit(db: Db, userId: number, input: AddCreditInput, today: string): Promise<{ id: number }> {
  return db.transaction(async (tx) => {
    const card = await loadCard(tx, userId, input.bankId);
    if (input.relatedExpenseId != null) {
      const [exp] = await tx
        .select({ id: expenses.id })
        .from(expenses)
        .where(and(eq(expenses.id, input.relatedExpenseId), eq(expenses.userId, userId)))
        .limit(1);
      if (!exp) throw notFound("Despesa não encontrada");
    }
    const [row] = await tx
      .insert(cardCredits)
      .values({
        userId,
        bankId: card.id,
        competence: input.competence,
        kind: input.kind,
        amount: centsToDecimal(signedCreditCents(input.kind, input.amountCents)),
        description: input.description,
        relatedExpenseId: input.relatedExpenseId,
      })
      .returning({ id: cardCredits.id });
    await resyncIfExists(tx, userId, card, input.competence, today);
    return row;
  });
}

export async function deleteCredit(db: Db, userId: number, creditId: number, today: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [deleted] = await tx
      .delete(cardCredits)
      .where(and(eq(cardCredits.id, creditId), eq(cardCredits.userId, userId)))
      .returning({ bankId: cardCredits.bankId, competence: cardCredits.competence });
    if (!deleted) return false;
    const card = await loadCard(tx, userId, deleted.bankId).catch(() => null);
    if (card) await resyncIfExists(tx, userId, card, deleted.competence, today);
    return true;
  });
}

/** Faturas, pagamentos e créditos do cartão excluído (bank.delete). */
export async function deleteCardData(tx: DbTx, userId: number, bankId: number): Promise<void> {
  const invoiceIds = tx
    .select({ id: creditCardInvoices.id })
    .from(creditCardInvoices)
    .where(and(eq(creditCardInvoices.userId, userId), eq(creditCardInvoices.bankId, bankId)));
  await tx.delete(creditCardPayments).where(and(eq(creditCardPayments.userId, userId), inArray(creditCardPayments.invoiceId, invoiceIds)));
  await tx.delete(creditCardInvoices).where(and(eq(creditCardInvoices.userId, userId), eq(creditCardInvoices.bankId, bankId)));
  await tx.delete(cardCredits).where(and(eq(cardCredits.userId, userId), eq(cardCredits.bankId, bankId)));
  // Pagamentos de outras faturas feitos a partir desta conta passam a "pago por fora"
  await tx
    .update(creditCardPayments)
    .set({ paymentBankId: null, balanceApplied: false })
    .where(and(eq(creditCardPayments.userId, userId), eq(creditCardPayments.paymentBankId, bankId)));
}

