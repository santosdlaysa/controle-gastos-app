import { createHash } from "crypto";
import { TRPCError } from "@trpc/server";
import { and, eq, inArray } from "drizzle-orm";
import { cardCredits, expenses } from "../drizzle/schema";
import { addMonths, clampDay, type Competence } from "../shared/competence";
import { centsToDecimal, toCents } from "../shared/money";
import { cardExpensesWhere, invoiceMonthOf, invoiceTotalsByCompetence, loadCard, resyncIfExists } from "./card-db";
import type { Db } from "./db";
import { installmentColumns, resolveInstallmentGroup } from "./expense-db";
import { purchaseDateOf } from "./finance/card";
import { installmentPlan } from "./finance/installments";
import { PdfImportError, readInvoicePdf, type ParsedItem } from "./finance/pdf-import";
import type { Cents } from "./finance/types";

/**
 * Importação de fatura em PDF: prévia (nada é gravado) e confirmação.
 * Deduplicação: clientId = "pdf_" + sha256(userId|bankId|data|descrição|valor|ordem),
 * onde "ordem" diferencia lançamentos idênticos no mesmo arquivo. Importar o
 * mesmo arquivo de novo não duplica (índices únicos por clientId).
 */

export type ImportItem = ParsedItem & { occurrence: number };

export function importClientId(userId: number, bankId: number, item: ImportItem): string {
  const hash = createHash("sha256")
    .update([userId, bankId, item.date, item.description, item.amountCents, item.occurrence].join("|"))
    .digest("hex");
  return `pdf_${hash}`;
}

/** Numera lançamentos idênticos (mesma data, descrição e valor) na ordem do arquivo. */
export function withOccurrences(items: ParsedItem[]): ImportItem[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const key = [item.date, item.description, item.amountCents].join("|");
    const occurrence = seen.get(key) ?? 0;
    seen.set(key, occurrence + 1);
    return { ...item, occurrence };
  });
}

/** Valor com sinal do lançamento na fatura (estorno abate). */
const signedCents = (item: Pick<ParsedItem, "kind" | "amountCents">): Cents =>
  item.kind === "refund" ? -item.amountCents : item.amountCents;

export type DuplicateRef = { kind: "expense" | "credit"; id: number };

/**
 * Prévia: lê o PDF, marca o que já existe (mesmo clientId de importação
 * anterior, ou lançamento do cartão com mesmo valor e data) e compara o total
 * importado com o total atual da fatura. Não grava nada.
 */
export async function importPreview(
  db: Db,
  userId: number,
  input: { bankId: number; fileBase64: string; competence?: Competence },
  today: string,
) {
  const card = await loadCard(db, userId, input.bankId);
  let parsed;
  try {
    parsed = await readInvoicePdf(input.fileBase64, input.competence ?? today.slice(0, 7));
  } catch (err) {
    const message = err instanceof PdfImportError ? err.message : "Não foi possível ler o PDF";
    throw new TRPCError({ code: "BAD_REQUEST", message });
  }
  const competence = input.competence ?? parsed.detectedCompetence ?? today.slice(0, 7);
  const items = withOccurrences(parsed.items);
  const clientIds = items.map((i) => importClientId(userId, card.id, i));

  const [byClientExpense, byClientCredit, cardRows, credits, totals] = await Promise.all([
    clientIds.length
      ? db
          .select({ id: expenses.id, clientId: expenses.clientId })
          .from(expenses)
          .where(and(eq(expenses.userId, userId), inArray(expenses.clientId, clientIds)))
      : [],
    clientIds.length
      ? db
          .select({ id: cardCredits.id, clientId: cardCredits.clientId })
          .from(cardCredits)
          .where(and(eq(cardCredits.userId, userId), inArray(cardCredits.clientId, clientIds)))
      : [],
    // Lançamentos do cartão nesta fatura e nas vizinhas (compras feitas à mão)
    db
      .select({
        id: expenses.id,
        date: expenses.date,
        value: expenses.value,
        installmentNumber: expenses.installmentNumber,
        installmentTotal: expenses.installmentTotal,
        clientId: expenses.clientId,
      })
      .from(expenses)
      .where(
        and(
          cardExpensesWhere(userId, card),
          inArray(invoiceMonthOf, [addMonths(competence, -1), competence, addMonths(competence, 1)]),
        ),
      ),
    db
      .select({ id: cardCredits.id, amount: cardCredits.amount, clientId: cardCredits.clientId })
      .from(cardCredits)
      .where(and(eq(cardCredits.userId, userId), eq(cardCredits.bankId, card.id), eq(cardCredits.competence, competence))),
    invoiceTotalsByCompetence(db, userId, card, [competence]),
  ]);

  const expenseByClient = new Map(byClientExpense.map((r) => [r.clientId!, r.id]));
  const creditByClient = new Map(byClientCredit.map((r) => [r.clientId!, r.id]));
  const usedExpenses = new Set<number>(byClientExpense.map((r) => r.id));
  const usedCredits = new Set<number>(byClientCredit.map((r) => r.id));

  const previewItems = items.map((item, index) => {
    const clientId = clientIds[index];
    let duplicateOf: DuplicateRef | null = null;
    if (item.kind === "refund") {
      const known = creditByClient.get(clientId);
      const similar = credits.find((c) => !usedCredits.has(c.id) && toCents(c.amount) === -item.amountCents);
      const id = known ?? similar?.id;
      if (id != null) {
        usedCredits.add(id);
        duplicateOf = { kind: "credit", id };
      }
    } else {
      const known = expenseByClient.get(clientId);
      const similar = cardRows.find(
        (r) =>
          !usedExpenses.has(r.id) &&
          toCents(r.value) === item.amountCents &&
          (item.installment
            ? r.installmentNumber === item.installment.n && r.installmentTotal === item.installment.m
            : purchaseDateOf(r.date) === item.date),
      );
      const id = known ?? similar?.id;
      if (id != null) {
        usedExpenses.add(id);
        duplicateOf = { kind: "expense", id };
      }
    }
    return { ...item, duplicateOf };
  });

  const current = totals.get(competence);
  const existingTotalCents = current ? current.purchasesCents + current.creditsCents : 0;
  const importedTotalCents = items.reduce((sum, i) => sum + signedCents(i), 0);
  const newItemsTotalCents = previewItems.filter((i) => !i.duplicateOf).reduce((sum, i) => sum + signedCents(i), 0);

  return {
    competence,
    detectedCompetence: parsed.detectedCompetence,
    items: previewItems,
    importedTotalCents,
    statedTotalCents: parsed.statedTotalCents,
    existingTotalCents,
    /** Importado − já lançado nesta fatura (positivo = falta lançar). */
    differenceCents: importedTotalCents - existingTotalCents,
    newItemsTotalCents,
  };
}

