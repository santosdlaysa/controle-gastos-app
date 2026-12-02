import { addMonths, monthDiff, type Competence } from "../../shared/competence";
import { parseQuantity } from "../../shared/expense-utils";
import { splitInstallments } from "../../shared/money";
import type { Cents, Deduction, InstallmentRow, Recurrence, RecurrenceOccurrence } from "./types";
import { isEndPending } from "./income";

/**
 * Parcelamentos e dívidas: funções puras e determinísticas.
 *
 * Arredondamento: com o valor TOTAL informado, cada parcela recebe o total
 * dividido (truncado ao centavo) e a diferença vai para a ÚLTIMA parcela
 * (splitInstallments). Ex.: R$ 449,90 em 4x = 112,47 + 112,47 + 112,47 +
 * 112,49. A soma é sempre exatamente o total.
 */

/** Limites aceitos para um parcelamento (smallint no banco; UI até 120). */
export const MAX_INSTALLMENTS = 120;

export type InstallmentPlan = {
  /** Parcela inicial (1..total) */
  current: number;
  total: number;
  /** Competência da 1ª parcela */
  startMonth: Competence;
  /** Competência da última parcela */
  endMonth: Competence;
};

/** Plano a partir da parcela `current` lançada em `month`. */
export function installmentPlan(month: Competence, current: number, total: number): InstallmentPlan {
  const startMonth = addMonths(month, -(current - 1));
  return { current, total, startMonth, endMonth: addMonths(startMonth, total - 1) };
}

/**
 * Interpreta o texto legado "n/m" (apps antigos). Devolve null se não for
 * parcela válida (1 <= n <= m <= 999).
 */
export function planFromQuantity(quantity: string | null | undefined, month: Competence): InstallmentPlan | null {
  const parsed = parseQuantity(quantity?.trim());
  if (!parsed) return null;
  const { installmentCurrent: n, installmentTotal: m } = parsed;
  if (n < 1 || m < 1 || n > m || m > 999) return null;
  return installmentPlan(month, n, m);
}

/**
 * Valor de cada parcela (índice 0 = parcela 1), em centavos.
 * - 'perInstallment': todas iguais ao valor informado;
 * - 'total': divide o total, resto na última parcela.
 */
export function installmentAmounts(amountCents: Cents, total: number, mode: "perInstallment" | "total"): Cents[] {
  if (mode === "total") return splitInstallments(amountCents, total);
  return Array.from({ length: total }, () => amountCents);
}

// ─── Saldo restante e valor liberado ──────────────────────────────────────────

export type GroupStatus = {
  groupId: string;
  name: string;
  bank: string | null;
  paymentType: InstallmentRow["paymentType"];
  /** Valor mensal da parcela (o da última parcela lançada) */
  installmentCents: Cents;
  total: number;
  paidCount: number;
  remainingCount: number;
  remainingCents: Cents;
  endMonth: Competence;
  /** endMonth + 1: a partir dele o valor mensal fica livre */
  freedFromMonth: Competence;
};

/**
 * Situação de um parcelamento em `asOf`. Restante = parcelas de `asOf` em
 * diante que não estão pagas (parcelas ainda não lançadas contam com o valor
 * mensal). Parcelas de meses anteriores contam como pagas.
 */
export function groupStatus(rows: InstallmentRow[], asOf: Competence): GroupStatus {
  if (rows.length === 0) throw new Error("groupStatus: grupo vazio");
  const sorted = [...rows].sort((a, b) => a.installmentNumber - b.installmentNumber);
  const last = sorted[sorted.length - 1];
  const total = last.installmentTotal;
  const endMonth = last.installmentEndMonth;
  const startMonth = addMonths(endMonth, -(total - 1));
  const byNumber = new Map(sorted.map((r) => [r.installmentNumber, r]));
  const installmentCents = last.valueCents;

  let remainingCount = 0;
  let remainingCents = 0;
  for (let n = 1; n <= total; n++) {
    const month = addMonths(startMonth, n - 1);
    if (month < asOf) continue;
    const row = byNumber.get(n);
    if (row?.paid) continue;
    remainingCount += 1;
    remainingCents += row ? row.valueCents : installmentCents;
  }

  return {
    groupId: last.installmentGroupId,
    name: last.name,
    bank: last.bank,
    paymentType: last.paymentType,
    installmentCents,
    total,
    paidCount: total - remainingCount,
    remainingCount,
    remainingCents,
    endMonth,
    freedFromMonth: addMonths(endMonth, 1),
  };
}

