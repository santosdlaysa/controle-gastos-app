import { addMonths, competenceLabel, monthDiff, type Competence } from "../../shared/competence";
import { formatBRL, fromCents, splitInstallments } from "../../shared/money";
import { computeAlerts } from "./alerts";
import { budgetStatus, type BudgetExpense } from "./budget";
import { hasCycle, invoiceCompetence } from "./card";
import { occurrenceDate, occurrencesFor } from "./materialize";
import { currentBudgetStatus } from "./projection";
import type {
  Alert,
  Cents,
  FinanceSnapshot,
  InstallmentRow,
  PaymentType,
  ProjectionMonth,
  SnapshotBank,
  SnapshotExpense,
} from "./types";

/**
 * Simulador "Posso comprar?" (docs/PLANO-EVOLUCAO.md, Fase 8). Funções puras:
 * a compra vira linhas em memória sobre o mesmo FinanceSnapshot e passa pelo
 * MESMO projectMonths da Fase 5. Nada é gravado.
 */

/** Juros ao mês em pontos-base (1,99% = 199). Acima de 20% a.m. é recusado. */
export const MAX_INTEREST_BPS = 2_000;
/** Maior valor que cabe numa despesa (expenses.value é numeric(10,2)). */
export const MAX_EXPENSE_CENTS = 9_999_999_999;

export type PurchaseInput = {
  description: string;
  category: string;
  /** Valor à vista (sem juros), em centavos. */
  amountCents: Cents;
  installments: number;
  /** Conta ou cartão (opcional: sem conta = dinheiro, empréstimo...). */
  bankId: number | null;
  /** 'credit' exige um cartão; sem conta é sempre null. */
  paymentType: PaymentType | null;
  /** Juros ao mês em pontos-base (0 = sem juros). */
  interestBps: number;
  /** Competência da 1ª parcela (expenses.month). */
  firstMonth: Competence;
};

export type PurchaseBank = Pick<SnapshotBank, "id" | "name" | "isCard" | "closingDay" | "dueDay">;

export type PurchaseItem = {
  number: number;
  /** Competência da despesa (orçamento do mês). */
  month: Competence;
  /** Competência da fatura (só no crédito de um cartão; legado sem ciclo = mês da despesa). */
  invoiceMonth: Competence | null;
  amountCents: Cents;
};

export type PurchasePlan = {
  description: string;
  category: string;
  bankId: number | null;
  bankName: string | null;
  paymentType: PaymentType | null;
  /** Compra no crédito de um cartão: entra pela fatura (R1). */
  onCard: boolean;
  /** Data da compra gravada na despesa (ISO, meio-dia UTC). */
  date: string;
  firstMonth: Competence;
  installments: number;
  interestBps: number;
  principalCents: Cents;
  totalCents: Cents;
  interestCents: Cents;
  /** Valor da parcela (a última pode ter o resto da divisão quando não há juros). */
  installmentCents: Cents;
  /** Como gravar: 'total' divide o total (resto na última), 'perInstallment' repete a parcela. */
  amountMode: "total" | "perInstallment";
  items: PurchaseItem[];
};

export class PurchaseError extends Error {}

/**
 * Parcela pela tabela Price: P·i / (1 − (1 + i)^−n), arredondada ao centavo.
 * A taxa é fator de multiplicação (não soma dinheiro); o total é parcela × n,
 * em centavos inteiros. Sem juros, null (o total é dividido).
 */
export function priceInstallmentCents(principalCents: Cents, n: number, interestBps: number): Cents | null {
  if (interestBps <= 0) return null;
  const i = interestBps / 10_000;
  return Math.round((principalCents * i) / (1 - Math.pow(1 + i, -n)));
}

/**
 * Plano da compra: valor de cada parcela, mês da despesa e fatura de cada
 * uma. É o mesmo plano que o simulador projeta e que a confirmação grava.
 * Data da compra: hoje, se a 1ª parcela for no mês atual; senão o mesmo dia
 * no mês da 1ª parcela (limitado ao fim do mês).
 */
