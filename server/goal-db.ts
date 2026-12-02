import { TRPCError } from "@trpc/server";
import { and, asc, desc, eq, sql } from "drizzle-orm";
import { banks, financialGoals, goalContributions, goalMonthlyTargets } from "../drizzle/schema";
import { competenceOfDate, type Competence } from "../shared/competence";
import { centsToDecimal, toCents } from "../shared/money";
import { adjustDebitBalanceById } from "./bank-balance";
import type { Db, DbTx } from "./db";
import {
  allocationSummary,
  allocationViolation,
  goalProgress,
  holdsReserve,
  monthTargetSchedule,
  savedCents,
  type AllocationAccount,
  type AllocationState,
  type AllocationSummary,
} from "./finance/goals";
import type { Cents, Contribution, Goal, GoalKind, GoalProgress, GoalStatus, GoalTarget } from "./finance/types";

/**
 * Metas financeiras (docs/PLANO-EVOLUCAO.md, Fase 7): leitura e escritas.
 * Aporte/resgate é transferência (nunca despesa). Toda escrita que muda o
 * valor reservado roda em transação, serializada por usuário (advisory lock)
 * e com as contas travadas (FOR UPDATE), e passa por allocationViolation.
 */

type Executor = Db | DbTx;

const notFound = (message = "Meta não encontrada") => new TRPCError({ code: "NOT_FOUND", message });
const badRequest = (message: string) => new TRPCError({ code: "BAD_REQUEST", message });

/** Chave da trava de alocação de metas (pg_advisory_xact_lock(chave, userId)). */
const GOAL_LOCK_KEY = 7007;

function toGoal(row: typeof financialGoals.$inferSelect): Goal {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as GoalKind,
    icon: row.icon,
    targetCents: toCents(row.targetAmount),
    initialCents: toCents(row.initialAmount),
    plannedMonthlyCents: row.plannedMonthly == null ? null : toCents(row.plannedMonthly),
    targetMonth: row.targetMonth,
    bankId: row.bankId,
    priority: row.priority,
    status: row.status as GoalStatus,
  };
}

function toContribution(row: typeof goalContributions.$inferSelect): Contribution {
  return {
    id: row.id,
    goalId: row.goalId,
    amountCents: toCents(row.amount),
    competence: row.competence,
    date: row.date,
    fromBankId: row.fromBankId,
    toBankId: row.toBankId,
    note: row.note,
  };
}

async function loadGoals(db: Executor, userId: number): Promise<Goal[]> {
  const rows = await db
    .select()
    .from(financialGoals)
    .where(eq(financialGoals.userId, userId))
    .orderBy(desc(financialGoals.priority), asc(financialGoals.id));
  return rows.map(toGoal);
}

async function loadContributions(db: Executor, userId: number): Promise<Contribution[]> {
  const rows = await db
    .select()
    .from(goalContributions)
    .where(eq(goalContributions.userId, userId))
    .orderBy(desc(goalContributions.date), desc(goalContributions.id));
  return rows.map(toContribution);
}

async function loadTargets(db: Executor, userId: number): Promise<GoalTarget[]> {
  const rows = await db
    .select({ goalId: goalMonthlyTargets.goalId, competence: goalMonthlyTargets.competence, amount: goalMonthlyTargets.amount })
    .from(goalMonthlyTargets)
    .where(eq(goalMonthlyTargets.userId, userId));
  return rows.map((r) => ({ goalId: r.goalId, competence: r.competence, amountCents: toCents(r.amount) }));
}

async function loadAccounts(db: Executor, userId: number, lock = false): Promise<AllocationAccount[]> {
  const q = db
    .select({ id: banks.id, name: banks.name, debitBalance: banks.debitBalance, isCredit: banks.isCredit })
    .from(banks)
    .where(eq(banks.userId, userId))
    .orderBy(asc(banks.id));
  const rows = lock ? await q.for("update") : await q;
  return rows.map((r) => ({
    id: r.id,
    name: r.name,
    balanceCents: r.debitBalance == null ? null : toCents(r.debitBalance),
    isCredit: r.isCredit,
  }));
}

