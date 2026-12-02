import { describe, expect, it } from "vitest";
import {
  buildSeedPlan,
  CARTAO_BB,
  installmentValues,
  normalizeName,
  parseSeedArgs,
  PARCELAMENTOS,
  seedClientId,
  type ExistingData,
  type SeedAction,
} from "../../scripts/seed-dados-pessoais-plano";

const empty: ExistingData = {
  income: null,
  revenues: [],
  variableBudgetCents: null,
  banks: [],
  recurrences: [],
  expenses: [],
};

const byName = (actions: SeedAction[], descricao: string) => {
  const a = actions.find((x) => x.descricao === descricao);
  if (!a) throw new Error(`sem ação ${descricao}`);
  return a;
};

describe("seed de dados pessoais: plano", () => {
  const { actions, avisos } = buildSeedPlan({ mesInicial: "2026-12", cartaoBB: false }, empty);

  it("monta renda, vale, orçamento variável, cartão, 5 fixas e 6 parcelamentos, tudo a criar", () => {
    expect(actions.map((a) => a.tipo)).toEqual([
      "Renda",
      "Receita",
      "Orçamento",
      "Cartão",
      ...Array(5).fill("Recorrente"),
      ...Array(6).fill("Parcelado"),
    ]);
    expect(actions.every((a) => a.pular === null)).toBe(true);
  });

  it("salário líquido em centavos, sem mexer no vale do perfil", () => {
    expect(byName(actions, "Salário líquido").call).toEqual({
      procedure: "income.updateProfile",
      input: { salaryMode: "net", netCents: 269573 },
    });
  });

  it("vale como receita recorrente estimada e restrita (fora do saldo bancário)", () => {
    const call = byName(actions, "Vale (benefício)").call;
    expect(call.procedure).toBe("income.upsertRevenue");
    expect(call.input).toMatchObject({
      kind: "recurring",
      amountCents: 99100,
      isEstimate: true,
      isRestricted: true,
      bankId: null,
      startMonth: "2026-12",
      endMonth: null,
    });
  });

  it("orçamento só de variáveis: não envia limite total", () => {
    const call = byName(actions, "Orçamento de gastos variáveis").call;
    expect(call).toEqual({ procedure: "budget.updateDefaults", input: { variableBudgetCents: 60000 } });
  });

  it("cartão BB de crédito com limite e sem fechamento/vencimento", () => {
    expect(byName(actions, CARTAO_BB).call).toEqual({
      procedure: "bank.create",
      input: { name: CARTAO_BB, isCredit: true, creditLimit: 2776 },
    });
    expect(avisos.some((a) => a.includes("fechamento e vencimento desconhecidos"))).toBe(true);
  });

  it("fixas recorrentes mensais, natureza fixa, sem término, a partir do mês inicial", () => {
    const fixas = actions.filter((a) => a.tipo === "Recorrente");
    expect(fixas.map((a) => [a.descricao, a.call.input])).toEqual(
      [
        ["Faculdade", 41730],
        ["Academia", 12500],
        ["Vivo", 7000],
        ["Luz", 20000],
        ["Outra despesa", 18300],
      ].map(([name, cents]) => [
        name,
        expect.objectContaining({ amountCents: cents, startMonth: "2026-12", endMonth: null, expenseType: "fixed" }),
      ]),
    );
  });

  it("parcelamentos sem conta por padrão, com parcela atual e total corretos", () => {
    const parc = actions.filter((a) => a.tipo === "Parcelado");
    for (const a of parc) {
      expect(a.call.procedure).toBe("expense.create");
      expect(a.call.input).not.toHaveProperty("bank");
      expect(a.call.input).not.toHaveProperty("paymentType");
    }
    expect(byName(actions, "PS5").call.input).toMatchObject({
      value: 490,
      month: "2026-12",
      installments: { total: 6, current: 3, amountMode: "perInstallment" },
    });
    expect(byName(actions, "Amazon").call.input).toMatchObject({
      value: 160.77,
      installments: { total: 4, current: 3, amountMode: "perInstallment" },
    });
  });

  it("GTA 6: total exato R$ 449,90 dividido com o resto na última parcela", () => {
    const gta = PARCELAMENTOS.find((p) => p.name === "GTA 6")!;
    const values = installmentValues(gta);
    expect(values).toEqual([11247, 11247, 11247, 11249]);
    expect(values.reduce((s, v) => s + v, 0)).toBe(44990);
    expect(byName(actions, "GTA 6").call.input).toMatchObject({
      value: 449.9,
      installments: { total: 4, current: 1, amountMode: "total" },
    });
    expect(avisos.some((a) => a.includes("1ª R$ 112,47") && a.includes("4ª R$ 112,49"))).toBe(true);
    expect(avisos.some((a) => a.includes("a parcela informada era R$ 112,48"))).toBe(true);
  });

  it("términos conferem em 2026-12 e numerações inferidas geram aviso", () => {
    for (const name of ["PS5", "GTA 6", "Guarda-roupa", "Empréstimo", "Faculdade parcelada", "Amazon"]) {
      expect(avisos.some((a) => a.startsWith(name) && a.includes("confere com o término informado"))).toBe(true);
    }
    expect(avisos.filter((a) => a.includes("INFERIDA")).map((a) => a.split(":")[0])).toEqual(["PS5", "Empréstimo"]);
  });

  it("outro mês inicial: aponta término divergente", () => {
    const plan = buildSeedPlan({ mesInicial: "2027-01", cartaoBB: false }, null);
    expect(plan.avisos.some((a) => a.startsWith("PS5 3/6") && a.includes("termina em 2027-04"))).toBe(true);
    expect(plan.avisos[0]).toContain("duplicados não foram verificados");
  });

  it("--cartao-bb lança os parcelamentos no crédito do Cartão BB", () => {
    const plan = buildSeedPlan({ mesInicial: "2026-12", cartaoBB: true }, empty);
    for (const a of plan.actions.filter((x) => x.tipo === "Parcelado")) {
      expect(a.call.input).toMatchObject({ bank: CARTAO_BB, paymentType: "credit" });
    }
  });

  it("pula o que já existe (mesmo nome, competência e parcela)", () => {
    const existing: ExistingData = {
      income: { salaryCents: 269573, valeCents: 0, salaryMode: "net" },
      revenues: [{ description: "VALE", kind: "recurring", startMonth: "2026-11", endMonth: null }],
      variableBudgetCents: 60000,
      banks: [{ id: 1, name: "cartao bb", isCredit: true, creditLimitCents: 277600 }],
      recurrences: [
        { name: "Faculdade", startMonth: "2026-10", endMonth: null, active: true },
        { name: "Luz", startMonth: "2026-01", endMonth: "2026-11", active: true },
      ],
      expenses: [
        { name: "ps5", month: "2026-12", clientId: null, quantity: null, installmentNumber: 3, installmentTotal: 6 },
        { name: "Amazon", month: "2026-12", clientId: null, quantity: "3 / 4", installmentNumber: null, installmentTotal: null },
        {
          name: "Outro nome",
          month: "2026-12",
          clientId: seedClientId("GTA 6", "2026-12", 1, 4),
          quantity: null,
          installmentNumber: null,
          installmentTotal: null,
        },
        { name: "Guarda-roupa", month: "2026-11", clientId: null, quantity: "3/6", installmentNumber: 3, installmentTotal: 6 },
      ],
    };
    const plan = buildSeedPlan({ mesInicial: "2026-12", cartaoBB: false }, existing);
    const skipped = plan.actions.filter((a) => a.pular).map((a) => a.descricao);
    expect(skipped).toEqual([
      "Salário líquido",
      "Vale (benefício)",
      "Orçamento de gastos variáveis",
      CARTAO_BB,
      "Faculdade",
      "PS5",
      "GTA 6",
      "Amazon",
    ]);
  });

  it("não troca renda em modo bruto e avisa sobre vale duplicado no perfil", () => {
    const plan = buildSeedPlan(
      { mesInicial: "2026-12", cartaoBB: false },
      { ...empty, income: { salaryCents: 100000, valeCents: 50000, salaryMode: "gross" } },
    );
    expect(byName(plan.actions, "Salário líquido").pular).toContain("modo bruto");
    expect(plan.avisos.some((a) => a.includes("contaria duas vezes"))).toBe(true);
  });
});