/** Agrupa linhas por parcelamento e calcula a situação de cada um. */
export function groupStatuses(rows: InstallmentRow[], asOf: Competence): GroupStatus[] {
  const groups = new Map<string, InstallmentRow[]>();
  for (const r of rows) groups.set(r.installmentGroupId, [...(groups.get(r.installmentGroupId) ?? []), r]);
  return [...groups.values()]
    .map((g) => groupStatus(g, asOf))
    .sort((a, b) => a.endMonth.localeCompare(b.endMonth) || a.name.localeCompare(b.name));
}

/** Valor mensal liberado em `m`: parcelamentos cuja última parcela foi em m − 1. */
export function freedByInstallments(m: Competence, groups: GroupStatus[]): Cents {
  const prev = addMonths(m, -1);
  return groups.reduce((sum, g) => (g.endMonth === prev ? sum + g.installmentCents : sum), 0);
}

export type RecurrenceDebt = {
  recurrenceId: number;
  name: string;
  amountCents: Cents;
  remainingCount: number;
  remainingCents: Cents;
  endMonth: Competence;
  freedFromMonth: Competence;
};

/**
 * Recorrência com término (empréstimo, financiamento): restante de `asOf` até
 * o término, sem os meses pulados e sem as ocorrências já pagas.
 * `paid` = ocorrências materializadas e pagas (mês → true); `values` = valor
 * de cada ocorrência materializada (pode ter sido editado).
 */
export function recurrenceDebt(
  rec: Recurrence,
  asOf: Competence,
  materialized: Map<Competence, { valueCents: Cents; paid: boolean }>,
  skipped: ReadonlySet<Competence>,
): RecurrenceDebt | null {
  if (!rec.active || rec.endMonth == null || rec.endMonth < asOf) return null;
  const from = rec.startMonth > asOf ? rec.startMonth : asOf;
  let remainingCount = 0;
  let remainingCents = 0;
  for (let i = 0; i <= monthDiff(from, rec.endMonth); i++) {
    const m = addMonths(from, i);
    if (skipped.has(m)) continue;
    const occ = materialized.get(m);
    if (occ?.paid) continue;
    remainingCount += 1;
    remainingCents += occ ? occ.valueCents : rec.amountCents;
  }
  if (remainingCount === 0) return null;
  return {
    recurrenceId: rec.id,
    name: rec.name,
    amountCents: rec.amountCents,
    remainingCount,
    remainingCents,
    endMonth: rec.endMonth,
    freedFromMonth: addMonths(rec.endMonth, 1),
  };
}

export type DeductionDebt = {
  deductionId: number;
  description: string;
  amountCents: Cents;
  /** null = consignado sem término informado ("término pendente") */
  endMonth: Competence | null;
  remainingCount: number | null;
  remainingCents: Cents | null;
  freedFromMonth: Competence | null;
  endPending: boolean;
};

/**
 * Consignados e descontos parcelados ainda ativos em `asOf` (ou que começam
 * depois). Restante = valor × meses de `asOf` (ou do início) até o término.
 */
export function deductionDebts(deductions: Deduction[], asOf: Competence): DeductionDebt[] {
  return deductions
    .filter((d) => d.status !== "paused" && (d.nature === "consignado" || d.installmentTotal != null))
    .filter((d) => (d.endMonth == null ? isEndPending(d) : d.endMonth >= asOf))
    .map((d) => {
      if (d.endMonth == null) {
        return {
          deductionId: d.id,
          description: d.description,
          amountCents: d.amountCents,
          endMonth: null,
          remainingCount: null,
          remainingCents: null,
          freedFromMonth: null,
          endPending: true,
        };
      }
      const from = d.startMonth > asOf ? d.startMonth : asOf;
      const remainingCount = monthDiff(from, d.endMonth) + 1;
      return {
        deductionId: d.id,
        description: d.description,
        amountCents: d.amountCents,
        endMonth: d.endMonth,
        remainingCount,
        remainingCents: remainingCount * d.amountCents,
        freedFromMonth: addMonths(d.endMonth, 1),
        endPending: false,
      };
    });
}