function allocationState(accounts: AllocationAccount[], goals: Goal[], contributions: Contribution[]): AllocationState {
  return {
    accounts,
    reserves: goals
      .filter((g) => holdsReserve(g.status))
      .map((g) => ({ goalId: g.id, bankId: g.bankId, savedCents: savedCents(g, contributions) })),
  };
}

// ─── Leitura ─────────────────────────────────────────────────────────────────

export type GoalView = Goal & { bankName: string | null; progress: GoalProgress };

export type GoalList = { month: Competence; goals: GoalView[]; allocation: AllocationSummary };

async function loadAll(db: Db, userId: number) {
  const [goals, contributions, targets, accounts] = await Promise.all([
    loadGoals(db, userId),
    loadContributions(db, userId),
    loadTargets(db, userId),
    loadAccounts(db, userId),
  ]);
  return { goals, contributions, targets, accounts };
}

function toList(data: Awaited<ReturnType<typeof loadAll>>, month: Competence): GoalList {
  const { goals, contributions, targets, accounts } = data;
  const names = new Map(accounts.map((a) => [a.id, a.name]));
  return {
    month,
    goals: goals.map((g) => ({
      ...g,
      bankName: g.bankId == null ? null : (names.get(g.bankId) ?? null),
      progress: goalProgress(g, contributions, targets, month),
    })),
    allocation: allocationSummary(allocationState(accounts, goals, contributions)),
  };
}

export async function listGoals(db: Db, userId: number, month: Competence): Promise<GoalList> {
  return toList(await loadAll(db, userId), month);
}

/** Meta com aportes, metas mensais definidas e a agenda dos próximos 6 meses. */
export async function getGoal(db: Db, userId: number, id: number, month: Competence) {
  const data = await loadAll(db, userId);
  const list = toList(data, month);
  const goal = list.goals.find((g) => g.id === id);
  if (!goal) throw notFound();
  return {
    goal,
    contributions: data.contributions.filter((c) => c.goalId === id),
    monthlyTargets: data.targets.filter((t) => t.goalId === id).sort((a, b) => a.competence.localeCompare(b.competence)),
    schedule: monthTargetSchedule(goal, data.contributions, data.targets, month, 6),
    allocation: list.allocation,
  };
}

/**
 * Dinheiro das metas no mês para o limite seguro do orçamento: o que já está
 * guardado (reservado do saldo) e o que falta aportar na meta mensal.
 */
export async function goalsCashForMonth(
  db: Executor,
  userId: number,
  month: Competence,
): Promise<{ reservedCents: Cents; plannedCents: Cents }> {
  const [goals, contributions, targets] = await Promise.all([
    loadGoals(db, userId),
    loadContributions(db, userId),
    loadTargets(db, userId),
  ]);
  let reservedCents = 0;
  let plannedCents = 0;
  for (const g of goals) {
    if (!holdsReserve(g.status)) continue;
    const p = goalProgress(g, contributions, targets, month);
    reservedCents += Math.max(0, p.savedCents);
    plannedCents += p.monthPendingCents;
  }
  return { reservedCents, plannedCents };
}

// ─── Escritas ────────────────────────────────────────────────────────────────