describe("seed de dados pessoais: argumentos", () => {
  it("padrões vêm do ambiente e o mês inicial é 2026-12", () => {
    expect(parseSeedArgs([], { EXPO_PUBLIC_API_BASE_URL: "https://api.exemplo/", ORGENYX_TOKEN: "t" })).toEqual({
      api: "https://api.exemplo",
      token: "t",
      mesInicial: "2026-12",
      execute: false,
      cartaoBB: false,
    });
  });

  it("aceita opções com espaço ou =", () => {
    const args = parseSeedArgs(
      ["--api=http://localhost:3000", "--token", "abc", "--mes-inicial", "2027-01", "--execute", "--cartao-bb"],
      {},
    );
    expect(args).toEqual({ api: "http://localhost:3000", token: "abc", mesInicial: "2027-01", execute: true, cartaoBB: true });
  });

  it("recusa mês inválido e opção desconhecida", () => {
    expect(() => parseSeedArgs(["--mes-inicial", "2026-13"], {})).toThrow("inválido");
    expect(() => parseSeedArgs(["--forcar"], {})).toThrow("desconhecida");
    expect(() => parseSeedArgs(["--token"], {})).toThrow("Informe um valor");
  });

  it("normaliza nomes para comparar duplicados", () => {
    expect(normalizeName("  Empréstimo   Pessoal ")).toBe("emprestimo pessoal");
  });
});
