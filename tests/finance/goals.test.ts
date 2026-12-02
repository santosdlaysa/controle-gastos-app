import { describe, expect, it } from "vitest";
import {
  allocationSummary,
  allocationViolation,
  goalPace,
  goalProgress,
  holdsReserve,
  monthTarget,
  monthTargetSchedule,
  savedCents,
  type AllocationAccount,
  type AllocationState,
} from "../../server/finance/goals";
import type { Contribution, Goal, GoalTarget } from "../../server/finance/types";

const M = "2026-12";

const goal = (over: Partial<Goal> = {}): Goal => ({
  id: 1,
  name: "Viagem",
  kind: "travel",
  icon: null,
  targetCents: 1_200_000,
  initialCents: 0,
  plannedMonthlyCents: null,
  targetMonth: null,
  bankId: null,
  priority: 0,
  status: "active",
  ...over,
});

let seq = 0;
const contrib = (amountCents: number, competence: string, goalId = 1): Contribution => ({
  id: ++seq,
  goalId,
  amountCents,
  competence,
  date: `${competence}-10`,
  fromBankId: null,
  toBankId: null,
  note: null,
});

describe("guardado e meta mensal", () => {
  it("guardado = valor inicial + aportes − resgates, só da meta", () => {
    const g = goal({ initialCents: 50_000 });
    const cs = [contrib(10_000, "2026-10"), contrib(-3_000, "2026-11"), contrib(99_999, "2026-11", 2)];
    expect(savedCents(g, cs)).toBe(57_000);
    expect(savedCents(g, cs, "2026-11")).toBe(60_000);
  });

  it("meta mensal automática: ceil(falta ÷ meses até a data limite, inclusive)", () => {
    // Falta 1.000,00 em 3 meses (dez, jan, fev) → 333,34
    const g = goal({ targetCents: 100_000, targetMonth: "2027-02" });
    expect(monthTarget(g, [], [], M)).toEqual({ amountCents: 33_334, source: "auto" });
    // No mês da data limite: tudo o que falta; depois dela também
    expect(monthTarget(g, [], [], "2027-02").amountCents).toBe(100_000);
    expect(monthTarget(g, [], [], "2027-05").amountCents).toBe(100_000);
  });

  it("aportes do próprio mês não mudam a meta do mês; meses anteriores sim", () => {
    const g = goal({ targetCents: 100_000, targetMonth: "2027-01" });
    expect(monthTarget(g, [contrib(50_000, M)], [], M).amountCents).toBe(50_000);
    expect(monthTarget(g, [contrib(40_000, "2026-11")], [], M).amountCents).toBe(30_000);
  });

  it("prioridade: meta do mês > aporte planejado > automática; sem nada: null", () => {
    const g = goal({ targetCents: 100_000, targetMonth: "2027-12", plannedMonthlyCents: 20_000 });
    const targets: GoalTarget[] = [{ goalId: 1, competence: M, amountCents: 5_000 }];
    expect(monthTarget(g, [], targets, M)).toEqual({ amountCents: 5_000, source: "month" });
    expect(monthTarget(g, [], targets, "2027-01")).toEqual({ amountCents: 20_000, source: "planned" });
    expect(monthTarget(goal({ targetMonth: null }), [], [], M)).toEqual({ amountCents: null, source: null });
  });

  it("planejado não passa do que falta; meta atingida ou não ativa não tem meta mensal", () => {
    expect(monthTarget(goal({ targetCents: 10_000, plannedMonthlyCents: 20_000 }), [], [], M).amountCents).toBe(10_000);
    expect(monthTarget(goal({ targetCents: 10_000, initialCents: 10_000, plannedMonthlyCents: 5_000 }), [], [], M).amountCents).toBeNull();
    expect(monthTarget(goal({ status: "paused", plannedMonthlyCents: 5_000 }), [], [], M).amountCents).toBeNull();
  });

  it("agenda dos próximos meses com origem e aportado", () => {
    const g = goal({ targetCents: 60_000, targetMonth: "2027-02" });
    const s = monthTargetSchedule(g, [contrib(20_000, M)], [{ goalId: 1, competence: "2027-01", amountCents: 1_000 }], M, 3);
    expect(s).toEqual([
      { competence: "2026-12", amountCents: 20_000, source: "auto", contributedCents: 20_000 },
      { competence: "2027-01", amountCents: 1_000, source: "month", contributedCents: 0 },
      { competence: "2027-02", amountCents: 40_000, source: "auto", contributedCents: 0 },
    ]);
  });
});

