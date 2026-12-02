import { describe, expect, it } from "vitest";
import {
  deductionEndMonth,
  freedByDeductions,
  incomeFor,
  isDeductionActive,
  isEndPending,
  netSalaryFor,
  revenueOccurrencesFor,
} from "../../server/finance/income";
import type { Deduction, IncomeProfile, Revenue, RevenueReceipt } from "../../server/finance/types";

const profile = (over: Partial<IncomeProfile> = {}): IncomeProfile => ({
  salaryCents: 500_000,
  valeCents: 80_000,
  otherCents: 20_000,
  grossSalaryCents: null,
  salaryMode: "net",
  netReferenceMonth: "2026-12",
  salaryDay: 5,
  salaryBankId: null,
  benefitDay: null,
  ...over,
});

let seq = 0;
const deduction = (over: Partial<Deduction> = {}): Deduction => ({
  id: ++seq,
  description: "Desconto",
  nature: "outro",
  amountCents: 10_000,
  startMonth: "2026-01",
  endMonth: null,
  installmentTotal: null,
  status: "active",
  notes: null,
  ...over,
});

const revenue = (over: Partial<Revenue> = {}): Revenue => ({
  id: ++seq,
  description: "Receita",
  kind: "extra",
  amountCents: 100_000,
  isEstimate: false,
  isRestricted: false,
  bankId: null,
  competence: "2026-12",
  expectedDate: null,
  receivedDate: null,
  receivedAmountCents: null,
  balanceApplied: false,
  startMonth: null,
  endMonth: null,
  dayOfMonth: null,
  ...over,
});

describe("isDeductionActive", () => {
  it("respeita início, término e pausa", () => {
    const d = deduction({ startMonth: "2026-03", endMonth: "2026-05" });
    expect(isDeductionActive(d, "2026-02")).toBe(false);
    expect(isDeductionActive(d, "2026-03")).toBe(true);
    expect(isDeductionActive(d, "2026-05")).toBe(true);
    expect(isDeductionActive(d, "2026-06")).toBe(false);
    expect(isDeductionActive({ ...d, status: "paused" }, "2026-04")).toBe(false);
    // encerrado continua valendo nos meses em que existiu
    expect(isDeductionActive({ ...d, status: "ended" }, "2026-04")).toBe(true);
  });

  it("parcelas definem o último mês", () => {
    expect(deductionEndMonth("2026-11", 3)).toBe("2027-01");
    expect(deductionEndMonth("2026-11", 1)).toBe("2026-11");
  });
});

describe("netSalaryFor", () => {
  it("modo bruto: bruto − descontos ativos no mês", () => {
    const p = profile({ salaryMode: "gross", grossSalaryCents: 700_000 });
    const ds = [
      deduction({ amountCents: 77_000, nature: "inss" }),
      deduction({ amountCents: 50_000, nature: "consignado", endMonth: "2026-12" }),
    ];
    expect(netSalaryFor("2026-12", p, ds)).toBe(573_000);
    // consignado terminou: valor liberado volta ao líquido
    expect(netSalaryFor("2027-01", p, ds)).toBe(623_000);
  });

  it("modo bruto nunca fica negativo", () => {
    const p = profile({ salaryMode: "gross", grossSalaryCents: 1_000 });
    expect(netSalaryFor("2026-12", p, [deduction({ amountCents: 5_000 })])).toBe(0);
  });

  it("modo líquido: desconto que termina libera valor", () => {
    const ds = [deduction({ amountCents: 30_000, nature: "consignado", endMonth: "2027-02" })];
    expect(netSalaryFor("2026-12", profile(), ds)).toBe(500_000);
    expect(netSalaryFor("2027-02", profile(), ds)).toBe(500_000);
    expect(netSalaryFor("2027-03", profile(), ds)).toBe(530_000);
  });

  it("modo líquido: desconto novo reduz o líquido a partir do início", () => {
    const ds = [deduction({ amountCents: 25_050, startMonth: "2027-02" })];
    expect(netSalaryFor("2027-01", profile(), ds)).toBe(500_000);
    expect(netSalaryFor("2027-02", profile(), ds)).toBe(474_950);
  });

  it("modo líquido: desconto ativo na referência já está no líquido informado", () => {
    expect(netSalaryFor("2027-06", profile(), [deduction({ amountCents: 10_000 })])).toBe(500_000);
  });

  it("sem perfil de renda: zero", () => {
    expect(netSalaryFor("2026-12", null, [])).toBe(0);
  });
});