export function planPurchase(p: PurchaseInput, banks: PurchaseBank[], today: string): PurchasePlan {
  const current = today.slice(0, 7);
  if (!Number.isInteger(p.amountCents) || p.amountCents <= 0) throw new PurchaseError("Informe o valor da compra");
  if (!Number.isInteger(p.installments) || p.installments < 1) throw new PurchaseError("Número de parcelas inválido");
  // Sem isso, a divisão criaria parcelas de R$ 0,00
  if (p.amountCents < p.installments) throw new PurchaseError("Cada parcela precisa ser de pelo menos R$ 0,01");
  if (!Number.isInteger(p.interestBps) || p.interestBps < 0 || p.interestBps > MAX_INTEREST_BPS) {
    throw new PurchaseError("Juros devem ficar entre 0% e 20% ao mês");
  }
  if (p.firstMonth < current) throw new PurchaseError("A primeira parcela não pode ser num mês passado");

  const bank = p.bankId == null ? null : banks.find((b) => b.id === p.bankId);
  if (p.bankId != null && !bank) throw new PurchaseError("Conta não encontrada");
  const paymentType: PaymentType | null = bank ? (p.paymentType ?? (bank.isCard ? "credit" : "debit")) : null;
  if (paymentType === "credit" && !bank?.isCard) throw new PurchaseError("Compra no crédito precisa de um cartão");
  const onCard = paymentType === "credit";

  const n = p.installments;
  const pmt = priceInstallmentCents(p.amountCents, n, p.interestBps);
  const amounts = pmt == null ? splitInstallments(p.amountCents, n) : Array.from({ length: n }, () => pmt);
  if (amounts.some((a) => a > MAX_EXPENSE_CENTS)) throw new PurchaseError("O valor da parcela passa do máximo permitido");
  const totalCents = amounts.reduce((s, a) => s + a, 0);

  const date = occurrenceDate(p.firstMonth, parseInt(today.slice(8, 10), 10));
  // Fatura da 1ª parcela pela data da compra; as demais seguem mês a mês (card.computeInvoiceMonths)
  const firstInvoice = onCard && bank ? (hasCycle(bank) ? invoiceCompetence(date.slice(0, 10), bank.closingDay, bank.dueDay) : p.firstMonth) : null;

  return {
    description: p.description.trim(),
    category: p.category,
    bankId: bank?.id ?? null,
    bankName: bank?.name ?? null,
    paymentType,
    onCard,
    date,
    firstMonth: p.firstMonth,
    installments: n,
    interestBps: p.interestBps,
    principalCents: p.amountCents,
    totalCents,
    interestCents: totalCents - p.amountCents,
    installmentCents: amounts[0],
    amountMode: pmt == null ? "total" : "perInstallment",
    items: amounts.map((amountCents, k) => ({
      number: k + 1,
      month: addMonths(p.firstMonth, k),
      invoiceMonth: firstInvoice == null ? null : addMonths(firstInvoice, k),
      amountCents,
    })),
  };
}

/** Última competência em que a compra mexe (despesa ou fatura). */
export function lastAffectedMonth(plan: PurchasePlan): Competence {
  const last = plan.items[plan.items.length - 1];
  return last.invoiceMonth != null && last.invoiceMonth > last.month ? last.invoiceMonth : last.month;
}

export type Scenario = { purchases: PurchasePlan[] };

/**
 * Snapshot com as compras simuladas (pura: não muta `s`). Cada parcela vira
 * uma despesa `simulated` (fora do cartão: linha confirmada no mês; no
 * cartão: soma em `simulatedCents` da fatura, R1), entra nas parcelas (saldo
 * devedor e valor liberado) e o total compromete o limite do cartão.
 *
 * Débito numa conta com saldo: como na confirmação (createExpense, regra 0.7),
 * a 1ª parcela sai do saldo na hora, mesmo que caia num mês futuro; ela fica
 * `balanceApplied` (efetiva) e as demais seguem confirmadas no seu mês.
 */
