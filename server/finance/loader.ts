import { and, asc, eq, gte, inArray, isNotNull } from "drizzle-orm";
import {
  budgets,
  expenseRecurrences,
  expenseRecurrenceSkips,
  expenses,
  incomes,
  payrollDeductions,
  revenueReceipts,
  revenues,
  type DbExpenseRecurrence,
  type DbIncome,
  type DbPayrollDeduction,
  type DbRevenue,
  type DbRevenueReceipt,
} from "../../drizzle/schema";
import { toCents } from "../../shared/money";
import type { Competence } from "../../shared/competence";
import type { Db, DbTx } from "../db";
import type {
  Cents,
  Deduction,
  IncomeProfile,
  InstallmentRow,
  Recurrence,
  RecurrenceOccurrence,
  Revenue,
  RevenueReceipt,
} from "./types";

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

export function toRecurrence(row: DbExpenseRecurrence): Recurrence {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    amountCents: toCents(row.amount),
    amountIsEstimate: row.amountIsEstimate,
    dayOfMonth: row.dayOfMonth,
    startMonth: row.startMonth,
    endMonth: row.endMonth,
    paymentType: row.paymentType,
    paidWithBenefit: row.paidWithBenefit,
    bankId: row.bankId,
    expenseType: row.expenseType,
    active: row.active,
  };
}

export async function loadRecurrences(db: Db | DbTx, userId: number): Promise<Recurrence[]> {
  const rows = await db
    .select()
    .from(expenseRecurrences)
    .where(eq(expenseRecurrences.userId, userId))
    .orderBy(asc(expenseRecurrences.startMonth), asc(expenseRecurrences.id));
  return rows.map(toRecurrence);
}

/** Parcelas dos parcelamentos que terminam em `asOf` ou depois. */
export async function loadOpenInstallmentRows(db: Db | DbTx, userId: number, asOf: Competence): Promise<InstallmentRow[]> {
  const rows = await db
    .select({
      id: expenses.id,
      name: expenses.name,
      month: expenses.month,
      value: expenses.value,
      paid: expenses.paid,
      installmentGroupId: expenses.installmentGroupId,
      installmentNumber: expenses.installmentNumber,
      installmentTotal: expenses.installmentTotal,
      installmentEndMonth: expenses.installmentEndMonth,
      bank: expenses.bank,
      paymentType: expenses.paymentType,
    })
    .from(expenses)
    .where(
      and(
        eq(expenses.userId, userId),
        isNotNull(expenses.installmentGroupId),
        gte(expenses.installmentEndMonth, asOf),
      ),
    );
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    month: r.month,
    valueCents: toCents(r.value),
    paid: r.paid ?? false,
    installmentGroupId: r.installmentGroupId!,
    installmentNumber: r.installmentNumber!,
    installmentTotal: r.installmentTotal!,
    installmentEndMonth: r.installmentEndMonth!,
    bank: r.bank,
    paymentType: r.paymentType,
  }));
}

/** Meses pulados das recorrências `ids` de `fromMonth` em diante, no formato "recurrenceId|mês". */
export async function loadRecurrenceSkips(db: Db | DbTx, ids: number[], fromMonth: Competence): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  // A tabela de pulos não tem userId: quem chama passa só ids de regras do usuário
  const rows = await db
    .select()
    .from(expenseRecurrenceSkips)
    .where(and(inArray(expenseRecurrenceSkips.recurrenceId, ids), gte(expenseRecurrenceSkips.month, fromMonth)));
  return new Set(rows.map((s) => `${s.recurrenceId}|${s.month}`));
}

/** Ocorrências já lançadas e meses pulados das recorrências `ids` (do usuário), de `fromMonth` em diante. */
export async function loadRecurrenceActivity(
  db: Db | DbTx,
  userId: number,
  ids: number[],
  fromMonth: Competence,
): Promise<{ occurrences: RecurrenceOccurrence[]; skips: Set<string> }> {
  if (ids.length === 0) return { occurrences: [], skips: new Set() };
  const [occurrences, skips] = await Promise.all([
    db
      .select({ recurrenceId: expenses.recurrenceId, month: expenses.month, value: expenses.value, paid: expenses.paid })
      .from(expenses)
      .where(
        and(
          eq(expenses.userId, userId),
          isNotNull(expenses.recurrenceId),
          inArray(expenses.recurrenceId, ids),
          gte(expenses.month, fromMonth),
        ),
      ),
    loadRecurrenceSkips(db, ids, fromMonth),
  ]);
  return {
    occurrences: occurrences.map((o) => ({
      recurrenceId: o.recurrenceId!,
      month: o.month,
      valueCents: toCents(o.value),
      paid: o.paid ?? false,
    })),
    skips,
  };
}