describe("consignado sem término", () => {
  it("fica ativo nas projeções e marcado como término pendente", () => {
    const c = deduction({ nature: "consignado", startMonth: "2026-06", endMonth: null, amountCents: 40_000 });
    expect(isEndPending(c)).toBe(true);
    expect(isDeductionActive(c, "2029-12")).toBe(true);
    const p = profile({ salaryMode: "gross", grossSalaryCents: 600_000 });
    expect(netSalaryFor("2029-12", p, [c])).toBe(560_000);
    const m = incomeFor("2027-03", { income: p, deductions: [c], revenues: [], receipts: [] });
    expect(m.endPendingDeductionIds).toEqual([c.id]);
  });

  it("com término, pausado ou de outra natureza não é término pendente", () => {
    expect(isEndPending(deduction({ nature: "consignado", endMonth: "2027-01" }))).toBe(false);
    expect(isEndPending(deduction({ nature: "consignado", status: "paused" }))).toBe(false);
    expect(isEndPending(deduction({ nature: "plano" }))).toBe(false);
  });
});

describe("freedByDeductions", () => {
  it("valor liberado aparece no mês seguinte ao término", () => {
    const d = deduction({ endMonth: "2027-01", amountCents: 12_345 });
    expect(freedByDeductions("2027-01", [d])).toEqual([]);
    expect(freedByDeductions("2027-02", [d])).toEqual([{ deductionId: d.id, amountCents: 12_345 }]);
    expect(freedByDeductions("2027-03", [d])).toEqual([]);
  });
});

describe("receitas: prevista x recebida", () => {
  it("extra não recebida é confirmada; recebida é efetiva com o valor recebido", () => {
    const pending = revenue({ amountCents: 150_000, expectedDate: "2026-12-20" });
    const received = revenue({ amountCents: 80_000, receivedDate: "2026-12-10", receivedAmountCents: 75_000 });
    const occ = revenueOccurrencesFor("2026-12", [pending, received], []);
    expect(occ.map((o) => [o.status, o.amountCents, o.expectedCents])).toEqual([
      ["confirmado", 150_000, 150_000],
      ["efetivo", 75_000, 80_000],
    ]);
    expect(revenueOccurrencesFor("2027-01", [pending, received], [])).toEqual([]);
  });

  it("recorrente: previsto (ou estimado) até haver recebimento na competência", () => {
    const r = revenue({ kind: "recurring", competence: null, startMonth: "2026-10", endMonth: "2027-01", dayOfMonth: 31 });
    const est = revenue({ kind: "recurring", competence: null, startMonth: "2026-10", isEstimate: true });
    const receipts: RevenueReceipt[] = [
      { id: 1, revenueId: r.id, competence: "2026-11", receivedDate: "2026-11-30", amountCents: 99_000, balanceApplied: true },
    ];
    expect(revenueOccurrencesFor("2026-09", [r], receipts)).toEqual([]);
    const nov = revenueOccurrencesFor("2026-11", [r, est], receipts);
    expect(nov[0]).toMatchObject({ status: "efetivo", amountCents: 99_000, received: true, balanceApplied: true });
    expect(nov[1]).toMatchObject({ status: "estimado", received: false });
    const feb = revenueOccurrencesFor("2027-02", [r], receipts);
    expect(feb).toEqual([]);
    const dec = revenueOccurrencesFor("2027-01", [r], receipts);
    expect(dec[0]).toMatchObject({ status: "previsto", amountCents: 100_000, expectedDate: "2027-01-31" });
  });
});

describe("incomeFor", () => {
  it("soma líquido + outros + receitas; vale e receitas restritas ficam fora do fluxo bancário", () => {
    const m = incomeFor("2026-12", {
      income: profile(),
      deductions: [],
      revenues: [
        revenue({ amountCents: 30_000, receivedDate: "2026-12-01", receivedAmountCents: 30_000 }),
        revenue({ amountCents: 10_000 }),
        revenue({ amountCents: 40_000, isRestricted: true }),
      ],
      receipts: [],
    });
    expect(m.baseCents).toBe(520_000);
    expect(m.revenuesReceivedCents).toBe(30_000);
    expect(m.revenuesPendingCents).toBe(10_000);
    expect(m.totalCents).toBe(560_000);
    expect(m.restrictedBenefitCents).toBe(120_000);
    expect(m.salaryDate).toBe("2026-12-05");
  });

  it("override do mês substitui líquido + outros, receitas somam por cima", () => {
    const m = incomeFor("2026-12", {
      income: profile(),
      deductions: [],
      revenues: [revenue({ amountCents: 10_000 })],
      receipts: [],
      overrideCents: 300_000,
    });
    expect(m.baseCents).toBe(300_000);
    expect(m.totalCents).toBe(310_000);
  });

  it("desconto em folha nunca aparece como saída: só reduz o líquido", () => {
    const p = profile({ salaryMode: "gross", grossSalaryCents: 600_000, otherCents: 0 });
    const m = incomeFor("2026-12", { income: p, deductions: [deduction({ amountCents: 100_000 })], revenues: [], receipts: [] });
    expect(m.deductionsCents).toBe(100_000);
    expect(m.netSalaryCents).toBe(500_000);
    expect(m.totalCents).toBe(500_000);
  });
});
