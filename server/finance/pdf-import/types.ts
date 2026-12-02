import type { Competence } from "../../../shared/competence";
import type { Cents } from "../types";

export type ParsedItemKind = "purchase" | "refund" | "fee";

/** Lançamento lido da fatura. `amountCents` é sempre positivo; o sinal vem de `kind`. */
export type ParsedItem = {
  /** "YYYY-MM-DD" */
  date: string;
  description: string;
  amountCents: Cents;
  kind: ParsedItemKind;
  installment?: { n: number; m: number };
};

export type ParsedInvoice = {
  items: ParsedItem[];
  /** Competência da fatura (mês do vencimento), se encontrada no texto. */
  detectedCompetence: Competence | null;
  /** Total declarado na fatura ("Total a pagar"), se encontrado. */
  statedTotalCents: Cents | null;
};

/** Parser por emissor. `text` = linhas do PDF separadas por "\n". */
export interface InvoiceParser {
  canParse(text: string): boolean;
  parse(text: string): ParsedInvoice;
}
