import type { Competence } from "../../../../shared/competence";
import type { InvoiceParser } from "../types";
import { parseWith } from "./generic";

/**
 * Fatura do Nubank: lançamentos como "02 DEZ •••• 1234 Loja 89,90". Remove o
 * final do cartão (virtual/adicional) antes da leitura genérica.
 */
export function createNubankParser(fallback: Competence): InvoiceParser {
  return {
    canParse: (text) => /nu\s*pagamentos|nubank/i.test(text),
    parse: (text) => {
      const lines = text.split("\n").map((l) => l.replace(/[•*·.]{2,}\s*\d{4}\s*/g, " "));
      return parseWith(text, lines, fallback);
    },
  };
}
