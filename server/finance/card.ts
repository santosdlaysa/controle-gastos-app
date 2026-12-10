import { addMonths, clampDay, daysInMonth, ISO_DATE_RE, todayISO, type Competence } from "../../shared/competence";
import type { Cents } from "./types";

/**
 * Cartões de crédito: funções puras (sem banco). Competência da fatura =
 * mês do VENCIMENTO (docs/PLANO-EVOLUCAO.md, 4.2). Quem precisa de "hoje"
 * recebe a data como parâmetro.
 */

export type InvoiceStatus = "open" | "closed" | "paid" | "partial";

/** Ciclo do cartão. Sem os dois dias (cartão legado), a fatura é o próprio mês da despesa. */
export type CardCycle = { closingDay: number | null; dueDay: number | null };

export function hasCycle(card: CardCycle | null | undefined): card is { closingDay: number; dueDay: number } {
  return card?.closingDay != null && card?.dueDay != null;
}

/**
 * Data da compra ("YYYY-MM-DD") de expenses.date. Datas com horário são
 * convertidas para o fuso de Brasília (o app grava meio-dia local em UTC).
 * Devolve null para data inválida.
 */
export function purchaseDateOf(date: string | null | undefined, tz = "America/Sao_Paulo"): string | null {
  if (!date) return null;
  if (ISO_DATE_RE.test(date)) return date;
  const parsed = new Date(date);
  if (Number.isNaN(parsed.getTime())) return null;
  return todayISO(tz, parsed);
}

/**
 * Competência da fatura de uma compra.
 * - fecha no mês da compra se o dia da compra for ANTES do fechamento (limitado
 *   ao fim do mês); no dia do fechamento ou depois, fecha no mês seguinte;
 * - vence no mesmo mês do fechamento se dueDay > closingDay; senão no seguinte.
 */
export function invoiceCompetence(purchaseDate: string, closingDay: number, dueDay: number): Competence {
  const month = purchaseDate.slice(0, 7);
  const day = parseInt(purchaseDate.slice(8, 10), 10);
  const closing = Math.min(closingDay, daysInMonth(month));
  const closeMonth = day < closing ? month : addMonths(month, 1);
  return dueDay > closingDay ? closeMonth : addMonths(closeMonth, 1);
}

/** Datas de fechamento e vencimento da fatura `c` (dias limitados ao fim do mês). */
export function invoiceDates(c: Competence, closingDay: number, dueDay: number): { closingDate: string; dueDate: string } {
  const closeMonth = dueDay > closingDay ? c : addMonths(c, -1);
  return { closingDate: clampDay(closeMonth, closingDay), dueDate: clampDay(c, dueDay) };
}

/**
 * Datas da fatura para qualquer cartão. Legado (sem ciclo): fecha no último
 * dia do mês e não tem vencimento conhecido.
 */
export function cycleDates(c: Competence, card: CardCycle): { closingDate: string; dueDate: string | null } {
  if (hasCycle(card)) return invoiceDates(c, card.closingDay, card.dueDay);
  return { closingDate: clampDay(c, 31), dueDate: null };
}

/**
 * Status derivado (a leitura sempre recalcula):
 * - paid: algo foi pago e cobre o total;
 * - partial: pago menos que o total;
 * - closed: nada pago e hoje >= data de fechamento; open: antes disso.
 */
export function invoiceStatus(totalCents: Cents, paidCents: Cents, closingDate: string | null, today: string): InvoiceStatus {
  if (paidCents > 0 && paidCents >= totalCents) return "paid";
  if (paidCents > 0) return "partial";
  if (closingDate != null && today >= closingDate) return "closed";
  return "open";
}

export type InvoiceBalance = { competence: Competence; totalCents: Cents; paidCents: Cents };

/**
 * Limite disponível = limite − Σ (total − pago) das faturas em aberto, da
 * competência atual em diante (inclui parcelas futuras: o limite fica
 * comprometido pelo total parcelado). Faturas passadas só contam se tiverem
 * pagamento parcial registrado: as antigas, sem nenhum pagamento no app, são
 * tratadas como quitadas por fora (dados anteriores à Fase 4).
 */
