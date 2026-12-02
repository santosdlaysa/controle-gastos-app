import { describe, expect, it } from "vitest";
import {
  deductionDebts,
  freedByInstallments,
  freedSchedule,
  groupStatus,
  groupStatuses,
  installmentAmounts,
  installmentPlan,
  planFromQuantity,
  recurrenceDebt,
  summarizeDebts,
} from "../../server/finance/installments";
import { materializationLimit, occurrenceDate, occurrencesFor } from "../../server/finance/materialize";
import type { Deduction, InstallmentRow, Recurrence } from "../../server/finance/types";

const row = (n: number, month: string, valueCents: number, paid = false, extra: Partial<InstallmentRow> = {}): InstallmentRow => ({
  id: n,
  name: "TV",
  month,
  valueCents,
  paid,
  installmentGroupId: "g1",
  installmentNumber: n,
  installmentTotal: 4,
  installmentEndMonth: "2027-02",
  bank: null,
  paymentType: "credit",
  ...extra,
});

const rec = (over: Partial<Recurrence> = {}): Recurrence => ({
  id: 1,
  name: "Academia",
  category: "saude",
  amountCents: 9_990,
  amountIsEstimate: false,
  dayOfMonth: 10,
  startMonth: "2026-10",
  endMonth: null,
  paymentType: null,
  paidWithBenefit: false,
  bankId: null,
  expenseType: "fixed",
  active: true,
  ...over,
});

