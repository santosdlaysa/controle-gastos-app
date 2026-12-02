import { TRPCError } from "@trpc/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { banks } from "../drizzle/schema";
import { monthDiff, todayISO, zCompetence } from "../shared/competence";
import { centsToDecimal } from "../shared/money";
import { protectedProcedure, router } from "./_core/trpc";
import { getDb, type Db } from "./db";
import { createExpense } from "./expense-db";
import { MAX_INSTALLMENTS } from "./finance/installments";
import { MAX_PROJECTION_MONTHS } from "./finance/projection";
import { MAX_EXPENSE_CENTS, MAX_INTEREST_BPS, planPurchase, PurchaseError, type PurchaseInput } from "./finance/scenario";
import { simulatePurchase, toPurchaseBank } from "./planning-db";

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });
  return db;
}

/** Compra simulada. Valores em centavos inteiros; o banco nunca vem com userId. */
const purchaseInput = z.object({
  description: z.string().trim().min(1, "Informe o que vai comprar").max(255),
  category: z.string().min(1).max(100),
  /** Valor à vista; a parcela não pode passar de numeric(10,2) de expenses. */
  amountCents: z.number().int().positive().max(MAX_EXPENSE_CENTS),
  installments: z.number().int().min(1).max(MAX_INSTALLMENTS),
  bankId: z.number().int().positive().nullable().optional(),
  paymentType: z.enum(["debit", "credit"]).nullable().optional(),
  /** Juros ao mês em pontos-base (1,99% = 199). */
  interestBps: z.number().int().min(0).max(MAX_INTEREST_BPS).optional(),
  /** Competência da 1ª parcela; padrão: mês atual. */
  firstMonth: zCompetence.optional(),
});

function toPurchase(input: z.infer<typeof purchaseInput>, today: string): PurchaseInput {
  const current = today.slice(0, 7);
  const firstMonth = input.firstMonth ?? current;
  const offset = monthDiff(current, firstMonth);
  if (offset < 0 || offset >= MAX_PROJECTION_MONTHS) {
    throw new TRPCError({ code: "BAD_REQUEST", message: `A primeira parcela deve estar entre este mês e os próximos ${MAX_PROJECTION_MONTHS - 1} meses` });
  }
  return {
    description: input.description,
    category: input.category,
    amountCents: input.amountCents,
    installments: input.installments,
    bankId: input.bankId ?? null,
    paymentType: input.bankId == null ? null : (input.paymentType ?? null),
    interestBps: input.interestBps ?? 0,
    firstMonth,
  };
}

async function withPurchaseErrors<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof PurchaseError) throw new TRPCError({ code: "BAD_REQUEST", message: e.message });
    throw e;
  }
}

/**
 * Simulador "Posso comprar?" (docs/PLANO-EVOLUCAO.md, Fase 8). Os cálculos
 * ficam em server/finance/scenario.ts sobre o mesmo snapshot/projeção do
 * planejamento.
 */
export const simulationRouter = router({
  /**
   * Projeção com e sem a compra, diferenças mês a mês, impacto no orçamento e
   * nas metas, alertas novos e veredito. É `.mutation` SEM efeitos colaterais
   * (só lê o banco): o cenário não cabe bem numa URL de GET e não deve ficar
   * em cache. Nada é gravado.
   */
  run: protectedProcedure
    .input(z.object({ months: z.number().int().min(1).max(MAX_PROJECTION_MONTHS).optional(), purchase: purchaseInput }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const today = todayISO();
      const purchase = toPurchase(input.purchase, today);
      return withPurchaseErrors(() => simulatePurchase(db, ctx.user.id, today, purchase, input.months ?? 12));
    }),

  /**
   * Confirma a compra simulada: grava a despesa (parcelada, se for o caso)
   * com o mesmo plano que foi simulado. Idempotente por `clientRequestId`:
   * repetir devolve a compra já criada (`duplicate: true`).
   */
  confirmPurchase: protectedProcedure
    .input(z.object({ clientRequestId: z.string().min(8).max(64), purchase: purchaseInput }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const today = todayISO();
      const purchase = toPurchase(input.purchase, today);
      const userBanks = await db
        .select({ id: banks.id, name: banks.name, isCredit: banks.isCredit, creditLimit: banks.creditLimit, closingDay: banks.closingDay, dueDay: banks.dueDay })
        .from(banks)
        .where(eq(banks.userId, ctx.user.id));
      const plan = await withPurchaseErrors(async () => planPurchase(purchase, userBanks.map(toPurchaseBank), today));

      const result = await createExpense(
        ctx.user.id,
        {
          name: plan.description,
          category: plan.category,
          value: centsToDecimal(plan.amountMode === "total" ? plan.totalCents : plan.installmentCents),
          date: plan.date,
          month: plan.firstMonth,
          quantity: null,
          paid: false,
          source: "manual",
          clientId: `sim:${input.clientRequestId}`,
          bank: plan.bankName,
          paymentType: plan.paymentType,
          expenseType: null,
          debtorId: null,
        },
        plan.installments > 1 ? { total: plan.installments, current: 1, amountMode: plan.amountMode } : undefined,
      );
      return { id: result.id, duplicate: result.duplicate, installments: plan.installments, totalCents: plan.totalCents };
    }),
});