/** Serializa as escritas de metas do usuário e trava as contas dele. */
async function lockAllocation(tx: DbTx, userId: number) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(${GOAL_LOCK_KEY}, ${userId})`);
  const accounts = await loadAccounts(tx, userId, true);
  const [goals, contributions] = await Promise.all([loadGoals(tx, userId), loadContributions(tx, userId)]);
  return { accounts, goals, contributions };
}

function assertAllocation(before: AllocationState, after: AllocationState) {
  const violation = allocationViolation(before, after);
  if (violation) throw badRequest(violation);
}

function assertGoalAccount(accounts: AllocationAccount[], bankId: number) {
  const acc = accounts.find((a) => a.id === bankId);
  if (!acc) throw notFound("Conta não encontrada");
  if (acc.isCredit) throw badRequest("O dinheiro da meta não pode ficar num cartão de crédito");
  return acc;
}

export type UpsertGoalInput = {
  id?: number;
  name: string;
  kind: GoalKind;
  icon: string | null;
  targetAmountCents: Cents;
  initialAmountCents: Cents;
  plannedMonthlyCents: Cents | null;
  targetMonth: Competence | null;
  bankId: number | null;
  priority: number;
  status: GoalStatus;
};

/**
 * Cria ou edita uma meta. Valor inicial, conta e status mudam o reservado:
 * a mudança é validada (mesmo saldo não pode ficar em duas metas). Trocar a
 * conta da meta não move dinheiro; só muda onde a reserva é conferida.
 */
export async function upsertGoal(db: Db, userId: number, input: UpsertGoalInput): Promise<{ id: number }> {
  return db.transaction(async (tx) => {
    const { accounts, goals, contributions } = await lockAllocation(tx, userId);
    if (input.bankId != null) assertGoalAccount(accounts, input.bankId);

    const existing = input.id != null ? goals.find((g) => g.id === input.id) : undefined;
    if (input.id != null && !existing) throw notFound();

    const draft: Goal = {
      id: existing?.id ?? -1,
      name: input.name,
      kind: input.kind,
      icon: input.icon,
      targetCents: input.targetAmountCents,
      initialCents: input.initialAmountCents,
      plannedMonthlyCents: input.plannedMonthlyCents,
      targetMonth: input.targetMonth,
      bankId: input.bankId,
      priority: input.priority,
      status: input.status,
    };
    if (holdsReserve(draft.status) && savedCents(draft, contributions) < 0) {
      throw badRequest("O valor inicial não pode ser menor que o total já resgatado");
    }
    const nextGoals = existing ? goals.map((g) => (g.id === existing.id ? draft : g)) : [...goals, draft];
    assertAllocation(allocationState(accounts, goals, contributions), allocationState(accounts, nextGoals, contributions));

    const values = {
      name: input.name,
      kind: input.kind,
      icon: input.icon,
      targetAmount: centsToDecimal(input.targetAmountCents),
      initialAmount: centsToDecimal(input.initialAmountCents),
      plannedMonthly: input.plannedMonthlyCents == null ? null : centsToDecimal(input.plannedMonthlyCents),
      targetMonth: input.targetMonth,
      bankId: input.bankId,
      priority: input.priority,
      status: input.status,
    };
    if (existing) {
      await tx
        .update(financialGoals)
        .set({ ...values, updatedAt: new Date() })
        .where(and(eq(financialGoals.id, existing.id), eq(financialGoals.userId, userId)));
      return { id: existing.id };
    }
    const [row] = await tx.insert(financialGoals).values({ userId, ...values }).returning({ id: financialGoals.id });
    return { id: row.id };
  });
}

/**
 * Exclui a meta. Com aportes registrados ela é só cancelada (o histórico
 * fica e a reserva é liberada), sem mexer em saldo.
 */
export async function deleteGoal(db: Db, userId: number, id: number): Promise<{ deleted: boolean; cancelled: boolean }> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(${GOAL_LOCK_KEY}, ${userId})`);
    const [goal] = await tx
      .select({ id: financialGoals.id })
      .from(financialGoals)
      .where(and(eq(financialGoals.id, id), eq(financialGoals.userId, userId)));
    if (!goal) throw notFound();
    const [{ count }] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(goalContributions)
      .where(and(eq(goalContributions.goalId, id), eq(goalContributions.userId, userId)));
    if (count > 0) {
      await tx
        .update(financialGoals)
        .set({ status: "cancelled", updatedAt: new Date() })
        .where(and(eq(financialGoals.id, id), eq(financialGoals.userId, userId)));
      return { deleted: false, cancelled: true };
    }
    await tx.delete(goalMonthlyTargets).where(and(eq(goalMonthlyTargets.goalId, id), eq(goalMonthlyTargets.userId, userId)));
    await tx.delete(financialGoals).where(and(eq(financialGoals.id, id), eq(financialGoals.userId, userId)));
    return { deleted: true, cancelled: false };
  });
}

