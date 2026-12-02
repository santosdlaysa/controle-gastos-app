import { addDaysISO, addMonths, competenceLabel, type Competence } from "../../shared/competence";
import { formatBRL, fromCents } from "../../shared/money";
import { allocationSummary, goalProgress, holdsReserve, savedCents } from "./goals";
import { isDeductionActive, isEndPending } from "./income";
import { groupStatuses } from "./installments";
import type { Alert, AlertSeverity, BudgetStatus, Cents, FinanceSnapshot, ProjectionMonth } from "./types";

/**
 * Alertas (docs/PLANO-EVOLUCAO.md, 5.3): funções puras sobre o snapshot, a
 * projeção (a partir do mês atual) e o status do orçamento do mês atual.
 * Mensagens em português, prontas para a UI.
 */

/** Fatura vence "em breve" até este número de dias. */
export const INVOICE_DUE_SOON_DAYS = 5;
/** Uso do limite do cartão (%) a partir do qual há alerta. */
export const CARD_LIMIT_HIGH_PERCENT = 90;
/** Saldo sem atualização há mais de N dias. */
export const BALANCE_STALE_DAYS = 30;

const brl = (cents: Cents) => formatBRL(fromCents(cents));
const ddmm = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
const SEVERITY_ORDER: Record<AlertSeverity, number> = { danger: 0, warning: 1, info: 2 };

function deficitAlerts(months: ProjectionMonth[]): Alert[] {
  const out: Alert[] = [];
  const negative = months.filter((m) => m.negative);
  if (negative.length > 0) {
    const first = negative[0];
    const lowest = negative.reduce((a, b) => (b.closingCents < a.closingCents ? b : a));
    const more =
      negative.length > 1
        ? ` São ${negative.length} meses no vermelho; o pior é ${competenceLabel(lowest.month)} (${brl(lowest.closingCents)}).`
        : "";
    out.push({
      code: "negative_balance",
      severity: "danger",
      month: first.month,
      amountCents: first.closingCents,
      message: `Seu saldo previsto fica negativo em ${competenceLabel(first.month)}: ${brl(first.closingCents)}.${more}`,
    });
  }
  const deficit = months.filter((m) => m.deficit);
  if (deficit.length > 0) {
    const first = deficit[0];
    const n = deficit.length;
    out.push({
      code: "deficit_months",
      severity: "warning",
      month: first.month,
      amountCents: -first.resultCents,
      message: `${n} ${n === 1 ? "mês tem" : "meses têm"} mais saídas que entradas. O primeiro é ${competenceLabel(first.month)}, com ${brl(-first.resultCents)} a mais de saídas.`,
    });
  }
  return out;
}

function freeBalanceAlert(months: ProjectionMonth[], marginCents: Cents): Alert[] {
  // Mês já negativo tem o alerta de saldo negativo; aqui só o saldo livre baixo
  const low = months.find((m) => !m.negative && m.freeCents < marginCents && (marginCents > 0 || m.reservedForGoalsCents > 0));
  if (!low) return [];
  const message =
    marginCents > 0
      ? `Em ${competenceLabel(low.month)}, o saldo livre (fora das metas) fica em ${brl(low.freeCents)}, abaixo da margem de segurança de ${brl(marginCents)}.`
      : `Em ${competenceLabel(low.month)}, o saldo previsto não cobre o dinheiro guardado em metas (livre: ${brl(low.freeCents)}).`;
  return [{ code: "low_free_balance", severity: "warning", month: low.month, amountCents: low.freeCents, message }];
}

