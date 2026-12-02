import { addMonths, clampDay, type Competence } from "../../shared/competence";
import type { Cents, Deduction, IncomeProfile, Revenue, RevenueReceipt, ValueStatus } from "./types";

/**
 * Renda: funções puras e determinísticas (sem banco, sem "hoje" implícito).
 *
 * Regra inviolável: desconto em folha NUNCA vira despesa nem saída da
 * projeção. Ele só altera o salário líquido (netSalaryFor).
 */

/**
 * Desconto ativo na competência `m`.
 * - 'paused': fora de todas as competências;
 * - 'active' e 'ended': pelo intervalo [startMonth, endMonth] (endMonth nulo =
 *   sem término). Encerrar um desconto grava o endMonth (o router preenche),
 *   então os meses em que ele valeu continuam ativos no histórico.
 */
export function isDeductionActive(d: Deduction, m: Competence): boolean {
  if (d.status === "paused") return false;
  if (d.startMonth > m) return false;
  return d.endMonth == null || m <= d.endMonth;
}

/** Último mês de um desconto parcelado (consignado com nº de parcelas). */
export function deductionEndMonth(startMonth: Competence, installmentTotal: number): Competence {
  return addMonths(startMonth, installmentTotal - 1);
}

/** Soma dos descontos ativos em `m`. */
export function activeDeductionsCents(m: Competence, deductions: Deduction[]): Cents {
  return deductions.reduce((sum, d) => (isDeductionActive(d, m) ? sum + d.amountCents : sum), 0);
}

/**
 * Salário líquido da competência `m`.
 * - modo 'gross': bruto − descontos ativos em `m`;
 * - modo 'net': o líquido informado em netReferenceMonth, ajustado pelos
 *   descontos que mudaram desde então:
 *   + descontos ativos na referência e inativos em `m` (valor liberado);
 *   − descontos inativos na referência e ativos em `m` (desconto novo).
 * Nunca negativo.
 */
export function netSalaryFor(m: Competence, income: IncomeProfile | null, deductions: Deduction[]): Cents {
  if (!income) return 0;
  if (income.salaryMode === "gross") {
    return Math.max(0, (income.grossSalaryCents ?? 0) - activeDeductionsCents(m, deductions));
  }
  const ref = income.netReferenceMonth ?? m;
  let net = income.salaryCents;
  for (const d of deductions) {
    const inRef = isDeductionActive(d, ref);
    const inM = isDeductionActive(d, m);
    if (inRef && !inM) net += d.amountCents;
    else if (!inRef && inM) net -= d.amountCents;
  }
  return Math.max(0, net);
}

/** Descontos que terminaram no mês anterior a `m`: valor liberado a partir de `m`. */
export function freedByDeductions(m: Competence, deductions: Deduction[]): { deductionId: number; amountCents: Cents }[] {
  const prev = addMonths(m, -1);
  return deductions
    .filter((d) => d.status !== "paused" && d.endMonth === prev && d.startMonth <= prev)
    .map((d) => ({ deductionId: d.id, amountCents: d.amountCents }));
}

/** Consignados ativos sem data final: entram nas projeções com "término pendente". */
export function isEndPending(d: Deduction): boolean {
  return d.nature === "consignado" && d.status === "active" && d.endMonth == null;
}

export type RevenueOccurrence = {
  revenueId: number;
  description: string;
  kind: Revenue["kind"];
  competence: Competence;
  /** Valor previsto (cadastro). */
  expectedCents: Cents;
  /** Valor que conta no mês: o recebido, se houver; senão o previsto. */
  amountCents: Cents;
  status: ValueStatus;
  received: boolean;
  receivedDate: string | null;
  expectedDate: string | null;
  isRestricted: boolean;
  bankId: number | null;
  balanceApplied: boolean;
};

/**
 * Ocorrências de receitas na competência `m`.
 * - recurring (ativa em m): recebida → efetivo; senão previsto (estimado se isEstimate);
 * - extra/extraordinary com competence = m: recebida → efetivo; senão
 *   confirmado (estimado se isEstimate).
 */