describe("planos de parcela", () => {
  it("interpreta o texto legado n/m", () => {
    expect(planFromQuantity("3/10", "2026-12")).toEqual({ current: 3, total: 10, startMonth: "2026-10", endMonth: "2027-07" });
    expect(planFromQuantity(" 1 / 2 ", "2026-12")).toEqual({ current: 1, total: 2, startMonth: "2026-12", endMonth: "2027-01" });
    expect(planFromQuantity("5/3", "2026-12")).toBeNull();
    expect(planFromQuantity("0/3", "2026-12")).toBeNull();
    expect(planFromQuantity("2 unidades", "2026-12")).toBeNull();
    expect(planFromQuantity(null, "2026-12")).toBeNull();
  });

  it("plano atravessa a virada do ano", () => {
    expect(installmentPlan("2027-01", 2, 12)).toEqual({ current: 2, total: 12, startMonth: "2026-12", endMonth: "2027-11" });
  });

  it("R$ 449,90 em 4x: resto na última parcela, soma exata", () => {
    const parts = installmentAmounts(44_990, 4, "total");
    expect(parts).toEqual([11_247, 11_247, 11_247, 11_249]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(44_990);
  });

  it("valor da parcela informado: todas iguais", () => {
    expect(installmentAmounts(11_248, 4, "perInstallment")).toEqual([11_248, 11_248, 11_248, 11_248]);
  });

  it("divisões exatas e de 1 centavo", () => {
    expect(installmentAmounts(1_000, 3, "total")).toEqual([333, 333, 334]);
    expect(installmentAmounts(1, 2, "total")).toEqual([0, 1]);
  });
});

describe("groupStatus", () => {
  // 4x de 112,47 (última 112,49) de nov/2026 a fev/2027
  const rows = [row(1, "2026-11", 11_247, true), row(2, "2026-12", 11_247, false), row(3, "2027-01", 11_247), row(4, "2027-02", 11_249)];

  it("restante = parcelas de asOf em diante não pagas", () => {
    const s = groupStatus(rows, "2026-12");
    expect(s).toMatchObject({ total: 4, paidCount: 1, remainingCount: 3, remainingCents: 33_743, endMonth: "2027-02", freedFromMonth: "2027-03" });
    expect(s.installmentCents).toBe(11_249);
  });

  it("parcela do mês paga sai do restante; meses passados contam como pagos", () => {
    const paid = rows.map((r) => (r.installmentNumber === 2 ? { ...r, paid: true } : r));
    expect(groupStatus(paid, "2026-12")).toMatchObject({ remainingCount: 2, remainingCents: 22_496 });
    expect(groupStatus(rows, "2027-02")).toMatchObject({ paidCount: 3, remainingCount: 1, remainingCents: 11_249 });
    expect(groupStatus(rows, "2027-03")).toMatchObject({ remainingCount: 0, remainingCents: 0 });
  });

  it("parcelas ainda não lançadas contam com o valor mensal", () => {
    const partial = [row(1, "2026-11", 5_000, false, { installmentTotal: 3, installmentEndMonth: "2027-01" })];
    expect(groupStatus(partial, "2026-11")).toMatchObject({ remainingCount: 3, remainingCents: 15_000 });
  });

  it("valor liberado no mês seguinte ao término", () => {
    const groups = groupStatuses([...rows, row(1, "2026-12", 5_000, false, { installmentGroupId: "g2", installmentTotal: 1, installmentEndMonth: "2026-12", name: "Fone" })], "2026-12");
    expect(groups.map((g) => g.groupId)).toEqual(["g2", "g1"]);
    expect(freedByInstallments("2027-01", groups)).toBe(5_000);
    expect(freedByInstallments("2027-03", groups)).toBe(11_249);
    expect(freedByInstallments("2027-02", groups)).toBe(0);
  });
});

describe("recorrências (puras)", () => {
  it("occurrencesFor: início, término, pausa e mês pulado", () => {
    const r = rec({ startMonth: "2026-10", endMonth: "2027-01" });
    expect(occurrencesFor(r, "2026-09")).toBe(false);
    expect(occurrencesFor(r, "2026-10")).toBe(true);
    expect(occurrencesFor(r, "2027-01")).toBe(true);
    expect(occurrencesFor(r, "2027-02")).toBe(false);
    expect(occurrencesFor(r, "2026-11", new Set(["2026-11"]))).toBe(false);
    expect(occurrencesFor(rec({ active: false }), "2026-11")).toBe(false);
  });

  it("sem término continua indefinidamente (pela regra)", () => {
    expect(occurrencesFor(rec(), "2040-05")).toBe(true);
  });

  it("materializa só até o mês seguinte ao atual; dia limitado ao fim do mês", () => {
    expect(materializationLimit("2026-12-02")).toBe("2027-01");
    expect(occurrenceDate("2027-02", 31)).toBe("2027-02-28T12:00:00.000Z");
    expect(occurrenceDate("2027-02", null)).toBe("2027-02-01T12:00:00.000Z");
  });

  it("dívida de recorrência com término: restante sem pagas e sem pulados", () => {
    const r = rec({ startMonth: "2026-06", endMonth: "2027-03", amountCents: 50_000 });
    const materialized = new Map([
      ["2026-12", { valueCents: 50_000, paid: true }],
      ["2027-01", { valueCents: 48_000, paid: false }],
    ]);
    const d = recurrenceDebt(r, "2026-12", materialized, new Set(["2027-02"]));
    // jan (48.000 editado) + mar (50.000); dez pago, fev pulado
    expect(d).toMatchObject({ remainingCount: 2, remainingCents: 98_000, endMonth: "2027-03", freedFromMonth: "2027-04" });
    expect(recurrenceDebt(rec(), "2026-12", new Map(), new Set())).toBeNull();
  });
});

describe("dívidas consolidadas", () => {
  const deduction = (over: Partial<Deduction>): Deduction => ({
    id: 1,
    description: "Consignado",
    nature: "consignado",
    amountCents: 30_000,
    startMonth: "2026-01",
    endMonth: "2027-03",
    installmentTotal: null,
    status: "active",
    notes: null,
    ...over,
  });

  it("consignado: restante até o término; sem término fica pendente", () => {
    const debts = deductionDebts(
      [
        deduction({}),
        deduction({ id: 2, endMonth: null }),
        deduction({ id: 3, nature: "inss" }), // não é dívida
        deduction({ id: 4, status: "paused" }),
        deduction({ id: 5, endMonth: "2026-11" }), // já terminou
      ],
      "2026-12",
    );
    expect(debts.map((d) => d.deductionId)).toEqual([1, 2]);
    expect(debts[0]).toMatchObject({ remainingCount: 4, remainingCents: 120_000, freedFromMonth: "2027-04", endPending: false });
    expect(debts[1]).toMatchObject({ remainingCents: null, endPending: true });
  });

  it("linha do tempo do valor liberado e totais", () => {
    expect(
      freedSchedule([
        { freedFromMonth: "2027-04", monthlyCents: 100 },
        { freedFromMonth: "2027-02", monthlyCents: 50 },
        { freedFromMonth: "2027-04", monthlyCents: 10 },
        { freedFromMonth: null, monthlyCents: 999 },
      ]),
    ).toEqual([
      { month: "2027-02", freedCents: 50, cumulativeFreedCents: 50 },
      { month: "2027-04", freedCents: 110, cumulativeFreedCents: 160 },
    ]);

    const group = groupStatus([row(4, "2027-02", 11_249)], "2026-12");
    const summary = summarizeDebts("2026-12", [group], [], deductionDebts([deduction({})], "2026-12"));
    expect(summary.totalRemainingCents).toBe(group.remainingCents + 120_000);
    expect(summary.monthlyCents).toBe(11_249 + 30_000);
    expect(summary.freedSchedule.map((s) => s.month)).toEqual(["2027-03", "2027-04"]);
  });
});
