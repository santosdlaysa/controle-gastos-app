import { TRPCError } from "@trpc/server";
import { and, eq, gte, isNull, lte, ne, or } from "drizzle-orm";
import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { banks, incomes, payrollDeductions, revenueReceipts, revenues, DEDUCTION_NATURES, DEDUCTION_STATUSES, REVENUE_KINDS } from "../drizzle/schema";
import { centsToDecimal, toDecimal } from "../shared/money";
import { addMonths, todayISO, zCompetence, zISODate, type Competence } from "../shared/competence";
import { getIncome, upsertIncome } from "./expense-db";
import { adjustDebitBalanceById } from "./bank-balance";
import { getDb, type Db, type DbTx } from "./db";
import { deductionEndMonth, incomeFor, isEndPending, netSalaryFor } from "./finance/income";
import {
  loadDeductions,
  loadIncomeOverride,
  loadIncomeProfile,
  loadRevenueReceipts,
  loadRevenues,
  toDeduction,
  toRevenue,
  toRevenueReceipt,
} from "./finance/loader";
import { assertOwned } from "./finance/ownership";

/**
 * Renda (Fase 2). Procedures antigas (get/update) seguem compatíveis com os
 * apps já instalados (valores em reais). Procedures novas usam centavos
 * inteiros em campos *Cents.
 */

const zCents = z.number().int();
const zPositiveCents = zCents.positive().max(999_999_999_999);
const zDay = z.number().int().min(1).max(31);

async function requireDb(): Promise<Db> {
  const db = await getDb();
  if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });
  return db;
}

const currentMonth = (): Competence => todayISO().slice(0, 7);
const badRequest = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });

/**
 * No modo bruto, incomes.salary guarda o líquido do mês atual (bruto −
 * descontos ativos), para que as telas que ainda leem `salary` mostrem o
 * líquido correto. Chamado sempre que o perfil ou um desconto muda.
 */
async function syncGrossNet(tx: DbTx, userId: number): Promise<void> {
  const profile = await loadIncomeProfile(tx, userId);
  if (!profile || profile.salaryMode !== "gross") return;
  const month = currentMonth();
  const net = netSalaryFor(month, profile, await loadDeductions(tx, userId));
  await tx
    .update(incomes)
    .set({ salary: centsToDecimal(net), netReferenceMonth: month, updatedAt: new Date() })
    .where(eq(incomes.userId, userId));
}

/** Conta de destino: precisa ser do usuário e não pode ser cartão de crédito. */
async function assertDepositBank(db: Db | DbTx, bankId: number, userId: number): Promise<void> {
  await assertOwned(db, banks, bankId, userId, "Conta não encontrada");
  const [bank] = await db.select({ isCredit: banks.isCredit }).from(banks).where(eq(banks.id, bankId)).limit(1);
  if (bank?.isCredit) throw badRequest("Escolha uma conta (não um cartão de crédito) para receber o valor");
}

const deductionInput = z.object({
  id: z.number().int().positive().optional(),
  description: z.string().trim().min(1).max(100),
  nature: z.enum(DEDUCTION_NATURES),
  amountCents: zPositiveCents,
  startMonth: zCompetence,
  endMonth: zCompetence.nullable().optional(),
  installmentTotal: z.number().int().min(1).max(420).nullable().optional(),
  status: z.enum(DEDUCTION_STATUSES).default("active"),
  notes: z.string().trim().max(255).nullable().optional(),
});

const revenueInput = z.object({
  id: z.number().int().positive().optional(),
  description: z.string().trim().min(1).max(120),
  kind: z.enum(REVENUE_KINDS),
  amountCents: zPositiveCents,
  isEstimate: z.boolean().default(false),
  isRestricted: z.boolean().default(false),
  bankId: z.number().int().positive().nullable().optional(),
  // extra / extraordinary
  competence: zCompetence.nullable().optional(),
  expectedDate: zISODate.nullable().optional(),
  // recurring
  startMonth: zCompetence.nullable().optional(),
  endMonth: zCompetence.nullable().optional(),
  dayOfMonth: zDay.nullable().optional(),
});