export function revenueOccurrencesFor(
  m: Competence,
  revenues: Revenue[],
  receipts: RevenueReceipt[],
): RevenueOccurrence[] {
  const out: RevenueOccurrence[] = [];
  for (const r of revenues) {
    const base = {
      revenueId: r.id,
      description: r.description,
      kind: r.kind,
      competence: m,
      expectedCents: r.amountCents,
      isRestricted: r.isRestricted,
      bankId: r.bankId,
    };
    if (r.kind === "recurring") {
      if (!r.startMonth || r.startMonth > m || (r.endMonth != null && m > r.endMonth)) continue;
      const receipt = receipts.find((x) => x.revenueId === r.id && x.competence === m);
      out.push({
        ...base,
        amountCents: receipt ? receipt.amountCents : r.amountCents,
        status: receipt ? "efetivo" : r.isEstimate ? "estimado" : "previsto",
        received: !!receipt,
        receivedDate: receipt?.receivedDate ?? null,
        expectedDate: r.dayOfMonth ? clampDay(m, r.dayOfMonth) : null,
        balanceApplied: receipt?.balanceApplied ?? false,
      });
    } else {
      if (r.competence !== m) continue;
      const received = r.receivedDate != null;
      out.push({
        ...base,
        amountCents: received ? (r.receivedAmountCents ?? r.amountCents) : r.amountCents,
        status: received ? "efetivo" : r.isEstimate ? "estimado" : "confirmado",
        received,
        receivedDate: r.receivedDate,
        expectedDate: r.expectedDate,
        balanceApplied: r.balanceApplied,
      });
    }
  }
  return out;
}

export type MonthIncome = {
  month: Competence;
  salaryMode: IncomeProfile["salaryMode"];
  grossSalaryCents: Cents | null;
  /** Descontos em folha ativos no mês (informativo: já estão fora do líquido). */
  deductionsCents: Cents;
  netSalaryCents: Cents;
  salaryDate: string | null;
  otherCents: Cents;
  /** budgets.incomeOverride do mês: substitui líquido + other. */
  overrideCents: Cents | null;
  /** Renda fixa que conta no mês: override ?? líquido + other. */
  baseCents: Cents;
  revenues: RevenueOccurrence[];
  /** Receitas que entram no fluxo bancário (exclui as restritas). */
  revenuesCents: Cents;
  /** Das receitas acima: já recebidas (efetivo) e ainda pendentes. */
  revenuesReceivedCents: Cents;
  revenuesPendingCents: Cents;
  /** Benefício restrito (vale + receitas restritas): fora do saldo bancário. */
  restrictedBenefitCents: Cents;
  /** Renda do mês que entra no fluxo bancário: base + receitas não restritas. */
  totalCents: Cents;
  freed: { deductionId: number; amountCents: Cents }[];
  endPendingDeductionIds: number[];
};

/**
 * Renda da competência `m`. Se houver override do mês, ele substitui
 * salário líquido + other (comportamento atual do app); receitas somam por
 * cima. Vale e receitas restritas ficam em restrictedBenefitCents.
 */
export function incomeFor(
  m: Competence,
  data: {
    income: IncomeProfile | null;
    deductions: Deduction[];
    revenues: Revenue[];
    receipts: RevenueReceipt[];
    overrideCents?: Cents | null;
  },
): MonthIncome {
  const { income, deductions } = data;
  const netSalaryCents = netSalaryFor(m, income, deductions);
  const otherCents = income?.otherCents ?? 0;
  const overrideCents = data.overrideCents ?? null;
  const baseCents = overrideCents ?? netSalaryCents + otherCents;

  const revenues = revenueOccurrencesFor(m, data.revenues, data.receipts);
  let revenuesReceivedCents = 0;
  let revenuesPendingCents = 0;
  let restrictedRevenueCents = 0;
  for (const r of revenues) {
    if (r.isRestricted) restrictedRevenueCents += r.amountCents;
    else if (r.received) revenuesReceivedCents += r.amountCents;
    else revenuesPendingCents += r.amountCents;
  }
  const revenuesCents = revenuesReceivedCents + revenuesPendingCents;

  return {
    month: m,
    salaryMode: income?.salaryMode ?? "net",
    grossSalaryCents: income?.grossSalaryCents ?? null,
    deductionsCents: activeDeductionsCents(m, deductions),
    netSalaryCents,
    salaryDate: income?.salaryDay ? clampDay(m, income.salaryDay) : null,
    otherCents,
    overrideCents,
    baseCents,
    revenues,
    revenuesCents,
    revenuesReceivedCents,
    revenuesPendingCents,
    restrictedBenefitCents: (income?.valeCents ?? 0) + restrictedRevenueCents,
    totalCents: baseCents + revenuesCents,
    freed: freedByDeductions(m, deductions),
    endPendingDeductionIds: deductions.filter((d) => isEndPending(d) && isDeductionActive(d, m)).map((d) => d.id),
  };
}