/**
 * Grava os lançamentos escolhidos na prévia: compras e tarifas viram despesas
 * de crédito do cartão (fatura = `competence`); estornos viram card_credits.
 * Parcela "n/m" entra no grupo da compra (regra da Fase 3). Idempotente pelo
 * clientId; não mexe em saldo.
 */
export async function importConfirm(
  db: Db,
  userId: number,
  input: { bankId: number; competence: Competence; items: (ImportItem & { category?: string })[] },
  today: string,
): Promise<{ createdExpenses: number; createdCredits: number; skipped: number }> {
  return db.transaction(async (tx) => {
    const card = await loadCard(tx, userId, input.bankId);
    let createdExpenses = 0;
    let createdCredits = 0;

    for (const item of input.items) {
      const clientId = importClientId(userId, card.id, item);
      if (item.kind === "refund") {
        const inserted = await tx
          .insert(cardCredits)
          .values({
            userId,
            bankId: card.id,
            competence: input.competence,
            kind: "refund",
            amount: centsToDecimal(-item.amountCents),
            description: item.description,
            clientId,
          })
          .onConflictDoNothing()
          .returning({ id: cardCredits.id });
        createdCredits += inserted.length;
        continue;
      }

      const purchaseMonth = item.date.slice(0, 7);
      const day = parseInt(item.date.slice(8, 10), 10);
      // Parcela n: mês da compra + n − 1 (mesma convenção das parcelas do app)
      const month = item.installment ? addMonths(purchaseMonth, item.installment.n - 1) : purchaseMonth;
      const base = {
        userId,
        clientId,
        name: item.description,
        category: item.category ?? "outro",
        value: centsToDecimal(item.amountCents),
        date: `${clampDay(month, day)}T12:00:00.000Z`,
        month,
        paid: false,
        source: "import" as const,
        bank: card.name,
        bankId: card.id,
        paymentType: "credit" as const,
        invoiceMonth: input.competence,
      };

      let inserted: { id: number }[] = [];
      if (item.installment) {
        const plan = installmentPlan(month, item.installment.n, item.installment.m);
        const groupId = await resolveInstallmentGroup(tx, userId, item.description, card.name, plan);
        inserted = await tx
          .insert(expenses)
          .values({ ...base, ...installmentColumns(groupId, plan, plan.current) })
          .onConflictDoNothing()
          .returning({ id: expenses.id });
        // Parcela já lançada no grupo (à mão, por exemplo): não duplica
        if (inserted.length === 0) continue;
      } else {
        inserted = await tx.insert(expenses).values(base).onConflictDoNothing().returning({ id: expenses.id });
      }
      createdExpenses += inserted.length;
    }

    await resyncIfExists(tx, userId, card, input.competence, today);
    return { createdExpenses, createdCredits, skipped: input.items.length - createdExpenses - createdCredits };
  });
}