export function applyScenario(s: FinanceSnapshot, sc: Scenario): FinanceSnapshot {
  const banks = s.banks.map((b) => ({ ...b }));
  const invoices = s.invoices.map((i) => ({ ...i }));
  const expenses: SnapshotExpense[] = [...s.expenses];
  const installments: InstallmentRow[] = [...s.installments];
  let nextId = -1;

  sc.purchases.forEach((plan, idx) => {
    const n = plan.installments;
    const endMonth = plan.items[n - 1].month;
    const debitAccount = plan.paymentType === "debit" ? banks.find((b) => b.id === plan.bankId && b.balanceCents != null) : undefined;
    for (const item of plan.items) {
      const id = nextId--;
      const applied = debitAccount != null && item.number === 1;
      if (applied) debitAccount.balanceCents! -= item.amountCents;
      expenses.push({
        id,
        name: plan.description,
        category: plan.category,
        month: item.month,
        date: item.number === 1 ? plan.date : occurrenceDate(item.month, parseInt(plan.date.slice(8, 10), 10)),
        valueCents: item.amountCents,
        paid: false,
        balanceApplied: applied,
        paidWithBenefit: false,
        paymentType: plan.paymentType,
        expenseType: null,
        bankId: plan.bankId,
        recurrenceId: null,
        installmentNumber: n > 1 ? item.number : null,
        installmentTotal: n > 1 ? n : null,
        onCard: plan.onCard,
        simulated: true,
      });
      if (n > 1) {
        installments.push({
          id,
          name: plan.description,
          month: item.month,
          valueCents: item.amountCents,
          paid: false,
          installmentGroupId: `simulado-${idx + 1}`,
          installmentNumber: item.number,
          installmentTotal: n,
          installmentEndMonth: endMonth,
          bank: plan.bankName,
          paymentType: plan.paymentType,
        });
      }
      if (plan.onCard && item.invoiceMonth != null) {
        const inv = invoices.find((i) => i.bankId === plan.bankId && i.competence === item.invoiceMonth);
        if (inv) inv.simulatedCents = (inv.simulatedCents ?? 0) + item.amountCents;
      }
    }
    const card = plan.onCard ? banks.find((b) => b.id === plan.bankId) : undefined;
    if (card && card.availableLimitCents != null) card.availableLimitCents -= plan.totalCents;
  });

  return { ...s, banks, invoices, expenses, installments };
}

// ─── Comparação: compra × sem a compra ───────────────────────────────────────

export type Verdict = "ok" | "tight" | "negative";

export type MonthDiff = {
  month: Competence;
  closingDeltaCents: Cents;
  freeDeltaCents: Cents;
  /** Quanto da compra sai neste mês (parcela fora do cartão, fatura que vence ou débito que sai do saldo na hora). */
  purchaseOutCents: Cents;
  /** Margem de segurança do orçamento do mês. */
  safetyMarginCents: Cents;
  /** Saldo livre (fora das metas) abaixo da margem, com a compra. */
  belowMargin: boolean;
};

export type BudgetImpact = {
  month: Competence;
  purchaseCents: Cents;
  totalBudgetCents: Cents | null;
  /** Gasto do mês sem a compra (lançado + recorrências a lançar). */
  spentBeforeCents: Cents;
  spentAfterCents: Cents;
  /** Orçamento total − gasto com a compra; null sem orçamento total. */
  totalRemainingAfterCents: Cents | null;
  exceedsTotal: boolean;
  category: {
    category: string;
    budgetCents: Cents | null;
    spentAfterCents: Cents;
    remainingAfterCents: Cents | null;
    exceeds: boolean;
  };
};

export type GoalImpact = {
  goalId: number;
  name: string;
  /** Primeiro mês em que o saldo não cobre o guardado e os aportes planejados. */
  fromMonth: Competence;
  /** Quanto falta para cobrir as metas no pior mês. */
  shortfallCents: Cents;
};

export type ScenarioComparison = {
  diff: MonthDiff[];
  verdict: Verdict;
  /** Veredito sem a compra (se já é ruim, a compra não é a única causa). */
  baselineVerdict: Verdict;
  budgetImpact: BudgetImpact[];
  goalImpact: GoalImpact[];
  /** Alertas que a compra cria ou piora (mais graves primeiro). */
  alertsAdded: Alert[];
};

const brl = (cents: Cents) => formatBRL(fromCents(cents));
const marginOf = (s: FinanceSnapshot, m: Competence) => s.budgets.find((b) => b.month === m)?.safetyMarginCents ?? 0;

/**
 * negative: algum saldo final < 0; tight: algum saldo livre (fora das metas)
 * abaixo da margem de segurança do mês; senão ok.
 */
export function verdictOf(s: FinanceSnapshot, months: ProjectionMonth[]): Verdict {
  if (months.some((m) => m.closingCents < 0)) return "negative";
  if (months.some((m) => m.freeCents < marginOf(s, m.month))) return "tight";
  return "ok";
}

