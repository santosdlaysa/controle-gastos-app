import { addMonths, monthDiff, type Competence } from "../../shared/competence";
import { formatBRL, fromCents } from "../../shared/money";
import type {
  Cents,
  Contribution,
  Goal,
  GoalProgress,
  GoalStatus,
  GoalTarget,
  MonthTargetSource,
  ProjectionBasis,
} from "./types";

/**
 * Metas financeiras (docs/PLANO-EVOLUCAO.md, Fase 7). Funções puras, em
 * centavos inteiros; "hoje" chega pela competência `m`.
 *
 * - guardado = valor inicial + Σ aportes − Σ resgates;
 * - progresso real (guardado ÷ alvo) e projeção de conclusão (pelo ritmo)
 *   são calculados separadamente;
 * - alocação exclusiva: o mesmo saldo não pode estar em duas metas.
 */

/** Metas que seguram (reservam) o dinheiro guardado. Concluída/cancelada libera. */
export function holdsReserve(status: GoalStatus): boolean {
  return status === "active" || status === "paused";
}

const ceilDiv = (a: number, b: number) => Math.ceil(a / b);

export function savedCents(goal: Pick<Goal, "id" | "initialCents">, contributions: Contribution[], before?: Competence): Cents {
  let total = goal.initialCents;
  for (const c of contributions) {
    if (c.goalId !== goal.id) continue;
    if (before != null && c.competence >= before) continue;
    total += c.amountCents;
  }
  return total;
}

function contributedIn(goalId: number, contributions: Contribution[], m: Competence): Cents {
  let total = 0;
  for (const c of contributions) if (c.goalId === goalId && c.competence === m) total += c.amountCents;
  return total;
}

/**
 * Meta mensal da competência `m`, nesta ordem:
 * 1. a definida para o mês (goal_monthly_targets);
 * 2. o aporte mensal planejado da meta;
 * 3. automática pela data limite: ceil(falta ÷ meses até a data limite, inclusive);
 *    depois da data limite, tudo o que falta.
 * "Falta" usa o guardado ANTES de `m`, para a meta do mês não diminuir
 * conforme o usuário aporta. Sem nada disso (ou meta já atingida): null.
 * Só metas ativas têm meta mensal.
 */
export function monthTarget(
  goal: Goal,
  contributions: Contribution[],
  targets: GoalTarget[],
  m: Competence,
): { amountCents: Cents | null; source: MonthTargetSource | null } {
  if (goal.status !== "active") return { amountCents: null, source: null };
  const explicit = targets.find((t) => t.goalId === goal.id && t.competence === m);
  if (explicit) return { amountCents: explicit.amountCents, source: "month" };

  const remainingBefore = goal.targetCents - savedCents(goal, contributions, m);
  if (remainingBefore <= 0) return { amountCents: null, source: null };
  if (goal.plannedMonthlyCents != null && goal.plannedMonthlyCents > 0) {
    return { amountCents: Math.min(goal.plannedMonthlyCents, remainingBefore), source: "planned" };
  }
  if (goal.targetMonth != null) {
    const months = monthDiff(m, goal.targetMonth) + 1;
    return { amountCents: months <= 1 ? remainingBefore : ceilDiv(remainingBefore, months), source: "auto" };
  }
  return { amountCents: null, source: null };
}

/**
 * Ritmo de aportes para a projeção: o aporte planejado, se houver; senão a
 * média líquida (aportes − resgates) dos 3 meses anteriores a `m`.
 */
export function goalPace(goal: Goal, contributions: Contribution[], m: Competence): { basis: ProjectionBasis; paceCents: Cents } {
  if (goal.plannedMonthlyCents != null && goal.plannedMonthlyCents > 0) {
    return { basis: "planned", paceCents: goal.plannedMonthlyCents };
  }
  const from = addMonths(m, -3);
  let net = 0;
  for (const c of contributions) {
    if (c.goalId === goal.id && c.competence >= from && c.competence < m) net += c.amountCents;
  }
  const avg = Math.floor(net / 3);
  return avg > 0 ? { basis: "average", paceCents: avg } : { basis: "none", paceCents: 0 };
}

/**
 * Progresso real e projeção da meta na competência `m` (normalmente a atual).
 * Projeção: no mês `m` ainda entra o que falta do ritmo (ritmo − aportado no
 * mês); depois, um ritmo por mês até completar.
 */
