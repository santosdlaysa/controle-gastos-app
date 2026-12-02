import { and, asc, eq } from "drizzle-orm";
import {
  budgets,
  incomes,
  payrollDeductions,
  revenueReceipts,
  revenues,
  type DbIncome,
  type DbPayrollDeduction,
  type DbRevenue,
  type DbRevenueReceipt,
} from "../../drizzle/schema";
import { toCents } from "../../shared/money";
import type { Competence } from "../../shared/competence";
import type { Db, DbTx } from "../db";
import type { Cents, Deduction, IncomeProfile, Revenue, RevenueReceipt } from "./types";

/**
 * Leitura do banco para o serviço financeiro. As funções puras
 * (income.ts etc.) recebem só os tipos de types.ts, nunca linhas do Drizzle.
 * Todas as consultas filtram por userId.
 */

export function toIncomeProfile(row: DbIncome): IncomeProfile {
  return {
    salaryCents: toCents(row.salary),
    valeCents: toCents(row.vale),
    otherCents: toCents(row.other),
    grossSalaryCents: row.grossSalary == null ? null : toCents(row.grossSalary),
    salaryMode: row.salaryMode === "gross" ? "gross" : "net",
    netReferenceMonth: row.netReferenceMonth,
    salaryDay: row.salaryDay,
    salaryBankId: row.salaryBankId,
    benefitDay: row.benefitDay,
  };
}

export function toDeduction(row: DbPayrollDeduction): Deduction {
  return {
    id: row.id,
    description: row.description,
    nature: row.nature as Deduction["nature"],
    amountCents: toCents(row.amount),
    startMonth: row.startMonth,
    endMonth: row.endMonth,
    installmentTotal: row.installmentTotal,
    status: row.status as Deduction["status"],
    notes: row.notes,
  };
}

export function toRevenue(row: DbRevenue): Revenue {
  return {
    id: row.id,
    description: row.description,
    kind: row.kind as Revenue["kind"],
    amountCents: toCents(row.amount),
    isEstimate: row.isEstimate,
    isRestricted: row.isRestricted,
    bankId: row.bankId,
    competence: row.competence,
    expectedDate: row.expectedDate,
    receivedDate: row.receivedDate,
    receivedAmountCents: row.receivedAmount == null ? null : toCents(row.receivedAmount),
    balanceApplied: row.appliedBankId != null,
    startMonth: row.startMonth,
    endMonth: row.endMonth,
    dayOfMonth: row.dayOfMonth,
  };
}

export function toRevenueReceipt(row: DbRevenueReceipt): RevenueReceipt {
  return {
    id: row.id,
    revenueId: row.revenueId,
    competence: row.competence,
    receivedDate: row.receivedDate,
    amountCents: toCents(row.amount),
    balanceApplied: row.appliedBankId != null,
  };
}

export async function loadIncomeProfile(db: Db | DbTx, userId: number): Promise<IncomeProfile | null> {
  const [row] = await db.select().from(incomes).where(eq(incomes.userId, userId)).limit(1);
  return row ? toIncomeProfile(row) : null;
}

export async function loadDeductions(db: Db | DbTx, userId: number): Promise<Deduction[]> {
  const rows = await db
    .select()
    .from(payrollDeductions)
    .where(eq(payrollDeductions.userId, userId))
    .orderBy(asc(payrollDeductions.startMonth), asc(payrollDeductions.id));
  return rows.map(toDeduction);
}

export async function loadRevenues(db: Db | DbTx, userId: number): Promise<Revenue[]> {
  const rows = await db.select().from(revenues).where(eq(revenues.userId, userId)).orderBy(asc(revenues.id));
  return rows.map(toRevenue);
}

export async function loadRevenueReceipts(db: Db | DbTx, userId: number): Promise<RevenueReceipt[]> {
  const rows = await db
    .select()
    .from(revenueReceipts)
    .where(eq(revenueReceipts.userId, userId))
    .orderBy(asc(revenueReceipts.competence));
  return rows.map(toRevenueReceipt);
}

/** Renda específica do mês (budgets.incomeOverride), se houver. */
export async function loadIncomeOverride(db: Db | DbTx, userId: number, month: Competence): Promise<Cents | null> {
  const [row] = await db
    .select({ incomeOverride: budgets.incomeOverride })
    .from(budgets)
    .where(and(eq(budgets.userId, userId), eq(budgets.month, month)))
    .limit(1);
  return row?.incomeOverride == null ? null : toCents(row.incomeOverride);
}