/** Gasto da competência para o orçamento: despesas lançadas + recorrências ainda não lançadas. */
function budgetExpenses(s: FinanceSnapshot, m: Competence): BudgetExpense[] {
  const out: BudgetExpense[] = s.expenses
    .filter((e) => e.month === m)
    .map((e) => ({ category: e.category, valueCents: e.valueCents, expenseType: e.expenseType, paidWithBenefit: e.paidWithBenefit }));
  const materialized = new Set(s.expenses.filter((e) => e.recurrenceId != null && e.month === m).map((e) => e.recurrenceId));
  for (const r of s.recurrences) {
    if (materialized.has(r.id) || s.recurrenceSkips.has(`${r.id}|${m}`) || !occurrencesFor(r, m)) continue;
    out.push({ category: r.category, valueCents: r.amountCents, expenseType: r.expenseType, paidWithBenefit: r.paidWithBenefit });
  }
  return out;
}

function budgetImpactOf(base: FinanceSnapshot, sim: FinanceSnapshot, plans: PurchasePlan[]): BudgetImpact[] {
  const out: BudgetImpact[] = [];
  for (const plan of plans) {
    for (const item of plan.items) {
      const resolved = sim.budgets.find((b) => b.month === item.month);
      if (!resolved) continue; // fora do horizonte carregado
      const before = budgetStatus(resolved, budgetExpenses(base, item.month), null, base.today);
      const after = budgetStatus(resolved, budgetExpenses(sim, item.month), null, sim.today);
      const cat = after.categories.find((c) => c.category === plan.category);
      const total = after.totalBudgetCents;
      out.push({
        month: item.month,
        purchaseCents: item.amountCents,
        totalBudgetCents: total,
        spentBeforeCents: before.totalSpentCents,
        spentAfterCents: after.totalSpentCents,
        totalRemainingAfterCents: after.totalRemainingCents,
        exceedsTotal: total != null && after.totalSpentCents > total,
        category: {
          category: plan.category,
          budgetCents: cat?.budgetCents ?? null,
          spentAfterCents: cat?.spentCents ?? item.amountCents,
          remainingAfterCents: cat?.remainingCents ?? null,
          exceeds: cat?.exceeded ?? false,
        },
      });
    }
  }
  return out;
}

/**
 * Metas que a compra atrasa: o saldo livre (fora das metas) fica negativo
 * quando o saldo não cobre o guardado + aportes previstos. Se com a compra
 * isso acontece ANTES do que aconteceria sem ela, as metas com aportes
 * previstos dali em diante (ou, sem aportes, as ativas) ficam descobertas.
 */
function goalImpactOf(s: FinanceSnapshot, baseline: ProjectionMonth[], simulated: ProjectionMonth[]): GoalImpact[] {
  const firstIdx = simulated.findIndex((m) => m.freeCents < 0);
  const baseIdx = baseline.findIndex((m) => m.freeCents < 0);
  if (firstIdx < 0 || (baseIdx >= 0 && baseIdx <= firstIdx)) return [];
  const tail = simulated.slice(firstIdx);
  const shortfallCents = -Math.min(...tail.map((m) => m.freeCents));
  const withContributions = new Set(tail.flatMap((m) => m.lines.filter((l) => l.source === "goal").map((l) => l.refId)));
  const active = s.goals.filter((g) => g.status === "active");
  const affected = withContributions.size > 0 ? active.filter((g) => withContributions.has(g.id)) : active;
  return affected.map((g) => ({ goalId: g.id, name: g.name, fromMonth: simulated[firstIdx].month, shortfallCents }));
}

const alertKey = (a: Alert) => [a.code, a.month ?? "", a.refId ?? "", a.message].join("|");
/** Orçamento do mês é avaliado pela compra (budgetImpact), em todos os meses afetados. */
const BUDGET_CODES = new Set(["variable_budget_exceeded", "category_budget_exceeded"]);