export type FreedStep = { month: Competence; freedCents: Cents; cumulativeFreedCents: Cents };

/**
 * Linha do tempo do valor mensal liberado: em cada mês em que algo termina,
 * quanto passa a sobrar por mês (e o acumulado). Ordenada por mês.
 */
export function freedSchedule(items: { freedFromMonth: Competence | null; monthlyCents: Cents }[]): FreedStep[] {
  const byMonth = new Map<Competence, Cents>();
  for (const it of items) {
    if (!it.freedFromMonth || it.monthlyCents <= 0) continue;
    byMonth.set(it.freedFromMonth, (byMonth.get(it.freedFromMonth) ?? 0) + it.monthlyCents);
  }
  let cumulative = 0;
  return [...byMonth.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, freedCents]) => {
      cumulative += freedCents;
      return { month, freedCents, cumulativeFreedCents: cumulative };
    });
}

export type DebtsSummary = {
  asOf: Competence;
  installments: GroupStatus[];
  recurrences: RecurrenceDebt[];
  deductions: DeductionDebt[];
  /** Soma do restante conhecido (consignado sem término fica de fora) */
  totalRemainingCents: Cents;
  /** Quanto essas dívidas comprometem por mês hoje */
  monthlyCents: Cents;
  /** Valor mensal liberado conforme cada dívida termina */
  freedSchedule: FreedStep[];
};

/** Junta parcelamentos, recorrências com término e consignados. */
export function summarizeDebts(
  asOf: Competence,
  installments: GroupStatus[],
  recurrences: RecurrenceDebt[],
  deductions: DeductionDebt[],
): DebtsSummary {
  const open = installments.filter((g) => g.remainingCount > 0);
  const known = [
    ...open.map((g) => ({ remaining: g.remainingCents, monthly: g.installmentCents, freedFromMonth: g.freedFromMonth })),
    ...recurrences.map((r) => ({ remaining: r.remainingCents, monthly: r.amountCents, freedFromMonth: r.freedFromMonth })),
    ...deductions.map((d) => ({ remaining: d.remainingCents ?? 0, monthly: d.amountCents, freedFromMonth: d.freedFromMonth })),
  ];
  return {
    asOf,
    installments: open,
    recurrences,
    deductions,
    totalRemainingCents: known.reduce((s, k) => s + k.remaining, 0),
    monthlyCents: known.reduce((s, k) => s + k.monthly, 0),
    freedSchedule: freedSchedule(known.map((k) => ({ freedFromMonth: k.freedFromMonth, monthlyCents: k.monthly }))),
  };
}

/**
 * Dívidas de recorrências com término em `asOf`, a partir das ocorrências já
 * lançadas e dos meses pulados ("recurrenceId|mês").
 */
export function recurrenceDebts(
  recurrences: Recurrence[],
  asOf: Competence,
  occurrences: RecurrenceOccurrence[],
  skips: ReadonlySet<string>,
): RecurrenceDebt[] {
  return recurrences
    .filter((r) => r.active && r.endMonth != null && r.endMonth >= asOf)
    .map((r) => {
      const materialized = new Map(
        occurrences
          .filter((o) => o.recurrenceId === r.id && o.month >= asOf)
          .map((o) => [o.month, { valueCents: o.valueCents, paid: o.paid }]),
      );
      const skipped = new Set<Competence>();
      for (let m = asOf; m <= r.endMonth!; m = addMonths(m, 1)) if (skips.has(`${r.id}|${m}`)) skipped.add(m);
      return recurrenceDebt(r, asOf, materialized, skipped);
    })
    .filter((d): d is RecurrenceDebt => d != null);
}

/** Dívidas em `asOf`: parcelamentos, recorrências com término e consignados (planning.getDebts e projeção). */
export function debtsAt(
  asOf: Competence,
  data: {
    installments: InstallmentRow[];
    recurrences: Recurrence[];
    occurrences: RecurrenceOccurrence[];
    skips: ReadonlySet<string>;
    deductions: Deduction[];
  },
): DebtsSummary {
  return summarizeDebts(
    asOf,
    groupStatuses(data.installments, asOf),
    recurrenceDebts(data.recurrences, asOf, data.occurrences, data.skips),
    deductionDebts(data.deductions, asOf),
  );
}