export const incomeRouter = router({
  get: protectedProcedure.query(async ({ ctx }) => {
    return getIncome(ctx.user.id);
  }),

  update: protectedProcedure
    .input(
      z.object({
        salary: z.number().min(0),
        vale: z.number().min(0),
        other: z.number().min(0),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await upsertIncome(ctx.user.id, {
        salary: toDecimal(input.salary),
        vale: toDecimal(input.vale),
        other: toDecimal(input.other),
      });
      return { success: true };
    }),

  /** Perfil detalhado: modo do salário (líquido/bruto), dia, conta, benefício e outros. */
  updateProfile: protectedProcedure
    .input(
      z.object({
        salaryMode: z.enum(["net", "gross"]).optional(),
        grossSalaryCents: zCents.min(0).nullable().optional(),
        netCents: zCents.min(0).optional(),
        valeCents: zCents.min(0).optional(),
        otherCents: zCents.min(0).optional(),
        salaryDay: zDay.nullable().optional(),
        salaryBankId: z.number().int().positive().nullable().optional(),
        benefitDay: zDay.nullable().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const userId = ctx.user.id;
      if (input.salaryBankId != null) await assertDepositBank(db, input.salaryBankId, userId);

      await db.transaction(async (tx) => {
        const existing = await loadIncomeProfile(tx, userId);
        const mode = input.salaryMode ?? existing?.salaryMode ?? "net";
        if (mode === "gross" && (input.grossSalaryCents ?? existing?.grossSalaryCents) == null) {
          throw badRequest("Informe o salário bruto");
        }
        const set: Partial<typeof incomes.$inferInsert> = { salaryMode: mode, updatedAt: new Date() };
        if (input.grossSalaryCents !== undefined) {
          set.grossSalary = input.grossSalaryCents == null ? null : centsToDecimal(input.grossSalaryCents);
        }
        if (input.netCents !== undefined && mode === "net") {
          set.salary = centsToDecimal(input.netCents);
          if (!existing || existing.salaryCents !== input.netCents || existing.netReferenceMonth == null) {
            set.netReferenceMonth = currentMonth();
          }
        }
        if (input.valeCents !== undefined) set.vale = centsToDecimal(input.valeCents);
        if (input.otherCents !== undefined) set.other = centsToDecimal(input.otherCents);
        if (input.salaryDay !== undefined) set.salaryDay = input.salaryDay;
        if (input.salaryBankId !== undefined) set.salaryBankId = input.salaryBankId;
        if (input.benefitDay !== undefined) set.benefitDay = input.benefitDay;

        await tx
          .insert(incomes)
          .values({ userId, netReferenceMonth: currentMonth(), ...set })
          .onConflictDoUpdate({ target: incomes.userId, set });
        await syncGrossNet(tx, userId);
      });
      return { success: true };
    }),

  /** Renda calculada da competência: líquido, descontos, receitas previstas x recebidas, benefício. */
  getSummary: protectedProcedure.input(z.object({ month: zCompetence })).query(async ({ ctx, input }) => {
    const db = await requireDb();
    const userId = ctx.user.id;
    const [income, deductions, revs, receipts, overrideCents] = await Promise.all([
      loadIncomeProfile(db, userId),
      loadDeductions(db, userId),
      loadRevenues(db, userId),
      loadRevenueReceipts(db, userId),
      loadIncomeOverride(db, userId, input.month),
    ]);
    return incomeFor(input.month, { income, deductions, revenues: revs, receipts, overrideCents });
  }),

  // ─── Descontos em folha ───────────────────────────────────────────────────

  listDeductions: protectedProcedure.query(async ({ ctx }) => {
    const db = await requireDb();
    const list = await loadDeductions(db, ctx.user.id);
    return list.map((d) => ({ ...d, endPending: isEndPending(d) }));
  }),

  upsertDeduction: protectedProcedure.input(deductionInput).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    const userId = ctx.user.id;
    const row = await db.transaction(async (tx) => {
      const [existing] = input.id
        ? await tx
            .select({ status: payrollDeductions.status, endMonth: payrollDeductions.endMonth })
            .from(payrollDeductions)
            .where(and(eq(payrollDeductions.id, input.id), eq(payrollDeductions.userId, userId)))
            .limit(1)
        : [];
      if (input.id && !existing) throw new TRPCError({ code: "NOT_FOUND", message: "Desconto não encontrado" });

      let endMonth = input.endMonth ?? null;
      if (input.installmentTotal) endMonth = deductionEndMonth(input.startMonth, input.installmentTotal);
      // Encerrado: vale no máximo até o mês passado (ou até o término já gravado,
      // se ele já estava encerrado). Os meses anteriores continuam no histórico.
      // Vale também com nº de parcelas: quitar antes do fim encerra o desconto.
      if (input.status === "ended" && (endMonth == null || input.installmentTotal)) {
        const last = existing?.status === "ended" && existing.endMonth ? existing.endMonth : addMonths(currentMonth(), -1);
        const cap = last < input.startMonth ? input.startMonth : last;
        if (endMonth == null || endMonth > cap) endMonth = cap;
      }
      if (endMonth != null && endMonth < input.startMonth) {
        throw badRequest("O término não pode ser antes do início");
      }
      const values = {
        description: input.description,
        nature: input.nature,
        amount: centsToDecimal(input.amountCents),
        startMonth: input.startMonth,
        endMonth,
        installmentTotal: input.installmentTotal ?? null,
        status: input.status,
        notes: input.notes ?? null,
      };

      let saved;
      if (input.id) {
        [saved] = await tx
          .update(payrollDeductions)
          .set({ ...values, updatedAt: new Date() })
          .where(and(eq(payrollDeductions.id, input.id), eq(payrollDeductions.userId, userId)))
          .returning();
        if (!saved) throw new TRPCError({ code: "NOT_FOUND", message: "Desconto não encontrado" });
      } else {
        [saved] = await tx.insert(payrollDeductions).values({ userId, ...values }).returning();
      }
      await syncGrossNet(tx, userId);
      return saved;
    });
    const d = toDeduction(row);
    return { ...d, endPending: isEndPending(d) };
  }),

  deleteDeduction: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const userId = ctx.user.id;
      await db.transaction(async (tx) => {
        const deleted = await tx
          .delete(payrollDeductions)
          .where(and(eq(payrollDeductions.id, input.id), eq(payrollDeductions.userId, userId)))
          .returning({ id: payrollDeductions.id });
        if (deleted.length === 0) throw new TRPCError({ code: "NOT_FOUND", message: "Desconto não encontrado" });
        await syncGrossNet(tx, userId);
      });
      return { success: true };
    }),

  // ─── Receitas ─────────────────────────────────────────────────────────────

  /** Receitas (com os recebimentos das recorrentes). `from`/`to` filtram por competência. */
  listRevenues: protectedProcedure
    .input(z.object({ from: zCompetence.optional(), to: zCompetence.optional() }).optional())
    .query(async ({ ctx, input }) => {
      const db = await requireDb();
      const userId = ctx.user.id;
      const from = input?.from;
      const to = input?.to;
      const rows = await db
        .select()
        .from(revenues)
        .where(
          and(
            eq(revenues.userId, userId),
            or(
              // avulsas: competência dentro do intervalo
              and(
                ne(revenues.kind, "recurring"),
                from ? gte(revenues.competence, from) : undefined,
                to ? lte(revenues.competence, to) : undefined,
              ),
              // recorrentes: vigência cruza o intervalo
              and(
                eq(revenues.kind, "recurring"),
                to ? lte(revenues.startMonth, to) : undefined,
                from ? or(isNull(revenues.endMonth), gte(revenues.endMonth, from)) : undefined,
              ),
            ),
          ),
        )
        .orderBy(revenues.id);
      const receipts = (await loadRevenueReceipts(db, userId)).filter(
        (r) => (!from || r.competence >= from) && (!to || r.competence <= to),
      );
      return rows.map((row) => ({
        ...toRevenue(row),
        receipts: receipts.filter((r) => r.revenueId === row.id),
      }));
    }),

  upsertRevenue: protectedProcedure.input(revenueInput).mutation(async ({ ctx, input }) => {
    const db = await requireDb();
    const userId = ctx.user.id;
    if (input.bankId != null) await assertDepositBank(db, input.bankId, userId);

    const recurring = input.kind === "recurring";
    let shape;
    if (recurring) {
      if (!input.startMonth) throw badRequest("Informe o mês de início da receita recorrente");
      if (input.endMonth && input.endMonth < input.startMonth) throw badRequest("O término não pode ser antes do início");
      shape = {
        competence: null,
        expectedDate: null,
        startMonth: input.startMonth,
        endMonth: input.endMonth ?? null,
        dayOfMonth: input.dayOfMonth ?? null,
      };
    } else {
      const competence = input.competence ?? input.expectedDate?.slice(0, 7);
      if (!competence) throw badRequest("Informe o mês ou a data prevista da receita");
      if (input.expectedDate && input.expectedDate.slice(0, 7) !== competence) {
        throw badRequest("A data prevista deve estar no mês da receita");
      }
      shape = { competence, expectedDate: input.expectedDate ?? null, startMonth: null, endMonth: null, dayOfMonth: null };
    }
    const values = {
      description: input.description,
      kind: input.kind,
      amount: centsToDecimal(input.amountCents),
      isEstimate: input.isEstimate,
      isRestricted: input.isRestricted,
      bankId: input.bankId ?? null,
      ...shape,
    };

    if (!input.id) {
      const [row] = await db.insert(revenues).values({ userId, ...values }).returning();
      return toRevenue(row);
    }
    const [existing] = await db
      .select({ kind: revenues.kind })
      .from(revenues)
      .where(and(eq(revenues.id, input.id), eq(revenues.userId, userId)))
      .limit(1);
    if (!existing) throw new TRPCError({ code: "NOT_FOUND", message: "Receita não encontrada" });
    if ((existing.kind === "recurring") !== recurring) {
      throw badRequest("Não é possível trocar uma receita recorrente por avulsa (ou o contrário). Exclua e cadastre de novo.");
    }
    if (recurring) {
      // Recebimentos fora da nova vigência sumiriam da tela, com o saldo ainda somado
      const receipts = await db
        .select({ competence: revenueReceipts.competence })
        .from(revenueReceipts)
        .where(and(eq(revenueReceipts.revenueId, input.id), eq(revenueReceipts.userId, userId)));
      const outside = receipts.some(
        (r) => r.competence < shape.startMonth! || (shape.endMonth != null && r.competence > shape.endMonth),
      );
      if (outside) {
        throw badRequest("Há recebimentos fora do novo período. Desfaça esses recebimentos antes de mudar o início ou o término.");
      }
    }
    const [row] = await db
      .update(revenues)
      .set({ ...values, updatedAt: new Date() })
      .where(and(eq(revenues.id, input.id), eq(revenues.userId, userId)))
      .returning();
    return toRevenue(row);
  }),

  /** Exclui a receita e os recebimentos; o que foi somado a saldos é estornado. */
  deleteRevenue: protectedProcedure
    .input(z.object({ id: z.number().int().positive() }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const userId = ctx.user.id;
      await db.transaction(async (tx) => {
        const [rev] = await tx
          .delete(revenues)
          .where(and(eq(revenues.id, input.id), eq(revenues.userId, userId)))
          .returning();
        if (!rev) throw new TRPCError({ code: "NOT_FOUND", message: "Receita não encontrada" });
        if (rev.appliedBankId != null && rev.receivedAmount != null) {
          await adjustDebitBalanceById(tx, userId, rev.appliedBankId, -toRevenue(rev).receivedAmountCents!);
        }
        const receipts = await tx
          .delete(revenueReceipts)
          .where(and(eq(revenueReceipts.revenueId, rev.id), eq(revenueReceipts.userId, userId)))
          .returning();
        for (const r of receipts) {
          if (r.appliedBankId != null) {
            await adjustDebitBalanceById(tx, userId, r.appliedBankId, -toRevenueReceipt(r).amountCents);
          }
        }
      });
      return { success: true };
    }),

  /**
   * Marca a receita como recebida (recorrente: na competência informada).
   * Com adjustBalance, soma o valor ao saldo da conta da receita na mesma
   * transação. Benefício restrito nunca altera saldo bancário.
   */
  markReceived: protectedProcedure
    .input(
      z.object({
        revenueId: z.number().int().positive(),
        competence: zCompetence.optional(),
        receivedDate: zISODate,
        amountCents: zPositiveCents,
        adjustBalance: z.boolean(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const userId = ctx.user.id;
      return db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(revenues)
          .where(and(eq(revenues.id, input.revenueId), eq(revenues.userId, userId)))
          .limit(1)
          // Trava a receita: dois pedidos simultâneos não somam (nem estornam) o saldo duas vezes
          .for("update");
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Receita não encontrada" });
        const rev = toRevenue(row);

        let applied = false;
        const applyBalance = async () => {
          if (!input.adjustBalance || rev.isRestricted || rev.bankId == null) return null;
          // A conta pode ter virado cartão de crédito depois do cadastro da receita
          const [bank] = await tx
            .select({ isCredit: banks.isCredit })
            .from(banks)
            .where(and(eq(banks.id, rev.bankId), eq(banks.userId, userId)))
            .limit(1);
          if (!bank || bank.isCredit) return null;
          applied = await adjustDebitBalanceById(tx, userId, rev.bankId, input.amountCents);
          return applied ? rev.bankId : null;
        };

        if (rev.kind === "recurring") {
          const competence = input.competence;
          if (!competence) throw badRequest("Informe a competência do recebimento");
          if (!rev.startMonth || competence < rev.startMonth || (rev.endMonth && competence > rev.endMonth)) {
            throw badRequest("A receita não está vigente nessa competência");
          }
          const inserted = await tx
            .insert(revenueReceipts)
            .values({
              userId,
              revenueId: rev.id,
              competence,
              receivedDate: input.receivedDate,
              amount: centsToDecimal(input.amountCents),
            })
            .onConflictDoNothing()
            .returning({ id: revenueReceipts.id });
          if (inserted.length === 0) {
            throw new TRPCError({ code: "CONFLICT", message: "Essa receita já foi marcada como recebida nesse mês" });
          }
          const appliedBankId = await applyBalance();
          if (appliedBankId != null) {
            await tx.update(revenueReceipts).set({ appliedBankId }).where(eq(revenueReceipts.id, inserted[0].id));
          }
        } else {
          if (rev.receivedDate != null) {
            throw new TRPCError({ code: "CONFLICT", message: "Essa receita já foi marcada como recebida" });
          }
          const appliedBankId = await applyBalance();
          await tx
            .update(revenues)
            .set({
              receivedDate: input.receivedDate,
              receivedAmount: centsToDecimal(input.amountCents),
              appliedBankId,
              updatedAt: new Date(),
            })
            .where(eq(revenues.id, rev.id));
        }
        return { success: true, balanceApplied: applied };
      });
    }),

  /** Desfaz o recebimento; estorna o saldo se ele tinha sido aplicado. */
  unmarkReceived: protectedProcedure
    .input(z.object({ revenueId: z.number().int().positive(), competence: zCompetence.optional() }))
    .mutation(async ({ ctx, input }) => {
      const db = await requireDb();
      const userId = ctx.user.id;
      await db.transaction(async (tx) => {
        const [row] = await tx
          .select()
          .from(revenues)
          .where(and(eq(revenues.id, input.revenueId), eq(revenues.userId, userId)))
          .limit(1)
          // Trava a receita: dois pedidos simultâneos não somam (nem estornam) o saldo duas vezes
          .for("update");
        if (!row) throw new TRPCError({ code: "NOT_FOUND", message: "Receita não encontrada" });
        const notReceived = () => new TRPCError({ code: "NOT_FOUND", message: "Recebimento não encontrado" });

        if (row.kind === "recurring") {
          if (!input.competence) throw badRequest("Informe a competência do recebimento");
          const [receipt] = await tx
            .delete(revenueReceipts)
            .where(
              and(
                eq(revenueReceipts.revenueId, row.id),
                eq(revenueReceipts.userId, userId),
                eq(revenueReceipts.competence, input.competence),
              ),
            )
            .returning();
          if (!receipt) throw notReceived();
          if (receipt.appliedBankId != null) {
            await adjustDebitBalanceById(tx, userId, receipt.appliedBankId, -toRevenueReceipt(receipt).amountCents);
          }
        } else {
          const rev = toRevenue(row);
          if (rev.receivedDate == null) throw notReceived();
          if (row.appliedBankId != null && rev.receivedAmountCents != null) {
            await adjustDebitBalanceById(tx, userId, row.appliedBankId, -rev.receivedAmountCents);
          }
          await tx
            .update(revenues)
            .set({ receivedDate: null, receivedAmount: null, appliedBankId: null, updatedAt: new Date() })
            .where(eq(revenues.id, row.id));
        }
      });
      return { success: true };
    }),
});