function simulatorAlerts(sim: FinanceSnapshot, plans: PurchasePlan[], budget: BudgetImpact[], goals: GoalImpact[]): Alert[] {
  const out: Alert[] = [];
  for (const plan of plans) {
    const card = plan.onCard ? sim.banks.find((b) => b.id === plan.bankId) : undefined;
    if (card?.availableLimitCents != null && card.availableLimitCents < 0) {
      out.push({
        code: "card_limit_insufficient",
        severity: "danger",
        refId: card.id,
        amountCents: -card.availableLimitCents,
        message: `O limite disponível do cartão ${card.name} não cobre a compra: faltam ${brl(-card.availableLimitCents)}.`,
      });
    }
  }
  for (const b of budget) {
    if (b.exceedsTotal && b.totalBudgetCents != null) {
      out.push({
        code: "purchase_over_budget",
        severity: "warning",
        month: b.month,
        amountCents: b.spentAfterCents - b.totalBudgetCents,
        message: `Em ${competenceLabel(b.month)}, com a parcela de ${brl(b.purchaseCents)}, os gastos passam do orçamento total em ${brl(b.spentAfterCents - b.totalBudgetCents)}.`,
      });
    }
    const c = b.category;
    if (c.exceeds && c.budgetCents != null && c.remainingAfterCents != null) {
      out.push({
        code: "purchase_over_budget",
        severity: "warning",
        month: b.month,
        refId: c.category,
        amountCents: -c.remainingAfterCents,
        message: `Em ${competenceLabel(b.month)}, a categoria ${c.category} passa do limite em ${brl(-c.remainingAfterCents)}.`,
      });
    }
  }
  for (const g of goals) {
    out.push({
      code: "goal_delayed",
      severity: "warning",
      month: g.fromMonth,
      refId: g.goalId,
      amountCents: g.shortfallCents,
      message: `A meta ${g.name} pode atrasar: a partir de ${competenceLabel(g.fromMonth)} o saldo não cobre o guardado e os aportes planejados (faltam ${brl(g.shortfallCents)}).`,
    });
  }
  return out;
}

/**
 * Compara a projeção com e sem as compras (mesmos meses, a partir do mês
 * atual). Alertas novos = os de computeAlerts que só existem (ou mudaram) com
 * a compra, mais os do simulador: limite do cartão, orçamento dos meses das
 * parcelas e metas atrasadas.
 */
export function compareScenario(
  base: FinanceSnapshot,
  sim: FinanceSnapshot,
  plans: PurchasePlan[],
  baseline: ProjectionMonth[],
  simulated: ProjectionMonth[],
): ScenarioComparison {
  // Débito que sai do saldo na confirmação: já está na abertura, sai no mês atual
  const appliedNow = sim.expenses.filter((e) => e.simulated && e.balanceApplied).reduce((sum, e) => sum + e.valueCents, 0);
  const current = sim.today.slice(0, 7);
  const diff: MonthDiff[] = simulated.map((m, i) => {
    const margin = marginOf(sim, m.month);
    return {
      month: m.month,
      closingDeltaCents: m.closingCents - baseline[i].closingCents,
      freeDeltaCents: m.freeCents - baseline[i].freeCents,
      purchaseOutCents:
        m.lines.filter((l) => l.simulated).reduce((sum, l) => sum + l.amountCents, 0) + (m.month === current ? appliedNow : 0),
      safetyMarginCents: margin,
      belowMargin: m.freeCents < margin,
    };
  });

  const budgetImpact = budgetImpactOf(base, sim, plans);
  const goalImpact = goalImpactOf(sim, baseline, simulated);
  const before = new Set(computeAlerts(base, baseline, currentBudgetStatus(base, baseline[0])).map(alertKey));
  const projected = computeAlerts(sim, simulated, currentBudgetStatus(sim, simulated[0])).filter(
    (a) => !BUDGET_CODES.has(a.code) && !before.has(alertKey(a)),
  );
  const alertsAdded = [...simulatorAlerts(sim, plans, budgetImpact, goalImpact), ...projected];
  const order = { danger: 0, warning: 1, info: 2 } as const;
  alertsAdded.sort((a, b) => order[a.severity] - order[b.severity] || (a.month ?? "").localeCompare(b.month ?? ""));

  return {
    diff,
    verdict: verdictOf(sim, simulated),
    baselineVerdict: verdictOf(base, baseline),
    budgetImpact,
    goalImpact,
    alertsAdded,
  };
}

/** Meses de projeção para cobrir o pedido e todas as parcelas/faturas da compra. */
export function monthsToCover(current: Competence, requested: number, plans: PurchasePlan[], max: number): number {
  const needed = Math.max(requested, ...plans.map((p) => monthDiff(current, lastAffectedMonth(p)) + 1));
  return Math.min(max, needed);
}
