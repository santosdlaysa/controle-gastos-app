import { describe, expect, it } from "vitest";
import {
  buildSeedPlan,
  findCartao,
  mesDaParcela,
  parcelaCents,
  parseSeedArgs,
  PARCELAMENTOS,
  type ExistingData,
  type ExistingExpense,
} from "../../scripts/seed-dados-pessoais-plano";

const vazio = (over: Partial<ExistingData> = {}): ExistingData => ({
  user: { id: 1, email: "x@y.com" },
  income: null,
  deductions: [],
  revenues: [],
  budget: { variableBudgetCents: null, categories: [] },
  categories: [],
  banks: [],
  recurrences: [],
  expenses: [],
  goals: [],
  ...over,
});

const despesa = (over: Partial<ExistingExpense>): ExistingExpense => ({
  id: 1,
  name: "x",
  month: "2026-12",
  valueCents: 100,
  date: "2026-12-10",
  clientId: null,
  quantity: null,
  installmentNumber: null,
  installmentTotal: null,
  bank: null,
  bankId: null,
  paymentType: null,
  paid: false,
  invoiceMonth: null,
  ...over,
});

describe("seed de dados pessoais", () => {
  it("todas as validações informadas batem em centavos", () => {
    const plan = buildSeedPlan(vazio());
    const falhas = plan.validacoes.filter((v) => !v.ok && !v.item.startsWith("Meta do carro"));
    expect(falhas).toEqual([]);
  });

  it("meta do carro: aportes planejados + 13º não chegam aos R$ 20.000 (avisa a diferença)", () => {
    const v = buildSeedPlan(vazio()).validacoes.find((x) => x.item.startsWith("Meta do carro"))!;
    expect(v.calculadoCents).toBe(1_810_000);
    expect(v.ok).toBe(false);
  });

  it("GTA 6 soma exatamente R$ 449,90 com a última parcela ajustada", () => {
    const gta = PARCELAMENTOS.find((p) => p.name === "GTA 6")!;
    const soma = [1, 2, 3, 4].reduce((s, n) => s + parcelaCents(gta, n), 0);
    expect(soma).toBe(44_990);
    expect(mesDaParcela(gta, 4)).toBe("2027-03");
  });

  it("conta vazia: cria cartão com ciclo, renda bruta com vale zerado e nada marcado como pago", () => {
    const plan = buildSeedPlan(vazio());
    const card = plan.actions.find((a) => a.tabela === "banks")!;
    expect(card.acao).toBe("CRIAR");
    expect(card.op).toMatchObject({ op: "bank.create", input: { isCredit: true, closingDay: 22, dueDay: 5 } });
    const renda = plan.actions.find((a) => a.tabela === "incomes")!;
    expect(renda.op).toMatchObject({ op: "income.updateProfile", input: { salaryMode: "gross", grossSalaryCents: 420_576, valeCents: 0 } });
    for (const a of plan.actions) {
      if (a.op.op === "expense.create") expect(a.op.input.paid).toBe(false);
    }
    // Benefício restrito e estimado; receitas extras estimadas
    const revs = plan.actions.filter((a) => a.op.op === "income.upsertRevenue");
    expect(revs).toHaveLength(3);
    for (const r of revs) if (r.op.op === "income.upsertRevenue") expect(r.op.input.isEstimate).toBe(true);
  });

  it("parcela já lançada em dezembro é preservada e só gera as futuras que faltam", () => {
    const plan = buildSeedPlan(
      vazio({
        expenses: [despesa({ id: 7, name: "PS5", valueCents: 49_000, installmentNumber: 3, installmentTotal: 6 })],
      }),
    );
    const ps5 = plan.actions.find((a) => a.descricao === "PS5")!;
    expect(ps5.op).toEqual({ op: "expense.generateInstallments", id: 7 });
    expect(ps5.detalhe).toContain("confirma a numeração 3/6");
  });

  it("recorrência com o mesmo nome é preservada; despesa de dezembro lançada à mão faz a recorrência começar em janeiro", () => {
    const plan = buildSeedPlan(
      vazio({
        recurrences: [{ id: 1, name: "Academia", startMonth: "2026-01", endMonth: null, active: true, amountCents: 12_500 }],
        expenses: [despesa({ id: 9, name: "Luz", valueCents: 20_000 })],
      }),
    );
    expect(plan.actions.find((a) => a.descricao === "Academia")!.acao).toBe("PRESERVAR");
    const luz = plan.actions.find((a) => a.descricao === "Energia elétrica")!;
    expect(luz.op).toMatchObject({ op: "recurrence.create", input: { startMonth: "2027-01" } });
    expect(plan.naoReconhecidas.map((e) => e.id)).not.toContain(9);
  });

  it("conta fixa já lançada como parcelada (Facul, Pos) não vira recorrência; Luz que termina em dez começa em jan", () => {
    const plan = buildSeedPlan(
      vazio({
        expenses: [
          despesa({ id: 30, name: "Facul", valueCents: 41_700, installmentNumber: 7, installmentTotal: 48, bank: "Nubank", paymentType: "credit" }),
          despesa({ id: 31, name: "Facul", month: "2027-01", valueCents: 41_700, installmentNumber: 8, installmentTotal: 48, bank: "Nubank" }),
          despesa({ id: 32, name: "Pos", valueCents: 18_300, installmentNumber: 15, installmentTotal: 18 }),
          despesa({ id: 33, name: "Pos", month: "2027-03", valueCents: 18_300, installmentNumber: 18, installmentTotal: 18 }),
          despesa({ id: 34, name: "Luz", valueCents: 20_000, installmentNumber: 5, installmentTotal: 5, bank: "Nubank" }),
        ],
      }),
    );
    const facul = plan.actions.find((a) => a.descricao === "Faculdade")!;
    expect(facul.acao).toBe("PRESERVAR");
    expect(facul.op.op).toBe("none");
    expect(plan.actions.find((a) => a.descricao.startsWith("Outra despesa"))!.acao).toBe("PRESERVAR");
    expect(plan.actions.find((a) => a.descricao === "Energia elétrica")!.op).toMatchObject({ input: { startMonth: "2027-01" } });
    expect(plan.naoReconhecidas).toEqual([]);
    expect(plan.avisos.some((a) => a.includes("Faculdade (Nubank)"))).toBe(true);
  });

  it("compras individuais já na fatura de janeiro do cartão evitam o lançamento de R$ 404", () => {
    const plan = buildSeedPlan(
      vazio({
        banks: [{ id: 3, name: "Banco do Brasil", isCredit: true, creditLimitCents: 277_600, closingDay: 22, dueDay: 5 }],
        expenses: [
          despesa({ id: 20, name: "Mercado", valueCents: 20_400, bankId: 3, bank: "Banco do Brasil", paymentType: "credit", invoiceMonth: "2027-01" }),
          despesa({ id: 21, name: "Farmácia", valueCents: 20_000, bankId: 3, bank: "Banco do Brasil", paymentType: "credit", invoiceMonth: "2027-01" }),
        ],
      }),
    );
    const compras = plan.actions.find((a) => a.descricao.startsWith("Compras novas"))!;
    expect(compras.acao).toBe("PRESERVAR");
    expect(plan.actions.find((a) => a.tabela === "banks")!.acao).toBe("PRESERVAR");
  });

  it("reconhece o cartão BB por nomes comuns", () => {
    const b = (name: string, isCredit = true) => ({ id: 1, name, isCredit, creditLimitCents: null, closingDay: null, dueDay: null });
    expect(findCartao([b("Cartão BB")])?.name).toBe("Cartão BB");
    expect(findCartao([b("Ourocard")])?.name).toBe("Ourocard");
    expect(findCartao([b("Nubank")])).toBeNull();
    expect(findCartao([b("Banco do Brasil", false)])).toBeNull();
  });

  it("argumentos", () => {
    expect(parseSeedArgs(["--api", "https://a.com/", "--execute"], {})).toEqual({ api: "https://a.com", token: null, execute: true });
    expect(() => parseSeedArgs(["--x"], {})).toThrow();
  });
});
