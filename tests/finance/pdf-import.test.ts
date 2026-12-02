import { describe, expect, it } from "vitest";
import { decodePdf, extractPdfLines, parseInvoiceText, readInvoicePdf } from "../../server/finance/pdf-import";
import { withOccurrences, importClientId } from "../../server/card-import";
import { makeTextPdf } from "../helpers/pdf";

// Conteúdo sintético (nenhum dado real)
const LINES = [
  "Banco Exemplo - Fatura do cartao",
  "Vencimento: 12/04/2026",
  "Total a pagar R$ 1.234,56",
  "Lancamentos",
  "28/02 Pagamento recebido -900,00",
  "03/03 Mercado Bom Preco 150,00",
  "03/03 Mercado Bom Preco 150,00",
  "10/03 Loja de Moveis Parcela 2/10 99,90",
  "15/03 Estorno Loja X -20,00",
  "20/03 IOF compra internacional 3,51",
  "21/12 Assinatura anual 1.200,00",
  "linha sem valor nenhum",
];

describe("leitura de fatura em PDF", () => {
  it("extrai as linhas de um PDF gerado no teste", async () => {
    const lines = await extractPdfLines(new Uint8Array(makeTextPdf(LINES)));
    expect(lines).toContain("03/03 Mercado Bom Preco 150,00");
    expect(lines).toContain("Vencimento: 12/04/2026");
  });

  it("interpreta vencimento, total e lançamentos (compra, parcela, estorno, tarifa)", async () => {
    const parsed = await readInvoicePdf(makeTextPdf(LINES).toString("base64"), "2026-01");
    expect(parsed.detectedCompetence).toBe("2026-04");
    expect(parsed.statedTotalCents).toBe(123456);
    expect(parsed.items).toEqual([
      { date: "2026-03-03", description: "Mercado Bom Preco", amountCents: 15000, kind: "purchase" },
      { date: "2026-03-03", description: "Mercado Bom Preco", amountCents: 15000, kind: "purchase" },
      { date: "2026-03-10", description: "Loja de Moveis", amountCents: 9990, kind: "purchase", installment: { n: 2, m: 10 } },
      { date: "2026-03-15", description: "Estorno Loja X", amountCents: 2000, kind: "refund" },
      { date: "2026-03-20", description: "IOF compra internacional", amountCents: 351, kind: "fee" },
      // Dezembro com vencimento em abril: ano anterior
      { date: "2025-12-21", description: "Assinatura anual", amountCents: 120000, kind: "purchase" },
    ]);
  });

  it("Nubank: data com mês por extenso e final do cartão removido", () => {
    const text = [
      "Nu Pagamentos S.A.",
      "Data de vencimento: 10 JAN 2027",
      "02 DEZ •••• 1234 Padaria Central R$ 18,50",
      "05 DEZ Pagamento em 05 DEZ -500,00",
    ].join("\n");
    const parsed = parseInvoiceText(text, "2026-01");
    expect(parsed.detectedCompetence).toBe("2027-01");
    expect(parsed.items).toEqual([{ date: "2026-12-02", description: "Padaria Central", amountCents: 1850, kind: "purchase" }]);
  });

  it("valores a partir de R$ 1.000 sem ponto de milhar não são descartados", () => {
    const text = [
      "Vencimento: 12/04/2026",
      "Total a pagar R$ 3699,00",
      "05/03 Notebook 2499,00",
      "06/03 Celular 1.200,00",
      "07/03 Estorno Loja -1500,00",
    ].join("\n");
    const parsed = parseInvoiceText(text, "2026-01");
    expect(parsed.statedTotalCents).toBe(369900);
    expect(parsed.items).toEqual([
      { date: "2026-03-05", description: "Notebook", amountCents: 249900, kind: "purchase" },
      { date: "2026-03-06", description: "Celular", amountCents: 120000, kind: "purchase" },
      { date: "2026-03-07", description: "Estorno Loja", amountCents: 150000, kind: "refund" },
    ]);
  });

  it("recusa arquivo que não é PDF ou acima de 5 MB", () => {
    expect(() => decodePdf(Buffer.from("texto qualquer").toString("base64"))).toThrow("não é um PDF");
    const big = Buffer.concat([Buffer.from("%PDF-"), Buffer.alloc(5 * 1024 * 1024)]);
    expect(() => decodePdf(big.toString("base64"))).toThrow("5 MB");
  });

  it("PDF corrompido devolve erro genérico", async () => {
    const broken = Buffer.from("%PDF-1.4\nisto não é um pdf válido").toString("base64");
    await expect(readInvoicePdf(broken, "2026-01")).rejects.toThrow("Não foi possível ler o PDF");
  });

  it("lançamentos idênticos ganham ordem diferente e, portanto, clientIds diferentes e estáveis", () => {
    const items = withOccurrences([
      { date: "2026-03-03", description: "Mercado", amountCents: 100, kind: "purchase" },
      { date: "2026-03-03", description: "Mercado", amountCents: 100, kind: "purchase" },
    ]);
    expect(items.map((i) => i.occurrence)).toEqual([0, 1]);
    const ids = items.map((i) => importClientId(1, 2, i));
    expect(ids[0]).not.toBe(ids[1]);
    expect(importClientId(1, 2, items[0])).toBe(ids[0]);
    expect(ids[0]).toMatch(/^pdf_[0-9a-f]{64}$/);
  });
});