export type ContributeInput = {
  goalId: number;
  /** > 0 guarda; < 0 resgata. */
  amountCents: Cents;
  date: string;
  /** Aporte: conta de onde o dinheiro sai. */
  fromBankId: number | null;
  /** Resgate: conta para onde o dinheiro volta. */
  toBankId: number | null;
  note: string | null;
  clientRequestId: string;
};

export type ContributeResult = { id: number; duplicate: boolean; moved: boolean };

/**
 * Guarda (aporte) ou resgata dinheiro de uma meta. Não é despesa: não
 * aparece em despesas, categorias, orçamento nem histórico de gastos.
 * - Aporte de outra conta para a conta da meta: move o saldo (transferência).
 * - Resgate da conta da meta para outra conta: move o saldo de volta.
 * - Sem duas contas diferentes: só reserva (o dinheiro fica onde está).
 * Idempotente pelo clientRequestId.
 */
export async function contribute(db: Db, userId: number, input: ContributeInput): Promise<ContributeResult> {
  return db.transaction(async (tx) => {
    const { accounts, goals, contributions } = await lockAllocation(tx, userId);

    const previous = async () => {
      const [p] = await tx
        .select({ id: goalContributions.id, fromBankId: goalContributions.fromBankId })
        .from(goalContributions)
        .where(and(eq(goalContributions.userId, userId), eq(goalContributions.clientRequestId, input.clientRequestId)))
        .limit(1);
      return p ? { id: p.id, duplicate: true, moved: p.fromBankId != null } : null;
    };
    const repeated = await previous();
    if (repeated) return repeated;

    const goal = goals.find((g) => g.id === input.goalId);
    if (!goal) throw notFound();
    const deposit = input.amountCents > 0;
    const abs = Math.abs(input.amountCents);
    if (deposit && !holdsReserve(goal.status)) {
      throw badRequest("Meta concluída ou cancelada não recebe aportes. Reative a meta para guardar dinheiro.");
    }
    const saved = savedCents(goal, contributions);
    if (!deposit && abs > saved) throw badRequest("O resgate é maior que o valor guardado na meta");

    for (const id of [input.fromBankId, input.toBankId]) if (id != null) assertGoalAccount(accounts, id);

    // Origem e destino do dinheiro: a conta da meta é sempre uma das pontas
    const src = deposit ? input.fromBankId : goal.bankId;
    const dst = deposit ? goal.bankId : input.toBankId;
    const moved = src != null && dst != null && src !== dst;
    let nextAccounts = accounts;
    if (moved) {
      const from = accounts.find((a) => a.id === src)!;
      const to = accounts.find((a) => a.id === dst)!;
      if (from.balanceCents == null || to.balanceCents == null) {
        throw badRequest("Para mover o dinheiro, as duas contas precisam ter saldo informado");
      }
      if (from.balanceCents < abs) throw badRequest(`Saldo insuficiente na conta ${from.name}`);
      nextAccounts = accounts.map((a) =>
        a.id === src ? { ...a, balanceCents: a.balanceCents! - abs } : a.id === dst ? { ...a, balanceCents: a.balanceCents! + abs } : a,
      );
    }

    const draft: Contribution = {
      id: -1,
      goalId: goal.id,
      amountCents: input.amountCents,
      competence: competenceOfDate(input.date),
      date: input.date,
      fromBankId: moved ? src : null,
      toBankId: moved ? dst : null,
      note: input.note,
    };
    // Sempre validado: resgatar de meta concluída/cancelada para outra conta não
    // reserva nada, mas tira saldo da conta e pode invadir a reserva de outra meta
    assertAllocation(allocationState(accounts, goals, contributions), allocationState(nextAccounts, goals, [...contributions, draft]));

    const [row] = await tx
      .insert(goalContributions)
      .values({
        userId,
        goalId: goal.id,
        amount: centsToDecimal(input.amountCents),
        competence: draft.competence,
        date: input.date,
        fromBankId: draft.fromBankId,
        toBankId: draft.toBankId,
        note: input.note,
        clientRequestId: input.clientRequestId,
      })
      .onConflictDoNothing()
      .returning({ id: goalContributions.id });
    if (!row) {
      const again = await previous();
      if (again) return again;
      throw new TRPCError({ code: "CONFLICT", message: "Aporte já registrado" });
    }
    if (moved) {
      await adjustDebitBalanceById(tx, userId, src!, -abs);
      await adjustDebitBalanceById(tx, userId, dst!, abs);
    }
    return { id: row.id, duplicate: false, moved };
  });
}

