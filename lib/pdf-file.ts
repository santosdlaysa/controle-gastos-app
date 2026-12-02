/** Limite do PDF de fatura (o servidor valida de novo). */
export const MAX_PDF_BYTES = 5 * 1024 * 1024;

export type PickedPdf = { name: string; base64: string };

export class PdfTooLargeError extends Error {
  constructor() {
    super("O PDF deve ter no máximo 5 MB.");
  }
}
