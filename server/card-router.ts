import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { CARD_CREDIT_KINDS } from "../drizzle/schema";
import { todayISO, zCompetence, zISODate } from "../shared/competence";
import { protectedProcedure, router } from "./_core/trpc";
import {
  addCredit,
  deleteCredit,
  deletePayment,
  getCardSummaries,
  getInvoice,
  listInvoices,
  payInvoice,
} from "./card-db";
import { importConfirm, importPreview } from "./card-import";
import { getDb, type Db } from "./db";
import { MAX_INSTALLMENTS } from "./finance/installments";
import { MAX_PDF_BYTES } from "./finance/pdf-import";

/**
 * Cartões de crédito e faturas (Fase 4). Valores em centavos inteiros
 * (`...Cents`). Tudo filtrado por ctx.user.id; ids vindos do app são
 * conferidos com o usuário antes de usar.
 */

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });
  return db;
}

const id = z.number().int().positive();
const cents = z.number().int().positive().max(1_000_000_000_00);
/** base64 de até MAX_PDF_BYTES (4 caracteres a cada 3 bytes, mais folga para o prefixo data:). */
const maxBase64 = Math.ceil(MAX_PDF_BYTES / 3) * 4 + 100;

const importItem = z.object({
  date: zISODate,
  description: z.string().trim().min(1).max(255),
  amountCents: cents,
  kind: z.enum(["purchase", "refund", "fee"]),
  installment: z
    .object({ n: z.number().int().min(1), m: z.number().int().min(2).max(MAX_INSTALLMENTS) })
    .refine((i) => i.n <= i.m, { message: "Parcela inválida" })
    .optional(),
  occurrence: z.number().int().min(0).max(999),
  category: z.string().min(1).max(100).optional(),
});

export const cardRouter = router({
  /** Fatura da competência `month` de cada cartão, com limite disponível. */
  getSummaries: protectedProcedure.input(z.object({ month: zCompetence })).query(async ({ ctx, input }) => {
    return getCardSummaries(await requireDb(), ctx.user.id, input.month, todayISO());
  }),

  /** Itens, estornos/créditos, pagamentos, datas e status da fatura. */
  getInvoice: protectedProcedure
    .input(z.object({ bankId: id, competence: zCompetence }))
    .query(async ({ ctx, input }) => {
      return getInvoice(await requireDb(), ctx.user.id, input.bankId, input.competence, todayISO());
    }),

  /** Faturas a partir de `from` (previsão das próximas, com recorrências ainda não lançadas). */
  listInvoices: protectedProcedure
    .input(z.object({ bankId: id, from: zCompetence, count: z.number().int().min(1).max(24).default(6) }))
    .query(async ({ ctx, input }) => {
      return listInvoices(await requireDb(), ctx.user.id, input.bankId, input.from, input.count, todayISO());
    }),

  /**
   * Paga a fatura (total ou parcial). Com conta de pagamento, desconta o
   * saldo dela; sem conta = pago por fora. Não cria despesa. Idempotente pelo
   * clientRequestId.
   */
  payInvoice: protectedProcedure
    .input(
      z.object({
        bankId: id,
        competence: zCompetence,
        amountCents: cents,
        paymentBankId: id.nullable().optional(),
        paidAt: zISODate,
        clientRequestId: z.string().min(8).max(64),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      return payInvoice(
        await requireDb(),
        ctx.user.id,
        { ...input, paymentBankId: input.paymentBankId ?? null },
        todayISO(),
      );
    }),

  /** Desfaz um pagamento (devolve o valor à conta, se tinha sido descontado). */
  deletePayment: protectedProcedure.input(z.object({ paymentId: id })).mutation(async ({ ctx, input }) => {
    if (!(await deletePayment(await requireDb(), ctx.user.id, input.paymentId, todayISO()))) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Pagamento não encontrado" });
    }
    return { ok: true };
  }),

  /**
   * Estorno, crédito ou ajuste na fatura. Estorno/crédito: valor positivo,
   * abate a fatura. Ajuste: valor com sinal (positivo cobra, negativo abate).
   */
  addCredit: protectedProcedure
    .input(
      z
        .object({
          bankId: id,
          competence: zCompetence,
          kind: z.enum(CARD_CREDIT_KINDS),
          amountCents: z.number().int().min(-1_000_000_000_00).max(1_000_000_000_00),
          description: z.string().trim().min(1).max(255),
          relatedExpenseId: id.nullable().optional(),
        })
        .refine((v) => (v.kind === "adjustment" ? v.amountCents !== 0 : v.amountCents > 0), {
          message: "Valor inválido",
        }),
    )
    .mutation(async ({ ctx, input }) => {
      return addCredit(
        await requireDb(),
        ctx.user.id,
        { ...input, relatedExpenseId: input.relatedExpenseId ?? null },
        todayISO(),
      );
    }),

  deleteCredit: protectedProcedure.input(z.object({ creditId: id })).mutation(async ({ ctx, input }) => {
    if (!(await deleteCredit(await requireDb(), ctx.user.id, input.creditId, todayISO()))) {
      throw new TRPCError({ code: "NOT_FOUND", message: "Lançamento não encontrado" });
    }
    return { ok: true };
  }),

  /**
   * Lê a fatura em PDF (base64, até 5 MB) e devolve a prévia. Não grava nada
   * e não guarda o arquivo. Mutation só pelo tamanho do corpo (JSON).
   */
  importPreview: protectedProcedure
    .input(z.object({ bankId: id, fileBase64: z.string().min(1).max(maxBase64), competence: zCompetence.optional() }))
    .mutation(async ({ ctx, input }) => {
      return importPreview(await requireDb(), ctx.user.id, input, todayISO());
    }),

  /** Grava os lançamentos confirmados na prévia (deduplicados pelo clientId). */
  importConfirm: protectedProcedure
    .input(z.object({ bankId: id, competence: zCompetence, items: z.array(importItem).min(1).max(500) }))
    .mutation(async ({ ctx, input }) => {
      return importConfirm(await requireDb(), ctx.user.id, input, todayISO());
    }),
});