export function goalProgress(goal: Goal, contributions: Contribution[], targets: GoalTarget[], m: Competence): GoalProgress {
  const saved = savedCents(goal, contributions);
  const remaining = Math.max(0, goal.targetCents - saved);
  const completed = remaining === 0;
  const percent = goal.targetCents > 0 ? Math.min(100, Math.max(0, Math.floor((saved * 100) / goal.targetCents))) : 0;

  const target = monthTarget(goal, contributions, targets, m);
  const monthContributedCents = contributedIn(goal.id, contributions, m);
  const monthPendingCents = target.amountCents == null || completed ? 0 : Math.max(0, Math.min(remaining, target.amountCents - monthContributedCents));

  const { basis, paceCents } = goalPace(goal, contributions, m);
  let projectedMonth: Competence | null = null;
  if (completed) {
    projectedMonth = m;
  } else if (paceCents > 0) {
    const thisMonthLeft = Math.max(0, paceCents - Math.max(0, monthContributedCents));
    projectedMonth = remaining <= thisMonthLeft ? m : addMonths(m, ceilDiv(remaining - thisMonthLeft, paceCents));
  }

  let requiredMonthlyCents: Cents | null = null;
  let meetsDeadline: boolean | null = null;
  if (goal.targetMonth != null) {
    const months = monthDiff(m, goal.targetMonth) + 1;
    requiredMonthlyCents = completed ? 0 : months <= 1 ? remaining : ceilDiv(remaining, months);
    meetsDeadline = completed || (projectedMonth != null && projectedMonth <= goal.targetMonth);
  }

  return {
    savedCents: saved,
    remainingCents: remaining,
    percent,
    completed,
    month: m,
    monthTargetCents: target.amountCents,
    monthTargetSource: target.source,
    monthContributedCents,
    monthPendingCents,
    onTrack: goal.status === "active" && goal.targetMonth != null ? meetsDeadline : null,
    projection: { basis, paceCents, projectedMonth, meetsDeadline, requiredMonthlyCents },
  };
}

/** Metas mensais das próximas `count` competências a partir de `m` (com a de cada mês e a origem). */
export function monthTargetSchedule(
  goal: Goal,
  contributions: Contribution[],
  targets: GoalTarget[],
  m: Competence,
  count: number,
): { competence: Competence; amountCents: Cents | null; source: MonthTargetSource | null; contributedCents: Cents }[] {
  const out = [];
  for (let i = 0; i < count; i++) {
    const c = addMonths(m, i);
    const t = monthTarget(goal, contributions, targets, c);
    out.push({ competence: c, amountCents: t.amountCents, source: t.source, contributedCents: contributedIn(goal.id, contributions, c) });
  }
  return out;
}

// ─── Alocação exclusiva ──────────────────────────────────────────────────────

export type AllocationAccount = {
  id: number;
  name: string;
  /** Saldo informado; null = conta sem saldo. */
  balanceCents: Cents | null;
  isCredit: boolean;
};

/** Valor guardado por uma meta que reserva saldo, e a conta onde ele fica (opcional). */
export type GoalReserve = { goalId: number; bankId: number | null; savedCents: Cents };

export type AllocationState = {
  accounts: AllocationAccount[];
  reserves: GoalReserve[];
};

export type AccountAllocation = {
  bankId: number;
  name: string;
  balanceCents: Cents | null;
  reservedCents: Cents;
  /** Saldo − reservado (negativo = reservado acima do saldo). */
  freeCents: Cents;
  overallocated: boolean;
};

export type AllocationSummary = {
  /** Σ saldos positivos das contas (não-cartão, com saldo informado). */
  availableCents: Cents;
  /** Σ guardado de todas as metas ativas/pausadas. */
  reservedCents: Cents;
  /** Saldo que ainda não está em nenhuma meta (pode ser negativo). */
  freeCents: Cents;
  overallocated: boolean;
  accounts: AccountAllocation[];
};

const holdsBalance = (a: AllocationAccount) => !a.isCredit && a.balanceCents != null;