describe("progresso real x projeção", () => {
  it("progresso real é guardado ÷ alvo, separado da projeção", () => {
    const g = goal({ targetCents: 1_000_000, initialCents: 250_000, plannedMonthlyCents: 100_000, targetMonth: "2027-06" });
    const p = goalProgress(g, [], [], M);
    expect(p).toMatchObject({ savedCents: 250_000, remainingCents: 750_000, percent: 25, completed: false });
    // Ritmo 1.000/mês a partir de dez: dez..jul = 8 meses → conclui em jul/2027, depois da data limite
    expect(p.projection).toEqual({
      basis: "planned",
      paceCents: 100_000,
      projectedMonth: "2027-07",
      meetsDeadline: false,
      requiredMonthlyCents: 107_143,
    });
    expect(p.onTrack).toBe(false);
    expect(p.monthPendingCents).toBe(100_000);
  });

  it("aporte do mês reduz o que falta no mês e entra na projeção", () => {
    const g = goal({ targetCents: 300_000, plannedMonthlyCents: 100_000, targetMonth: "2027-02" });
    const p = goalProgress(g, [contrib(100_000, M)], [], M);
    expect(p.monthContributedCents).toBe(100_000);
    expect(p.monthPendingCents).toBe(0);
    expect(p.projection.projectedMonth).toBe("2027-02");
    expect(p.onTrack).toBe(true);
  });

  it("sem aporte planejado, o ritmo é a média dos 3 meses anteriores", () => {
    const g = goal({ targetCents: 100_000 });
    const cs = [contrib(30_000, "2026-09"), contrib(30_000, "2026-10"), contrib(-3_000, "2026-11"), contrib(9_999, M)];
    expect(goalPace(g, cs, M)).toEqual({ basis: "average", paceCents: 19_000 });
    expect(goalPace(g, [contrib(5_000, M)], M)).toEqual({ basis: "none", paceCents: 0 });
  });

  it("sem ritmo não há projeção; sem data limite onTrack é null", () => {
    const p = goalProgress(goal(), [], [], M);
    expect(p.projection.projectedMonth).toBeNull();
    expect(p.onTrack).toBeNull();
    const withDeadline = goalProgress(goal({ targetMonth: "2027-06" }), [], [], M);
    expect(withDeadline.onTrack).toBe(false);
  });

  it("meta atingida: 100%, concluída e no prazo", () => {
    const p = goalProgress(goal({ targetCents: 10_000, targetMonth: "2027-01" }), [contrib(12_000, "2026-11")], [], M);
    expect(p).toMatchObject({ percent: 100, completed: true, remainingCents: 0, onTrack: true });
    expect(p.projection.requiredMonthlyCents).toBe(0);
  });

  it("é determinística (mesma entrada, mesmo resultado)", () => {
    const g = goal({ targetCents: 500_000, targetMonth: "2027-08", plannedMonthlyCents: 30_000 });
    const cs = [contrib(10_000, "2026-11")];
    expect(goalProgress(g, cs, [], M)).toEqual(goalProgress(g, cs, [], M));
  });
});