export function availableLimit(limitCents: Cents | null, invoices: InvoiceBalance[], current: Competence): Cents | null {
  if (limitCents == null) return null;
  let committed = 0;
  for (const inv of invoices) {
    if (inv.competence < current && inv.paidCents <= 0) continue;
    committed += Math.max(0, inv.totalCents - inv.paidCents);
  }
  return limitCents - committed;
}

// ─── invoiceMonth das despesas ────────────────────────────────────────────────

export type InvoiceRow = {
  id: number;
  date: string;
  paymentType: string | null;
  installmentGroupId: string | null;
  installmentNumber: number | null;
  invoiceMonthOverride?: Competence | null;
};

/** Parcela de referência de um grupo (fora do lote) com a fatura já definida. */
export type InvoiceAnchor = { installmentNumber: number; invoiceMonth: Competence };

/**
 * invoiceMonth de cada linha do lote (todas do mesmo cartão `card`):
 * - não crédito ou sem cartão → null;
 * - fatura escolhida explicitamente → mantém a escolha mesmo sem ciclo;
 * - cartão sem ciclo e sem escolha → null (leituras usam coalesce com month);
 * - parcela com âncora (outra parcela do grupo, mesmo cartão) → âncora + (n − nÂncora);
 * - parcela sem âncora: a de menor número do lote é calculada pela data e as
 *   demais seguem mês a mês (parcela k = fatura da 1ª + k − 1);
 * - avulsa: pela data da compra.
 */
export function computeInvoiceMonths(
  rows: InvoiceRow[],
  card: CardCycle | null,
  anchors: ReadonlyMap<string, InvoiceAnchor> = new Map(),
): Map<number, Competence | null> {
  const result = new Map<number, Competence | null>();
  const fromDate = (row: InvoiceRow): Competence | null => {
    const d = purchaseDateOf(row.date);
    return d && hasCycle(card) ? invoiceCompetence(d, card.closingDay, card.dueDay) : null;
  };

  const groupBase = new Map<string, InvoiceAnchor>(anchors);
  const sorted = [...rows].sort((a, b) => (a.installmentNumber ?? 0) - (b.installmentNumber ?? 0));
  for (const row of sorted) {
    if (row.paymentType !== "credit" || !card) {
      result.set(row.id, null);
      continue;
    }
    const n = row.installmentNumber;
    if (row.invoiceMonthOverride) {
      result.set(row.id, row.invoiceMonthOverride);
      if (row.installmentGroupId && n != null) {
        groupBase.set(row.installmentGroupId, { installmentNumber: n, invoiceMonth: row.invoiceMonthOverride });
      }
      continue;
    }
    if (!hasCycle(card)) {
      result.set(row.id, null);
      continue;
    }
    if (row.installmentGroupId && n != null) {
      const base = groupBase.get(row.installmentGroupId);
      if (base) {
        result.set(row.id, addMonths(base.invoiceMonth, n - base.installmentNumber));
        continue;
      }
      const own = fromDate(row);
      result.set(row.id, own);
      if (own) groupBase.set(row.installmentGroupId, { installmentNumber: n, invoiceMonth: own });
      continue;
    }
    result.set(row.id, fromDate(row));
  }
  return result;
}

/**
 * Regra única de "compra no cartão" (mesma de card-db.cardExpensesWhere):
 * crédito num banco que é cartão, pelo bankId ou, nas linhas antigas sem
 * bankId, pelo nome. Essas compras contam só pela fatura.
 */
export function cardPurchaseMatcher(
  cards: { id: number; name: string }[],
): (e: { paymentType: string | null; bankId: number | null; bank: string | null }) => boolean {
  const ids = new Set(cards.map((c) => c.id));
  const names = new Set(cards.map((c) => c.name));
  return (e) => e.paymentType === "credit" && (e.bankId != null ? ids.has(e.bankId) : e.bank != null && names.has(e.bank));
}