function cardAlerts(s: FinanceSnapshot): Alert[] {
  const out: Alert[] = [];
  const names = new Map(s.banks.map((b) => [b.id, b.name]));
  const limit = addDaysISO(s.today, INVOICE_DUE_SOON_DAYS);
  for (const inv of s.invoices) {
    if (inv.remainingCents <= 0 || inv.dueDate == null || inv.dueDate < s.today || inv.dueDate > limit) continue;
    const when = inv.dueDate === s.today ? "vence hoje" : `vence em ${ddmm(inv.dueDate)}`;
    out.push({
      code: "invoice_due_soon",
      severity: "warning",
      month: inv.competence,
      refId: inv.bankId,
      amountCents: inv.remainingCents,
      message: `A fatura ${names.get(inv.bankId) ?? "do cartão"} de ${brl(inv.remainingCents)} ${when}.`,
    });
  }
  for (const b of s.banks) {
    if (!b.isCard || b.creditLimitCents == null || b.creditLimitCents <= 0 || b.availableLimitCents == null) continue;
    const used = b.creditLimitCents - b.availableLimitCents;
    if (used * 100 < CARD_LIMIT_HIGH_PERCENT * b.creditLimitCents) continue;
    const percent = Math.floor((used * 100) / b.creditLimitCents);
    out.push({
      code: "card_limit_high",
      severity: b.availableLimitCents < 0 ? "danger" : "warning",
      refId: b.id,
      amountCents: b.availableLimitCents,
      message: `O cartão ${b.name} está com ${percent}% do limite usado (disponível: ${brl(b.availableLimitCents)}).`,
    });
  }
  return out;
}

function budgetAlerts(budget: BudgetStatus | null): Alert[] {
  if (!budget) return [];
  const out: Alert[] = [];
  if (budget.exceeded && budget.variableBudgetCents != null) {
    out.push({
      code: "variable_budget_exceeded",
      severity: "warning",
      month: budget.month,
      amountCents: budget.variableSpentCents - budget.variableBudgetCents,
      message: `Os gastos variáveis de ${competenceLabel(budget.month)} passaram do orçamento em ${brl(budget.variableSpentCents - budget.variableBudgetCents)}.`,
    });
  }
  for (const c of budget.categories) {
    if (!c.exceeded || c.budgetCents == null) continue;
    out.push({
      code: "category_budget_exceeded",
      severity: "warning",
      month: budget.month,
      refId: c.category,
      amountCents: c.spentCents - c.budgetCents,
      message: `A categoria ${c.category} passou do limite do mês em ${brl(c.spentCents - c.budgetCents)}.`,
    });
  }
  return out;
}

/** Fim de parcelamentos, empréstimos (recorrências com término) e descontos em folha no período. */
function endingAlerts(months: ProjectionMonth[], current: Competence): Alert[] {
  const out: Alert[] = [];
  for (const pm of months) {
    if (pm.month <= current) continue; // liberado no mês atual = terminou no mês passado
    const endMonth = addMonths(pm.month, -1);
    const ended = competenceLabel(endMonth);
    for (const f of pm.freed) {
      const from = competenceLabel(pm.month);
      const message =
        f.kind === "installment"
          ? `O parcelamento ${f.description} termina em ${ended}: sobram ${brl(f.amountCents)} por mês a partir de ${from}.`
          : f.kind === "recurrence"
            ? `${f.description} termina em ${ended}: sobram ${brl(f.amountCents)} por mês a partir de ${from}.`
            : `O desconto em folha ${f.description} termina em ${ended}: o salário líquido aumenta ${brl(f.amountCents)} a partir de ${from}.`;
      out.push({
        code: f.kind === "installment" ? "installment_ending" : "debt_ending",
        severity: "info",
        month: endMonth,
        refId: f.refId,
        amountCents: f.amountCents,
        message,
      });
    }
  }
  return out;
}