/**
 * Exclui um aporte/resgate. Se ele moveu saldo entre contas, a transferência
 * é desfeita, desde que as duas contas ainda existam com saldo informado:
 * desfazer só uma ponta criaria (ou sumiria com) dinheiro. Excluir um resgate
 * volta a reservar o valor e é validado.
 */
export async function deleteContribution(db: Db, userId: number, id: number): Promise<boolean> {
  return db.transaction(async (tx) => {
    const { accounts, goals, contributions } = await lockAllocation(tx, userId);
    const c = contributions.find((x) => x.id === id);
    if (!c) return false;
    const goal = goals.find((g) => g.id === c.goalId);
    const abs = Math.abs(c.amountCents);
    const hasBalance = (bankId: number | null) => accounts.some((a) => a.id === bankId && a.balanceCents != null);
    const moved = c.fromBankId != null && c.toBankId != null && hasBalance(c.fromBankId) && hasBalance(c.toBankId);

    const nextAccounts = moved
      ? accounts.map((a) =>
          a.id === c.toBankId
            ? { ...a, balanceCents: a.balanceCents! - abs }
            : a.id === c.fromBankId
              ? { ...a, balanceCents: a.balanceCents! + abs }
              : a,
        )
      : accounts;
    const rest = contributions.filter((x) => x.id !== id);
    if (goal && savedCents(goal, rest) < 0) throw badRequest("Excluir este aporte deixaria a meta com valor guardado negativo");
    // Sempre validado: desfazer a transferência de uma meta concluída/cancelada
    // também tira saldo de uma conta que pode estar reservada para outra meta
    assertAllocation(allocationState(accounts, goals, contributions), allocationState(nextAccounts, goals, rest));

    await tx.delete(goalContributions).where(and(eq(goalContributions.id, id), eq(goalContributions.userId, userId)));
    if (moved) {
      await adjustDebitBalanceById(tx, userId, c.toBankId!, -abs);
      await adjustDebitBalanceById(tx, userId, c.fromBankId!, abs);
    }
    return true;
  });
}

/** Meta mensal de uma competência; null volta para a automática (aporte planejado ou data limite). */
export async function setMonthlyTarget(
  db: Db,
  userId: number,
  input: { goalId: number; competence: Competence; amountCents: Cents | null },
): Promise<void> {
  const [goal] = await db
    .select({ id: financialGoals.id })
    .from(financialGoals)
    .where(and(eq(financialGoals.id, input.goalId), eq(financialGoals.userId, userId)));
  if (!goal) throw notFound();
  const where = and(
    eq(goalMonthlyTargets.userId, userId),
    eq(goalMonthlyTargets.goalId, input.goalId),
    eq(goalMonthlyTargets.competence, input.competence),
  );
  if (input.amountCents == null) {
    await db.delete(goalMonthlyTargets).where(where);
    return;
  }
  const amount = centsToDecimal(input.amountCents);
  await db
    .insert(goalMonthlyTargets)
    .values({ userId, goalId: input.goalId, competence: input.competence, amount })
    .onConflictDoUpdate({ target: [goalMonthlyTargets.goalId, goalMonthlyTargets.competence], set: { amount } });
}

/** Conta excluída: as metas dela perdem o vínculo (a reserva continua global). */
export async function unlinkGoalBank(tx: DbTx, userId: number, bankId: number): Promise<void> {
  await tx
    .update(financialGoals)
    .set({ bankId: null, updatedAt: new Date() })
    .where(and(eq(financialGoals.userId, userId), eq(financialGoals.bankId, bankId)));
}