export function allocationSummary(state: AllocationState): AllocationSummary {
  const reservedBy = new Map<number, Cents>();
  let reservedCents = 0;
  for (const r of state.reserves) {
    reservedCents += r.savedCents;
    if (r.bankId != null) reservedBy.set(r.bankId, (reservedBy.get(r.bankId) ?? 0) + r.savedCents);
  }
  let availableCents = 0;
  for (const a of state.accounts) if (holdsBalance(a) && a.balanceCents! > 0) availableCents += a.balanceCents!;

  const accounts: AccountAllocation[] = [];
  for (const a of state.accounts) {
    const reserved = reservedBy.get(a.id) ?? 0;
    if (reserved === 0) continue;
    const balance = holdsBalance(a) ? a.balanceCents! : 0;
    accounts.push({
      bankId: a.id,
      name: a.name,
      balanceCents: holdsBalance(a) ? a.balanceCents : null,
      reservedCents: reserved,
      freeCents: balance - reserved,
      overallocated: reserved > balance,
    });
  }
  const freeCents = availableCents - reservedCents;
  return {
    availableCents,
    reservedCents,
    freeCents,
    overallocated: freeCents < 0 || accounts.some((a) => a.overallocated),
    accounts,
  };
}

const brl = (cents: Cents) => formatBRL(fromCents(cents));

/**
 * Valida uma mudança (aporte, resgate, edição de meta, exclusão de aporte)
 * comparando o estado antes e depois. Invariantes:
 * - por conta: Σ guardado das metas daquela conta ≤ saldo da conta;
 * - global: Σ guardado de todas as metas ≤ Σ saldos positivos.
 * Só recusa o que PIORA a situação: se o saldo caiu abaixo do reservado por
 * fora (ex.: atualização manual), resgatar ou reduzir continua permitido.
 * Devolve a mensagem de erro, ou null se a mudança é válida.
 */
export function allocationViolation(before: AllocationState, after: AllocationState): string | null {
  const b = allocationSummary(before);
  const a = allocationSummary(after);

  for (const acc of a.accounts) {
    if (!acc.overallocated) continue;
    const prev = b.accounts.find((x) => x.bankId === acc.bankId);
    const prevFree = prev ? prev.freeCents : (before.accounts.find((x) => x.id === acc.bankId)?.balanceCents ?? 0);
    if (acc.freeCents >= prevFree) continue;
    if (acc.balanceCents == null) {
      return `A conta ${acc.name} não tem saldo informado. Informe o saldo dela para guardar dinheiro nesta meta.`;
    }
    const free = Math.max(0, prevFree);
    return `A conta ${acc.name} não tem saldo livre suficiente: ${brl(free)} disponíveis fora de outras metas.`;
  }

  if (a.freeCents < 0 && a.freeCents < b.freeCents) {
    if (a.availableCents === 0) {
      return "Nenhuma conta tem saldo informado. Cadastre o saldo de uma conta para guardar dinheiro em metas.";
    }
    return `Saldo livre insuficiente: ${brl(Math.max(0, b.freeCents))} disponíveis fora de outras metas.`;
  }
  return null;
}

// ─── Projeção (Fase 5) ───────────────────────────────────────────────────────

/** Dinheiro guardado hoje nas metas que reservam saldo (ativas/pausadas). */
export function reservedNowCents(goals: Goal[], contributions: Contribution[]): Cents {
  let total = 0;
  for (const g of goals) if (holdsReserve(g.status)) total += Math.max(0, savedCents(g, contributions));
  return total;
}

export type PlannedContribution = { goalId: number; name: string; competence: Competence; amountCents: Cents };

/**
 * Aportes previstos nas metas ativas, de `from` por `count` competências: em
 * cada mês, o que falta da meta mensal (meta − aportado no mês), limitado ao
 * que falta para o alvo. Cada aporte previsto entra no guardado dos meses
 * seguintes, então a meta automática não cresce artificialmente.
 */
export function plannedContributions(
  goals: Goal[],
  contributions: Contribution[],
  targets: GoalTarget[],
  from: Competence,
  count: number,
): PlannedContribution[] {
  const out: PlannedContribution[] = [];
  for (const goal of goals) {
    if (goal.status !== "active") continue;
    const simulated = contributions.filter((c) => c.goalId === goal.id);
    for (let i = 0; i < count; i++) {
      const m = addMonths(from, i);
      const target = monthTarget(goal, simulated, targets, m).amountCents;
      if (target == null) continue;
      const remaining = goal.targetCents - savedCents(goal, simulated);
      const pending = Math.min(remaining, target - contributedIn(goal.id, simulated, m));
      if (pending <= 0) continue;
      simulated.push({ id: -1 - i, goalId: goal.id, amountCents: pending, competence: m, date: `${m}-01`, fromBankId: null, toBankId: null, note: null });
      out.push({ goalId: goal.id, name: goal.name, competence: m, amountCents: pending });
    }
  }
  return out;
}
