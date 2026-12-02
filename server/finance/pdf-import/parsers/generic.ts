import { addMonths, daysInMonth, type Competence } from "../../../../shared/competence";
import { parseBRLCents } from "../../../../shared/money";
import type { InvoiceParser, ParsedInvoice, ParsedItem, ParsedItemKind } from "../types";

/**
 * Parser genérico de fatura de cartão: uma linha por lançamento, começando
 * pela data ("02/12", "02/12/2026", "02 DEZ") e terminando pelo valor
 * ("1.234,56", "R$ 89,90", "-50,00", "50,00 -", "50,00 C").
 */

const MONTHS: Record<string, number> = {
  jan: 1, fev: 2, mar: 3, abr: 4, mai: 5, jun: 6, jul: 7, ago: 8, set: 9, out: 10, nov: 11, dez: 12,
  feb: 2, apr: 4, may: 5, aug: 8, sep: 9, oct: 10, dec: 12,
};

function monthNumber(token: string): number | null {
  if (/^\d{1,2}$/.test(token)) {
    const m = parseInt(token, 10);
    return m >= 1 && m <= 12 ? m : null;
  }
  return MONTHS[token.slice(0, 3).toLowerCase()] ?? null;
}

function toCompetence(year: number, month: number): Competence {
  return `${year}-${String(month).padStart(2, "0")}`;
}

function fullYear(y: string): number {
  const n = parseInt(y, 10);
  return y.length === 2 ? 2000 + n : n;
}

/**
 * Valor em reais: "1.234,56" (com milhar) ou "1234,56" (sem). Sem a segunda
 * forma, compras a partir de R$ 1.000 impressas sem ponto eram descartadas.
 */
const AMOUNT = String.raw`(?:\d{1,3}(?:\.\d{3})+|\d+),\d{2}`;

/** Competência do vencimento ("Vencimento: 10/01/2027", "Data de vencimento 10 JAN 2027"). */
export function detectDueCompetence(text: string): Competence | null {
  const numeric = /venc(?:imento|e em)?[^\d\n]{0,30}(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/i.exec(text);
  if (numeric) {
    const m = monthNumber(numeric[2]);
    if (m) return toCompetence(fullYear(numeric[3]), m);
  }
  const named = /venc(?:imento|e em)?[^\d\n]{0,30}(\d{1,2})\s+(?:de\s+)?([a-zç]{3,9})\.?\s+(?:de\s+)?(\d{4})/i.exec(text);
  if (named) {
    const m = monthNumber(named[2]);
    if (m) return toCompetence(parseInt(named[3], 10), m);
  }
  return null;
}

/** Total declarado ("Total a pagar R$ 1.234,56", "Total da fatura: 1.234,56"). */
const STATED_TOTAL_RE = new RegExp(
  String.raw`(?:total\s+(?:a\s+pagar|da\s+fatura|desta\s+fatura)|valor\s+total(?:\s+da\s+fatura)?)[^\d\n-]{0,30}(-?\s*${AMOUNT})`,
  "i",
);

export function detectStatedTotal(text: string): number | null {
  const match = STATED_TOTAL_RE.exec(text);
  return match ? parseBRLCents(match[1]) : null;
}

const LINE_RE = new RegExp(
  String.raw`^(\d{1,2})[/.\s-]+(\d{1,2}|[A-Za-zç]{3})\.?(?:[/.-](\d{2,4}))?\s+(.+?)\s+(-\s*)?(?:R\$\s*)?(-\s*)?(${AMOUNT})(\s*-|\s+[CD])?$`,
  "i",
);

/** Linhas que não são lançamentos (pagamento da fatura anterior, totais, saldos). */
const SKIP_RE = /pagamento\s+(?:recebido|efetuado|de\s+fatura|da\s+fatura|em\b)|saldo\s+(?:anterior|em\s+atraso)|total\s+(?:a\s+pagar|da\s+fatura|de\s+(?:compras|lan[cç]amentos))|limite\s+(?:total|dispon[ií]vel)/i;
const REFUND_RE = /estorno|devolu[cç][aã]o|cr[eé]dito\s+(?:de|na|em)|reembolso|cashback/i;
const FEE_RE = /\biof\b|juros|tarifa|anuidade|multa|encargo|mora\b/i;
const INSTALLMENT_RE = /\s*(?:-\s*)?(?:parc(?:ela)?\.?\s*)?(\d{1,2})\s*(?:\/|\bde\b)\s*(\d{1,2})\s*$/i;

/**
 * Lê os lançamentos das linhas. Datas sem ano usam a competência de
 * referência: mês posterior ao do vencimento é do ano anterior.
 */
export function parseItemLines(lines: string[], reference: Competence): ParsedItem[] {
  const refYear = parseInt(reference.slice(0, 4), 10);
  const refMonth = parseInt(reference.slice(5, 7), 10);
  const items: ParsedItem[] = [];

  for (const raw of lines) {
    const line = raw.replace(/\s+/g, " ").trim();
    if (!line || SKIP_RE.test(line)) continue;
    const match = LINE_RE.exec(line);
    if (!match) continue;
    const [, dayStr, monthStr, yearStr, rawDescription, signBefore, signAfterSymbol, amountStr, suffix] = match;

    const month = monthNumber(monthStr);
    if (!month) continue;
    const year = yearStr ? fullYear(yearStr) : month > refMonth ? refYear - 1 : refYear;
    const competence = toCompetence(year, month);
    const day = parseInt(dayStr, 10);
    if (day < 1 || day > daysInMonth(competence)) continue;
    // Compra mais de 2 anos antes do vencimento: provavelmente não é lançamento
    if (competence < addMonths(reference, -24)) continue;

    const amountCents = parseBRLCents(amountStr);
    if (amountCents == null || amountCents === 0) continue;

    let description = rawDescription.trim();
    let installment: ParsedItem["installment"];
    const inst = INSTALLMENT_RE.exec(description);
    if (inst) {
      const n = parseInt(inst[1], 10);
      const m = parseInt(inst[2], 10);
      if (n >= 1 && m >= 2 && n <= m) {
        installment = { n, m };
        description = description.slice(0, inst.index).trim();
      }
    }
    if (!description) continue;

    const negative = !!signBefore || !!signAfterSymbol || (suffix != null && /-|C/i.test(suffix.trim()));
    let kind: ParsedItemKind = "purchase";
    if (negative || REFUND_RE.test(description)) kind = "refund";
    else if (FEE_RE.test(description)) kind = "fee";

    items.push({
      date: `${competence}-${String(day).padStart(2, "0")}`,
      description: description.slice(0, 255),
      amountCents: Math.abs(amountCents),
      kind,
      ...(installment && { installment }),
    });
  }
  return items;
}

/** Monta a leitura completa a partir do texto e de linhas já pré-processadas. */
export function parseWith(text: string, lines: string[], fallback: Competence): ParsedInvoice {
  const detectedCompetence = detectDueCompetence(text);
  return {
    items: parseItemLines(lines, detectedCompetence ?? fallback),
    detectedCompetence,
    statedTotalCents: detectStatedTotal(text),
  };
}

export function createGenericParser(fallback: Competence): InvoiceParser {
  return {
    canParse: () => true,
    parse: (text) => parseWith(text, text.split("\n"), fallback),
  };
}
