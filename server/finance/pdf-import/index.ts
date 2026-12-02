import type { Competence } from "../../../shared/competence";
import { createGenericParser } from "./parsers/generic";
import { createNubankParser } from "./parsers/nubank";
import type { InvoiceParser, ParsedInvoice } from "./types";

export type { ParsedInvoice, ParsedItem, ParsedItemKind } from "./types";

/**
 * Importação de fatura em PDF. Tudo em memória: o arquivo não é gravado e
 * nem o texto nem os lançamentos são registrados em log. Erros devolvem só
 * mensagens genéricas.
 */

/** Tamanho máximo do PDF (validado também no app). */
export const MAX_PDF_BYTES = 5 * 1024 * 1024;

export class PdfImportError extends Error {}

/** Decodifica o base64 do app e confere que é um PDF dentro do limite. */
export function decodePdf(base64: string): Uint8Array {
  const clean = base64.replace(/^data:[^,]*,/, "");
  const bytes = Buffer.from(clean, "base64");
  if (bytes.length === 0) throw new PdfImportError("Arquivo vazio");
  if (bytes.length > MAX_PDF_BYTES) throw new PdfImportError("O PDF deve ter no máximo 5 MB");
  if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") throw new PdfImportError("O arquivo não é um PDF");
  return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length);
}

/** Linhas de texto do PDF, na ordem de leitura (agrupadas pela altura na página). */
export async function extractPdfLines(data: Uint8Array): Promise<string[]> {
  const { extractTextItems, getDocumentProxy } = await import("unpdf");
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>> | undefined;
  try {
    pdf = await getDocumentProxy(data, { verbosity: 0 });
    const { items } = await extractTextItems(pdf);
    const lines: string[] = [];
    for (const page of items) {
      const rows = new Map<number, { x: number; str: string }[]>();
      for (const item of page) {
        if (!item.str || !item.str.trim()) continue;
        const y = Math.round(item.y);
        // Itens com até 2 unidades de diferença na altura ficam na mesma linha
        const key = [...rows.keys()].find((k) => Math.abs(k - y) <= 2) ?? y;
        rows.set(key, [...(rows.get(key) ?? []), { x: item.x, str: item.str }]);
      }
      const ordered = [...rows.entries()].sort((a, b) => b[0] - a[0]);
      for (const [, parts] of ordered) {
        lines.push(
          parts
            .sort((a, b) => a.x - b.x)
            .map((p) => p.str)
            .join(" ")
            .replace(/\s+/g, " ")
            .trim(),
        );
      }
    }
    return lines;
  } finally {
    await pdf?.loadingTask.destroy();
  }
}

/** Escolhe o parser do emissor (Nubank) ou o genérico. */
export function parseInvoiceText(text: string, fallback: Competence): ParsedInvoice {
  const parsers: InvoiceParser[] = [createNubankParser(fallback), createGenericParser(fallback)];
  const parser = parsers.find((p) => p.canParse(text))!;
  return parser.parse(text);
}

/** PDF (base64) → lançamentos. `fallback`: competência usada se o vencimento não for encontrado. */
export async function readInvoicePdf(base64: string, fallback: Competence): Promise<ParsedInvoice> {
  const data = decodePdf(base64);
  let lines: string[];
  try {
    lines = await extractPdfLines(data);
  } catch {
    throw new PdfImportError("Não foi possível ler o PDF");
  }
  return parseInvoiceText(lines.join("\n"), fallback);
}