function goalAlerts(s: FinanceSnapshot, current: Competence): Alert[] {
  const out: Alert[] = [];
  for (const g of s.goals) {
    if (g.status !== "active" || g.targetMonth == null) continue;
    const p = goalProgress(g, s.contributions, s.goalTargets, current);
    if (p.onTrack !== false) continue;
    const required = p.projection.requiredMonthlyCents ?? p.remainingCents;
    out.push({
      code: "goal_behind",
      severity: "warning",
      refId: g.id,
      amountCents: required,
      message: `A meta ${g.name} está atrasada: para chegar até ${competenceLabel(g.targetMonth)}, guarde ${brl(required)} por mês.`,
    });
  }
  const allocation = allocationSummary({
    accounts: s.banks.map((b) => ({ id: b.id, name: b.name, balanceCents: b.balanceCents, isCredit: b.isCredit })),
    reserves: s.goals
      .filter((g) => holdsReserve(g.status))
      .map((g) => ({ goalId: g.id, bankId: g.bankId, savedCents: savedCents(g, s.contributions) })),
  });
  if (allocation.overallocated) {
    out.push({
      code: "goal_overallocated",
      severity: "warning",
      amountCents: allocation.reservedCents,
      message: `O dinheiro guardado em metas (${brl(allocation.reservedCents)}) passou do saldo das contas. Atualize o saldo ou resgate de alguma meta.`,
    });
  }
  return out;
}

function dataAlerts(s: FinanceSnapshot, current: Competence): Alert[] {
  const out: Alert[] = [];
  for (const d of s.deductions) {
    if (!isEndPending(d) || !isDeductionActive(d, current)) continue;
    out.push({
      code: "deduction_end_pending",
      severity: "info",
      refId: d.id,
      amountCents: d.amountCents,
      message: `O consignado ${d.description} não tem data de término. Informe-a para o planejamento mostrar quando o salário aumenta.`,
    });
  }
  const staleBefore = addDaysISO(s.today, -BALANCE_STALE_DAYS);
  for (const b of s.banks) {
    if (b.isCredit || b.balanceCents == null || b.balanceUpdatedAt == null) continue;
    if (b.balanceUpdatedAt.slice(0, 10) >= staleBefore) continue;
    out.push({
      code: "balance_stale",
      severity: "info",
      refId: b.id,
      message: `O saldo de ${b.name} não é atualizado há mais de ${BALANCE_STALE_DAYS} dias. A projeção parte dele.`,
    });
  }
  // Mesma compra parcelada lançada mais de uma vez (nome, nº de parcelas, valor e término iguais)
  const seen = new Map<string, { name: string; total: number; cents: Cents; count: number; groupId: string }>();
  for (const g of groupStatuses(s.installments, current)) {
    if (g.endMonth < current) continue; // já terminou (só está no snapshot pelo valor liberado)
    const key = [g.name.trim().toLowerCase(), g.total, g.installmentCents, g.endMonth, g.bank ?? ""].join("|");
    const prev = seen.get(key);
    if (prev) prev.count += 1;
    else seen.set(key, { name: g.name, total: g.total, cents: g.installmentCents, count: 1, groupId: g.groupId });
  }
  for (const d of seen.values()) {
    if (d.count < 2) continue;
    out.push({
      code: "possible_duplicate_installments",
      severity: "warning",
      refId: d.groupId,
      amountCents: d.cents,
      message: `O parcelamento ${d.name} (${d.total}x de ${brl(d.cents)}) aparece ${d.count} vezes. Confira se não foi lançado em duplicidade.`,
    });
  }
  return out;
}

/**
 * Todos os alertas, do mais grave para o mais leve (e por mês). `months` é a
 * projeção a partir do mês atual; `budget`, o status do orçamento do mês atual.
 */
export function computeAlerts(s: FinanceSnapshot, months: ProjectionMonth[], budget: BudgetStatus | null): Alert[] {
  const current = s.today.slice(0, 7);
  const alerts = [
    ...deficitAlerts(months),
    ...freeBalanceAlert(months, budget?.safetyMarginCents ?? 0),
    ...cardAlerts(s),
    ...budgetAlerts(budget),
    ...endingAlerts(months, current),
    ...goalAlerts(s, current),
    ...dataAlerts(s, current),
  ];
  return alerts
    .map((a, i) => ({ a, i }))
    .sort(
      (x, y) =>
        SEVERITY_ORDER[x.a.severity] - SEVERITY_ORDER[y.a.severity] ||
        (x.a.month ?? "").localeCompare(y.a.month ?? "") ||
        x.i - y.i,
    )
    .map((x) => x.a);
}