describe("alocação exclusiva", () => {
  const accounts: AllocationAccount[] = [
    { id: 10, name: "Nubank", balanceCents: 100_000, isCredit: false },
    { id: 11, name: "Itaú", balanceCents: 50_000, isCredit: false },
    { id: 12, name: "Cartão", balanceCents: null, isCredit: true },
    { id: 13, name: "Sem saldo", balanceCents: null, isCredit: false },
  ];
  const state = (reserves: AllocationState["reserves"], accs = accounts): AllocationState => ({ accounts: accs, reserves });

  it("só metas ativas e pausadas reservam saldo", () => {
    expect(holdsReserve("active")).toBe(true);
    expect(holdsReserve("paused")).toBe(true);
    expect(holdsReserve("done")).toBe(false);
    expect(holdsReserve("cancelled")).toBe(false);
  });

  it("resumo: disponível, reservado e livre por conta e no total", () => {
    const s = allocationSummary(state([{ goalId: 1, bankId: 10, savedCents: 30_000 }, { goalId: 2, bankId: null, savedCents: 20_000 }]));
    expect(s).toMatchObject({ availableCents: 150_000, reservedCents: 50_000, freeCents: 100_000, overallocated: false });
    expect(s.accounts).toEqual([{ bankId: 10, name: "Nubank", balanceCents: 100_000, reservedCents: 30_000, freeCents: 70_000, overallocated: false }]);
  });

  it("o mesmo saldo da conta não pode ir para duas metas", () => {
    const before = state([{ goalId: 1, bankId: 10, savedCents: 80_000 }]);
    const after = state([{ goalId: 1, bankId: 10, savedCents: 80_000 }, { goalId: 2, bankId: 10, savedCents: 30_000 }]);
    expect(allocationViolation(before, after)).toMatch(/Nubank não tem saldo livre suficiente: R\$ 200,00/);
    const ok = state([{ goalId: 1, bankId: 10, savedCents: 80_000 }, { goalId: 2, bankId: 10, savedCents: 20_000 }]);
    expect(allocationViolation(before, ok)).toBeNull();
  });

  it("global: metas sem conta não passam da soma dos saldos livres", () => {
    const before = state([{ goalId: 1, bankId: 10, savedCents: 100_000 }]);
    expect(allocationViolation(before, state([...before.reserves, { goalId: 2, bankId: null, savedCents: 50_000 }]))).toBeNull();
    expect(allocationViolation(before, state([...before.reserves, { goalId: 2, bankId: null, savedCents: 50_001 }]))).toMatch(
      /Saldo livre insuficiente: R\$ 500,00/,
    );
  });

  it("sem nenhuma conta com saldo, não há o que reservar", () => {
    const none = accounts.map((a) => ({ ...a, balanceCents: null }));
    expect(allocationViolation(state([], none), state([{ goalId: 1, bankId: null, savedCents: 1 }], none))).toMatch(/Nenhuma conta tem saldo/);
  });

  it("conta sem saldo informado não pode guardar dinheiro de meta", () => {
    expect(allocationViolation(state([]), state([{ goalId: 1, bankId: 13, savedCents: 1_000 }]))).toMatch(/Sem saldo não tem saldo informado/);
  });

  it("saldo que caiu abaixo do reservado não bloqueia resgate, mas bloqueia novo aporte", () => {
    const low = accounts.map((a) => (a.id === 10 ? { ...a, balanceCents: 10_000 } : a));
    const before = state([{ goalId: 1, bankId: 10, savedCents: 80_000 }], low);
    expect(allocationSummary(before).overallocated).toBe(true);
    expect(allocationViolation(before, state([{ goalId: 1, bankId: 10, savedCents: 70_000 }], low))).toBeNull();
    expect(allocationViolation(before, state([{ goalId: 1, bankId: 10, savedCents: 80_001 }], low))).not.toBeNull();
  });

  it("transferência para a conta da meta: a reserva acompanha o saldo movido", () => {
    const before = state([{ goalId: 1, bankId: 11, savedCents: 50_000 }]);
    const moved = accounts.map((a) => (a.id === 10 ? { ...a, balanceCents: 70_000 } : a.id === 11 ? { ...a, balanceCents: 80_000 } : a));
    expect(allocationViolation(before, state([{ goalId: 1, bankId: 11, savedCents: 80_000 }], moved))).toBeNull();
  });
});
