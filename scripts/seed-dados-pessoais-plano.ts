/**
 * Plano do seed de dados pessoais (funções puras, sem rede nem banco).
 *
 * `buildSeedPlan` recebe o que já existe na conta (lido pela API) e devolve a
 * lista de operações tRPC, cada uma marcada como CRIAR, ATUALIZAR, PRESERVAR
 * (já existe) ou PENDENTE (precisa de decisão). O script
 * `scripts/seed-dados-pessoais.ts` faz as leituras, imprime a prévia e só
 * grava com --execute. Valores sempre em centavos inteiros.
 */
import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter } from "../server/routers";
import { addMonths, COMPETENCE_RE, type Competence } from "../shared/competence";
import { formatBRL, fromCents, parseBRLCents } from "../shared/money";

type Inputs = inferRouterInputs<AppRouter>;

function brl(text: string): number {
  const cents = parseBRLCents(text);
  if (cents == null) throw new Error(`Valor inválido no seed: ${text}`);
  return cents;
}
export const fmt = (cents: number) => formatBRL(fromCents(cents));

// ─── Dados informados ───────────────────────────────────────────────────────

export const MES_INICIAL: Competence = "2026-12";
/** Dia usado nas despesas sem vencimento conhecido (ajustável no app). */
export const DIA_PADRAO = 10;

export const SALARIO_BRUTO_CENTS = brl("4.205,76");
export const SALARIO_LIQUIDO_ESPERADO_CENTS = brl("2.695,73");

export type DescontoSeed = { description: string; nature: "inss" | "consignado" | "plano" | "outro"; amountCents: number };
export const DESCONTOS: DescontoSeed[] = [
  { description: "INSS", nature: "inss", amountCents: brl("393,29") },
  { description: "Consignado 1", nature: "consignado", amountCents: brl("670,72") },
  { description: "Consignado 2", nature: "consignado", amountCents: brl("395,57") },
  { description: "E-Vida", nature: "plano", amountCents: brl("31,31") },
  { description: "Seguro de vida", nature: "outro", amountCents: brl("5,23") },
  { description: "Desconto alimentação", nature: "outro", amountCents: brl("13,91") },
];

export const VALE_ALIMENTACAO_CENTS = brl("1.391,00");
export const ALIMENTACAO_CASA_CENTS = brl("400,00");
/** Saldo do benefício após a alimentação da casa: entra como receita restrita estimada. */
export const VALE_SALDO_CENTS = VALE_ALIMENTACAO_CENTS - ALIMENTACAO_CASA_CENTS;
export const VALE_DESCRICAO = "Vale-alimentação (saldo após alimentação da casa)";

export const DOCE_PRECO = { description: "Doce Preço (estimado)", amountCents: brl("400,00"), startMonth: "2027-01" as Competence };
export const DECIMO_TERCEIRO = {
  description: "13º salário 2027 (para a meta do carro)",
  amountCents: brl("3.000,00"),
  competence: "2027-12" as Competence,
};

export const CARTAO = {
  nomePadrao: "Cartão BB",
  limiteCents: brl("2.776,00"),
  fechamento: 22,
  vencimento: 5,
  faturaDezembroCents: brl("1.983,99"),
  faturaJaneiroEstimadaCents: brl("1.640,81"),
  comprasNovasCents: brl("404,00"),
};

/** Categorias personalizadas necessárias (criadas se não existirem). */
export const CATEGORIAS_NOVAS = [
  { name: "telefonia", label: "Telefonia", color: "#0EA5E9", icon: "phone" },
  { name: "assinaturas", label: "Assinaturas digitais", color: "#A855F7", icon: "subscriptions" },
  { name: "pessoal", label: "Beleza, lazer e compras", color: "#F43F5E", icon: "shopping-bag" },
];

export type FixaSeed = { name: string; aliases: string[]; category: string; amountCents: number; noCartao: boolean };
export const DESPESAS_FIXAS: FixaSeed[] = [
  { name: "Faculdade", aliases: ["faculdade", "facul", "mensalidade faculdade"], category: "educacao", amountCents: brl("417,30"), noCartao: true },
  { name: "Academia", aliases: ["academia"], category: "saude", amountCents: brl("125,00"), noCartao: true },
  { name: "Plano Vivo", aliases: ["plano vivo", "vivo", "celular vivo", "internet vivo"], category: "telefonia", amountCents: brl("70,00"), noCartao: false },
  { name: "Energia elétrica", aliases: ["energia eletrica", "energia", "luz", "conta de luz"], category: "moradia", amountCents: brl("200,00"), noCartao: false },
  { name: "Outra despesa (a identificar)", aliases: ["outra despesa (a identificar)", "outra despesa", "outra", "pos", "pos-graduacao", "pos graduacao", "pos-graduação"], category: "outro", amountCents: brl("183,00"), noCartao: false },
];

export type ParcelamentoSeed = {
  name: string;
  aliases: string[];
  category: string;
  /** Parcela de dezembro/2026 */
  current: number;
  total: number;
  /** Valor de cada parcela (a última pode ser ajustada por `lastCents`) */
  installmentCents: number;
  /** Última parcela diferente (fecha o total exato) */
  lastCents?: number;
  declaredEnd: Competence;
  noCartao: boolean;
  inferred?: boolean;
};

export const PARCELAMENTOS: ParcelamentoSeed[] = [
  { name: "PS5", aliases: ["ps5", "playstation", "playstation 5"], category: "outro", current: 3, total: 6, installmentCents: brl("490,00"), declaredEnd: "2027-03", noCartao: false, inferred: true },
  { name: "Empréstimo adicional", aliases: ["emprestimo adicional", "emprestimo"], category: "outro", current: 1, total: 2, installmentCents: brl("550,00"), declaredEnd: "2027-01", noCartao: false, inferred: true },
  { name: "Guarda-roupa", aliases: ["guarda-roupa", "guarda roupa", "guardaroupa"], category: "moradia", current: 4, total: 6, installmentCents: brl("200,66"), declaredEnd: "2027-02", noCartao: true },
  { name: "Faculdade parcelada", aliases: ["faculdade parcelada", "faculdade (parcelada)"], category: "educacao", current: 1, total: 2, installmentCents: brl("220,60"), declaredEnd: "2027-01", noCartao: true },
  { name: "Amazon", aliases: ["amazon"], category: "outro", current: 3, total: 4, installmentCents: brl("160,77"), declaredEnd: "2027-01", noCartao: true },
  // 449,90 em 4x: 112,48 + 112,48 + 112,48 + 112,46 (bate com a fatura de jan estimada em R$ 1.640,81)
  { name: "GTA 6", aliases: ["gta 6", "gta6", "gta vi", "gta"], category: "outro", current: 1, total: 4, installmentCents: brl("112,48"), lastCents: brl("112,46"), declaredEnd: "2027-03", noCartao: true },
];

export const ORCAMENTO_VARIAVEL_CENTS = brl("600,00");
export const ORCAMENTO_CATEGORIAS = [
  { category: "alimentacao", label: "Alimentação e delivery", amountCents: brl("150,00") },
  { category: "transporte", label: "Uber e transporte", amountCents: brl("250,00") },
  { category: "assinaturas", label: "Assinaturas digitais", amountCents: brl("100,00") },
  { category: "pessoal", label: "Beleza, lazer e compras pessoais", amountCents: brl("100,00") },
];

export type MetaSeed = {
  name: string;
  kind: "car" | "emergency";
  targetCents: number;
  targetMonth: Competence | null;
  plannedMonthlyCents: number | null;
  monthlyTargets: { competence: Competence; amountCents: number }[];
};

function range(from: Competence, to: Competence, amountCents: number) {
  const out: { competence: Competence; amountCents: number }[] = [];
  for (let m = from; m <= to; m = addMonths(m, 1)) out.push({ competence: m, amountCents });
  return out;
}

export const METAS: MetaSeed[] = [
  {
    name: "Meu carro 2027",
    kind: "car",
    targetCents: brl("20.000,00"),
    targetMonth: "2027-12",
    plannedMonthlyCents: null,
    monthlyTargets: [
      { competence: "2027-01", amountCents: brl("100,00") },
      { competence: "2027-02", amountCents: brl("600,00") },
      { competence: "2027-03", amountCents: brl("900,00") },
      ...range("2027-04", "2027-12", brl("1.500,00")),
    ],
  },
  {
    name: "Reserva de emergência",
    kind: "emergency",
    targetCents: brl("10.000,00"),
    targetMonth: null,
    plannedMonthlyCents: brl("400,00"),
    // Antes de abril/2027 não há aporte planejado
    monthlyTargets: range(MES_INICIAL, "2027-03", 0),
  },
];

// ─── O que já existe na conta ───────────────────────────────────────────────

export type ExistingExpense = {
  id: number;
  name: string;
  month: string;
  valueCents: number;
  date: string;
  clientId: string | null;
  quantity: string | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  bank: string | null;
  bankId: number | null;
  paymentType: string | null;
  paid: boolean;
  invoiceMonth: string | null;
};

export type ExistingData = {
  user: { id: number; email: string | null };
  income: {
    salaryMode: string;
    salaryCents: number;
    grossCents: number | null;
    valeCents: number;
    otherCents: number;
  } | null;
  deductions: { id: number; description: string; amountCents: number; status: string }[];
  revenues: { description: string; kind: string; amountCents: number; startMonth: string | null; endMonth: string | null; competence: string | null }[];
  budget: { variableBudgetCents: number | null; categories: { category: string; amountCents: number }[] };
  categories: { name: string; label: string }[];
  banks: { id: number; name: string; isCredit: boolean; creditLimitCents: number | null; closingDay: number | null; dueDay: number | null }[];
  recurrences: { id: number; name: string; startMonth: string; endMonth: string | null; active: boolean; amountCents: number }[];
  /** Despesas de dez/2026 em diante */
  expenses: ExistingExpense[];
  goals: { id: number; name: string; status: string }[];
};

// ─── Operações ──────────────────────────────────────────────────────────────

export type Op =
  | { op: "category.create"; input: Inputs["category"]["create"] }
  | { op: "bank.create"; input: Inputs["bank"]["create"] }
  | { op: "bank.updateLimits"; input: Inputs["bank"]["updateLimits"] }
  | { op: "income.updateProfile"; input: Inputs["income"]["updateProfile"] }
  | { op: "income.upsertDeduction"; input: Inputs["income"]["upsertDeduction"] }
  | { op: "income.upsertRevenue"; input: Inputs["income"]["upsertRevenue"] }
  | { op: "budget.updateDefaults"; input: Inputs["budget"]["updateDefaults"] }
  /** onCard: bankId e paymentType 'credit' do cartão resolvidos na execução */
  | { op: "recurrence.create"; input: Inputs["recurrence"]["create"]; onCard: boolean }
  | { op: "expense.create"; input: Inputs["expense"]["create"]; adjustLast?: { month: Competence; n: number; valueCents: number } }
  | { op: "expense.generateInstallments"; id: number }
  | { op: "goal.create"; input: Inputs["goal"]["upsert"]; monthlyTargets: { competence: Competence; amountCents: number }[] }
  | { op: "none" };

export type Acao = "CRIAR" | "ATUALIZAR" | "PRESERVAR" | "PENDENTE";

export type SeedAction = {
  tabela: string;
  descricao: string;
  valor: string;
  acao: Acao;
  detalhe: string;
  op: Op;
};

export type Validacao = { item: string; esperadoCents: number; calculadoCents: number; ok: boolean; nota?: string };

export type SeedPlan = {
  actions: SeedAction[];
  avisos: string[];
  validacoes: Validacao[];
  /** Despesas de dez/2026 a mar/2027 que não correspondem a nenhum item do seed (ficam como estão). */
  naoReconhecidas: ExistingExpense[];
  cartao: { nome: string; id: number | null };
};

// ─── Utilidades ─────────────────────────────────────────────────────────────

/** Nome normalizado (sem acento, caixa e espaços extras). */
export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

export function seedClientId(name: string, month: Competence, current: number, total: number): string {
  const slug = normalizeName(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `seed-pessoal:${slug}:${month}:${current}/${total}`;
}

/** Data ISO (12:00 em Brasília) do dia `day` da competência. */
export function seedDate(month: Competence, day: number = DIA_PADRAO): string {
  return `${month}-${String(day).padStart(2, "0")}T15:00:00.000Z`;
}

/** Valor da parcela n (1..total). */
export function parcelaCents(p: ParcelamentoSeed, n: number): number {
  return n === p.total && p.lastCents != null ? p.lastCents : p.installmentCents;
}

/** Competência da parcela n, sabendo que a parcela `current` cai no mês inicial. */
export function mesDaParcela(p: ParcelamentoSeed, n: number, mesInicial: Competence = MES_INICIAL): Competence {
  return addMonths(mesInicial, n - p.current);
}

function isActiveIn(r: { startMonth: string | null; endMonth: string | null }, m: Competence): boolean {
  return r.startMonth != null && r.startMonth <= m && (r.endMonth == null || m <= r.endMonth);
}

const BB_NAMES = ["cartao bb", "bb", "banco do brasil", "cartao banco do brasil", "ourocard", "cartao do bb", "credito bb", "bb credito"];

/** Cartão BB já cadastrado (crédito), por nome. */
export function findCartao(banks: ExistingData["banks"]) {
  const isBB = (n: string) => {
    const k = normalizeName(n);
    return BB_NAMES.includes(k) || k.includes("banco do brasil") || /\bbb\b/.test(k);
  };
  return banks.find((b) => b.isCredit && isBB(b.name)) ?? null;
}

// ─── Plano ──────────────────────────────────────────────────────────────────

export function buildSeedPlan(existing: ExistingData): SeedPlan {
  const mes = MES_INICIAL;
  const actions: SeedAction[] = [];
  const avisos: string[] = [];
  const matchedExpenseIds = new Set<number>();
  /** Itens informados como do cartão BB que já existem em outra conta */
  const foraDoBB: string[] = [];
  const push = (a: SeedAction) => actions.push(a);
  const none: Op = { op: "none" };

  // ── Categorias personalizadas ──
  const catNames = new Set(existing.categories.map((c) => normalizeName(c.name)));
  const catLabels = new Map(existing.categories.map((c) => [normalizeName(c.label), c.name]));
  /** Chave final de cada categoria nova (usa a existente se o rótulo já existir). */
  const catKey = new Map<string, string>();
  for (const c of CATEGORIAS_NOVAS) {
    const byLabel = catLabels.get(normalizeName(c.label));
    if (catNames.has(c.name)) {
      catKey.set(c.name, c.name);
      push({ tabela: "user_categories", descricao: c.label, valor: "—", acao: "PRESERVAR", detalhe: `Categoria "${c.name}" já existe`, op: none });
    } else if (byLabel) {
      catKey.set(c.name, byLabel);
      push({ tabela: "user_categories", descricao: c.label, valor: "—", acao: "PRESERVAR", detalhe: `Já existe com a chave "${byLabel}"`, op: none });
    } else {
      catKey.set(c.name, c.name);
      push({ tabela: "user_categories", descricao: c.label, valor: "—", acao: "CRIAR", detalhe: `Categoria personalizada "${c.name}"`, op: { op: "category.create", input: c } });
    }
  }
  const cat = (k: string) => catKey.get(k) ?? k;

  // ── Cartão BB ──
  const cartaoExistente = findCartao(existing.banks);
  const cartaoNome = cartaoExistente?.name ?? CARTAO.nomePadrao;
  if (!cartaoExistente) {
    const homonimo = existing.banks.find((b) => normalizeName(b.name) === normalizeName(CARTAO.nomePadrao));
    if (homonimo) {
      push({
        tabela: "banks",
        descricao: CARTAO.nomePadrao,
        valor: fmt(CARTAO.limiteCents),
        acao: "PENDENTE",
        detalhe: `Já existe a conta "${homonimo.name}" como débito; não foi transformada em cartão`,
        op: none,
      });
    } else {
      push({
        tabela: "banks",
        descricao: CARTAO.nomePadrao,
        valor: fmt(CARTAO.limiteCents),
        acao: "CRIAR",
        detalhe: `Cartão de crédito, fecha dia ${CARTAO.fechamento}, vence dia ${CARTAO.vencimento}; sem saldo`,
        op: {
          op: "bank.create",
          input: {
            name: CARTAO.nomePadrao,
            isCredit: true,
            creditLimit: fromCents(CARTAO.limiteCents),
            closingDay: CARTAO.fechamento,
            dueDay: CARTAO.vencimento,
          },
        },
      });
    }
  } else {
    const igual =
      cartaoExistente.creditLimitCents === CARTAO.limiteCents &&
      cartaoExistente.closingDay === CARTAO.fechamento &&
      cartaoExistente.dueDay === CARTAO.vencimento;
    const antes = `limite ${cartaoExistente.creditLimitCents == null ? "vazio" : fmt(cartaoExistente.creditLimitCents)}, fecha ${cartaoExistente.closingDay ?? "—"}, vence ${cartaoExistente.dueDay ?? "—"}`;
    push({
      tabela: "banks",
      descricao: cartaoExistente.name,
      valor: fmt(CARTAO.limiteCents),
      acao: igual ? "PRESERVAR" : "ATUALIZAR",
      detalhe: igual ? "Já configurado" : `Antes: ${antes} → limite ${fmt(CARTAO.limiteCents)}, fecha ${CARTAO.fechamento}, vence ${CARTAO.vencimento}`,
      op: igual
        ? none
        : {
            op: "bank.updateLimits",
            input: {
              id: cartaoExistente.id,
              creditLimit: fromCents(CARTAO.limiteCents),
              closingDay: CARTAO.fechamento,
              dueDay: CARTAO.vencimento,
            },
          },
    });
  }
  const cartaoPendente = !cartaoExistente && existing.banks.some((b) => normalizeName(b.name) === normalizeName(CARTAO.nomePadrao));

  // ── Renda ──
  const inc = existing.income;
  const rendaIgual = inc?.salaryMode === "gross" && inc.grossCents === SALARIO_BRUTO_CENTS && inc.valeCents === 0;
  const antesRenda = inc
    ? `antes: modo ${inc.salaryMode === "gross" ? "bruto" : "líquido"}, salário ${fmt(inc.salaryCents)}${inc.grossCents != null ? `, bruto ${fmt(inc.grossCents)}` : ""}, vale ${fmt(inc.valeCents)}`
    : "sem renda cadastrada";
  push({
    tabela: "incomes",
    descricao: "Salário bruto (modo bruto)",
    valor: fmt(SALARIO_BRUTO_CENTS),
    acao: rendaIgual ? "PRESERVAR" : inc ? "ATUALIZAR" : "CRIAR",
    detalhe: rendaIgual
      ? "Já cadastrado"
      : `${antesRenda}. Vale do perfil vai a R$ 0,00: o benefício passa a ser a receita restrita abaixo (não soma duas vezes)`,
    op: rendaIgual ? none : { op: "income.updateProfile", input: { salaryMode: "gross", grossSalaryCents: SALARIO_BRUTO_CENTS, valeCents: 0 } },
  });
  if (inc && inc.otherCents > 0) {
    avisos.push(`O perfil de renda tem "outras rendas" de ${fmt(inc.otherCents)} por mês; foram preservadas e somam ao líquido. Zere na tela de renda se não existirem mais.`);
  }

  for (const d of DESCONTOS) {
    const ex = existing.deductions.find((x) => normalizeName(x.description) === normalizeName(d.description));
    const input: Inputs["income"]["upsertDeduction"] = {
      description: d.description,
      nature: d.nature,
      amountCents: d.amountCents,
      startMonth: mes,
      endMonth: null,
      status: "active",
    };
    if (!ex) {
      push({ tabela: "payroll_deductions", descricao: d.description, valor: fmt(d.amountCents), acao: "CRIAR", detalhe: `Desconto em folha (${d.nature}) a partir de ${mes}, sem término`, op: { op: "income.upsertDeduction", input } });
    } else if (ex.amountCents === d.amountCents && ex.status === "active") {
      push({ tabela: "payroll_deductions", descricao: d.description, valor: fmt(d.amountCents), acao: "PRESERVAR", detalhe: "Já cadastrado", op: none });
    } else {
      push({
        tabela: "payroll_deductions",
        descricao: d.description,
        valor: fmt(d.amountCents),
        acao: "ATUALIZAR",
        detalhe: `Antes: ${fmt(ex.amountCents)} (${ex.status})`,
        op: { op: "income.upsertDeduction", input: { ...input, id: ex.id } },
      });
    }
  }
  const outrosDescontos = existing.deductions.filter(
    (x) => x.status !== "ended" && !DESCONTOS.some((d) => normalizeName(d.description) === normalizeName(x.description)),
  );
  for (const x of outrosDescontos) {
    avisos.push(`Desconto em folha "${x.description}" (${fmt(x.amountCents)}) já existia e foi preservado: ele reduz o líquido abaixo de R$ 2.695,73. Encerre-o na tela de renda se não vale mais.`);
  }

  // ── Receitas ──
  const revVale = existing.revenues.find((r) => r.kind === "recurring" && normalizeName(r.description).includes("vale") && isActiveIn(r, mes));
  push({
    tabela: "revenues",
    descricao: VALE_DESCRICAO,
    valor: fmt(VALE_SALDO_CENTS),
    acao: revVale ? "PRESERVAR" : "CRIAR",
    detalhe: revVale
      ? `Já existe "${revVale.description}" (${fmt(revVale.amountCents)})${revVale.amountCents !== VALE_SALDO_CENTS ? ": valor diferente, ajuste no app" : ""}`
      : `${fmt(VALE_ALIMENTACAO_CENTS)} − ${fmt(ALIMENTACAO_CASA_CENTS)} da casa; recorrente desde ${mes}, ESTIMADA e RESTRITA (fora do saldo)`,
    op: revVale
      ? none
      : {
          op: "income.upsertRevenue",
          input: { description: VALE_DESCRICAO, kind: "recurring", amountCents: VALE_SALDO_CENTS, isEstimate: true, isRestricted: true, bankId: null, startMonth: mes, endMonth: null },
        },
  });
  const revDoce = existing.revenues.find((r) => normalizeName(r.description).includes("doce preco"));
  push({
    tabela: "revenues",
    descricao: DOCE_PRECO.description,
    valor: fmt(DOCE_PRECO.amountCents),
    acao: revDoce ? "PRESERVAR" : "CRIAR",
    detalhe: revDoce ? `Já existe "${revDoce.description}"` : `Recorrente ESTIMADA desde ${DOCE_PRECO.startMonth}; não marcada como recebida`,
    op: revDoce
      ? none
      : {
          op: "income.upsertRevenue",
          input: { description: DOCE_PRECO.description, kind: "recurring", amountCents: DOCE_PRECO.amountCents, isEstimate: true, isRestricted: false, bankId: null, startMonth: DOCE_PRECO.startMonth, endMonth: null },
        },
  });
  const rev13 = existing.revenues.find((r) => {
    const k = normalizeName(r.description);
    return (k.includes("13") || k.includes("decimo")) && (r.competence ?? r.startMonth ?? "").startsWith("2027");
  });
  push({
    tabela: "revenues",
    descricao: DECIMO_TERCEIRO.description,
    valor: fmt(DECIMO_TERCEIRO.amountCents),
    acao: rev13 ? "PRESERVAR" : "CRIAR",
    detalhe: rev13 ? `Já existe "${rev13.description}"` : `Extraordinária ESTIMADA em ${DECIMO_TERCEIRO.competence}; não recebida`,
    op: rev13
      ? none
      : {
          op: "income.upsertRevenue",
          input: { description: DECIMO_TERCEIRO.description, kind: "extraordinary", amountCents: DECIMO_TERCEIRO.amountCents, isEstimate: true, isRestricted: false, bankId: null, competence: DECIMO_TERCEIRO.competence },
        },
  });

  // ── Orçamento variável ──
  const b = existing.budget;
  const catsBudget = ORCAMENTO_CATEGORIAS.map((c) => ({ category: cat(c.category), amountCents: c.amountCents, label: c.label }));
  const budgetIgual =
    b.variableBudgetCents === ORCAMENTO_VARIAVEL_CENTS &&
    catsBudget.every((c) => b.categories.find((x) => x.category === c.category)?.amountCents === c.amountCents);
  const antesBudget = `antes: variável ${b.variableBudgetCents == null ? "vazio" : fmt(b.variableBudgetCents)}${b.categories.length ? `; categorias ${b.categories.map((c) => `${c.category} ${fmt(c.amountCents)}`).join(", ")}` : ""}`;
  push({
    tabela: "budget_defaults",
    descricao: "Orçamento variável padrão",
    valor: fmt(ORCAMENTO_VARIAVEL_CENTS),
    acao: budgetIgual ? "PRESERVAR" : "ATUALIZAR",
    detalhe: budgetIgual
      ? "Já cadastrado"
      : `${antesBudget}. Só gastos variáveis; limite total NÃO muda. Categorias: ${catsBudget.map((c) => `${c.label} ${fmt(c.amountCents)}`).join(", ")}`,
    op: budgetIgual
      ? none
      : {
          op: "budget.updateDefaults",
          input: { variableBudgetCents: ORCAMENTO_VARIAVEL_CENTS, categories: catsBudget.map((c) => ({ category: c.category, amountCents: c.amountCents })) },
        },
  });
  const somaCats = ORCAMENTO_CATEGORIAS.reduce((s, c) => s + c.amountCents, 0);
  if (somaCats !== ORCAMENTO_VARIAVEL_CENTS) avisos.push(`Soma das categorias (${fmt(somaCats)}) difere do variável (${fmt(ORCAMENTO_VARIAVEL_CENTS)}).`);

  // ── Despesas fixas recorrentes ──
  const expensesNoMes = (m: string) => existing.expenses.filter((e) => e.month === m);
  for (const f of DESPESAS_FIXAS) {
    const aliases = f.aliases.map(normalizeName);
    const rec = existing.recurrences.find((r) => r.active && aliases.includes(normalizeName(r.name)) && isActiveIn(r, mes));
    // Lançamento com o mesmo nome em dezembro (avulso ou parcelado) e a sequência dele nos meses seguintes
    const manual = expensesNoMes(mes).find((e) => aliases.includes(normalizeName(e.name)));
    const serie = manual
      ? existing.expenses.filter((e) => e.month > mes && normalizeName(e.name) === normalizeName(manual.name))
      : [];
    if (manual) matchedExpenseIds.add(manual.id);
    serie.forEach((e) => matchedExpenseIds.add(e.id));
    const inicio = manual ? addMonths(mes, 1) : mes;
    const destino = f.noCartao ? `no crédito do ${cartaoNome}` : "sem conta";
    if (rec) {
      push({ tabela: "expense_recurrences", descricao: f.name, valor: fmt(f.amountCents), acao: "PRESERVAR", detalhe: `Já existe a recorrência "${rec.name}" (${fmt(rec.amountCents)}) desde ${rec.startMonth}`, op: none });
      continue;
    }
    if (manual && serie.length > 0) {
      const ultimo = serie.reduce((m, e) => (e.month > m ? e.month : m), manual.month);
      const parc = manual.installmentNumber != null ? `${manual.installmentNumber}/${manual.installmentTotal}` : (manual.quantity ?? "");
      const notas = [`Já lançada como "${manual.name}"${parc ? ` ${parc}` : ""}, ${fmt(manual.valueCents)}, ${manual.bank ?? "sem conta"}, até ${ultimo}`];
      if (manual.valueCents !== f.amountCents) notas.push(`valor informado ${fmt(f.amountCents)}`);
      const valores = [...new Set(serie.map((e) => e.valueCents))].filter((v) => v !== manual.valueCents);
      if (valores.length) notas.push(`muda para ${valores.map(fmt).join(", ")} nos próximos meses`);
      if (f.noCartao && manual.bank !== cartaoNome) foraDoBB.push(`${f.name} (${manual.bank ?? "sem conta"})`);
      if (f.noCartao && manual.bank !== cartaoNome) notas.push(`informado como ${cartaoNome}, mas está em ${manual.bank ?? "sem conta"}: mova no app se quiser ("Esta e as próximas")`);
      notas.push("recorrência NÃO criada para não duplicar");
      push({ tabela: "expense_recurrences", descricao: f.name, valor: fmt(f.amountCents), acao: "PRESERVAR", detalhe: notas.join("; "), op: none });
      if (ultimo < "2027-12") avisos.push(`${f.name}: o lançamento existente "${manual.name}" termina em ${ultimo}; depois disso não há cobrança prevista.`);
      continue;
    }
    if (f.noCartao && cartaoPendente) {
      push({ tabela: "expense_recurrences", descricao: f.name, valor: fmt(f.amountCents), acao: "PENDENTE", detalhe: "Depende do cartão BB (conta homônima de débito)", op: none });
      continue;
    }
    push({
      tabela: "expense_recurrences",
      descricao: f.name,
      valor: fmt(f.amountCents),
      acao: "CRIAR",
      detalhe: `Fixa mensal desde ${inicio}, sem término, dia ${DIA_PADRAO}, ${destino}${manual ? `; dezembro já lançado à mão ("${manual.name}" ${fmt(manual.valueCents)}), preservado` : ""}`,
      op: {
        op: "recurrence.create",
        input: {
          name: f.name,
          category: cat(f.category),
          amountCents: f.amountCents,
          dayOfMonth: DIA_PADRAO,
          startMonth: inicio,
          endMonth: null,
          expenseType: "fixed",
          paymentType: f.noCartao ? "credit" : null,
          bankId: null,
        },
        onCard: f.noCartao,
      },
    });
  }

  // ── Parcelamentos ──
  for (const p of PARCELAMENTOS) {
    const aliases = p.aliases.map(normalizeName);
    const end = mesDaParcela(p, p.total);
    if (end !== p.declaredEnd) avisos.push(`${p.name}: a parcela ${p.current}/${p.total} em ${mes} termina em ${end}, mas o informado foi ${p.declaredEnd}.`);
    const sameName = (e: ExistingExpense) => aliases.includes(normalizeName(e.name)) || e.clientId?.startsWith(`seed-pessoal:${normalizeName(p.name).replace(/[^a-z0-9]+/g, "-")}`);
    const dez = expensesNoMes(mes).find(sameName);
    const totalCents = Array.from({ length: p.total }, (_, i) => parcelaCents(p, i + 1)).reduce((s, v) => s + v, 0);
    const restantes = Array.from({ length: p.total - p.current + 1 }, (_, i) => parcelaCents(p, p.current + i));
    const destino = p.noCartao ? `no crédito do ${cartaoNome}` : "sem conta";

    if (dez) {
      matchedExpenseIds.add(dez.id);
      // Todas as parcelas futuras já existentes com o mesmo nome
      const futuras = existing.expenses.filter((e) => e.month > mes && e.month <= end && sameName(e));
      futuras.forEach((e) => matchedExpenseIds.add(e.id));
      const n = dez.installmentNumber ?? (dez.quantity ? parseInt(dez.quantity.split("/")[0], 10) : null);
      const t = dez.installmentTotal ?? (dez.quantity?.includes("/") ? parseInt(dez.quantity.split("/")[1], 10) : null);
      const numeracao = n != null && t != null ? `${n}/${t}` : "sem numeração";
      const notas: string[] = [`dez/2026 já existe: "${dez.name}" ${numeracao}, ${fmt(dez.valueCents)}${dez.bank ? `, ${dez.bank}${dez.paymentType === "credit" ? " (crédito)" : ""}` : ", sem conta"}`];
      if (n != null && t != null && (n !== p.current || t !== p.total)) notas.push(`numeração informada ${p.current}/${p.total} DIFERENTE da cadastrada`);
      else if (n === p.current && t === p.total && p.inferred) notas.push(`confirma a numeração ${p.current}/${p.total}`);
      if (dez.valueCents !== p.installmentCents) notas.push(`valor informado ${fmt(p.installmentCents)} DIFERENTE`);
      if (p.noCartao && dez.bank !== cartaoNome) foraDoBB.push(`${p.name} (${dez.bank ?? "sem conta"})`);
      if (p.noCartao && dez.bank !== cartaoNome) notas.push(`informado como ${cartaoNome}, mas está em ${dez.bank ?? "sem conta"}: mova no app se quiser`);
      else if (p.noCartao && dez.paymentType !== "credit") notas.push(`informado como cartão BB, mas está ${dez.bank ? `em ${dez.bank}` : "sem conta"}: ajuste no app ("Esta e as próximas")`);
      const faltam = p.total - p.current - futuras.length;
      if (faltam > 0 && n != null && t != null) {
        push({
          tabela: "expenses",
          descricao: p.name,
          valor: fmt(p.installmentCents),
          acao: "CRIAR",
          detalhe: `${notas.join("; ")}. Gerar as ${faltam} parcela(s) futura(s) que faltam (até ${end})`,
          op: { op: "expense.generateInstallments", id: dez.id },
        });
      } else {
        push({
          tabela: "expenses",
          descricao: p.name,
          valor: fmt(p.installmentCents),
          acao: faltam > 0 ? "PENDENTE" : "PRESERVAR",
          detalhe: `${notas.join("; ")}${faltam > 0 ? `. Faltam ${faltam} parcela(s) futura(s), mas a despesa não tem numeração n/m: gere no app` : `; parcelas futuras já existem (${futuras.length})`}`,
          op: none,
        });
      }
      continue;
    }

    if (p.noCartao && cartaoPendente) {
      push({ tabela: "expenses", descricao: p.name, valor: fmt(p.installmentCents), acao: "PENDENTE", detalhe: "Depende do cartão BB", op: none });
      continue;
    }
    push({
      tabela: "expenses",
      descricao: p.name,
      valor: fmt(p.installmentCents),
      acao: "CRIAR",
      detalhe: `Parcela ${p.current}/${p.total} em ${mes}, última em ${end}; ${restantes.length} a lançar = ${fmt(restantes.reduce((s, v) => s + v, 0))} (total da compra ${fmt(totalCents)}), ${destino}${p.lastCents != null ? `; última parcela ${fmt(p.lastCents)}` : ""}`,
      op: {
        op: "expense.create",
        input: {
          name: p.name,
          category: cat(p.category),
          value: fromCents(p.installmentCents),
          date: seedDate(mes),
          month: mes,
          paid: false,
          clientId: seedClientId(p.name, mes, p.current, p.total),
          expenseType: "fixed",
          ...(p.noCartao ? { bank: cartaoNome, paymentType: "credit" as const } : {}),
          installments: { total: p.total, current: p.current, amountMode: "perInstallment" },
        },
        ...(p.lastCents != null ? { adjustLast: { month: end, n: p.total, valueCents: p.lastCents } } : {}),
      },
    });
    if (p.inferred) avisos.push(`${p.name}: a numeração ${p.current}/${p.total} foi INFERIDA e não havia registro para conferir.`);
  }

  // ── Cartão: compras novas (R$ 404) e fatura fechada de dezembro ──
  const naoReconhecidas = existing.expenses
    .filter((e) => !matchedExpenseIds.has(e.id) && e.month >= mes && e.month <= "2027-03")
    .sort((a, b2) => a.month.localeCompare(b2.month) || a.name.localeCompare(b2.name));
  const noCartaoBB = (e: ExistingExpense) =>
    e.paymentType === "credit" && (cartaoExistente ? e.bankId === cartaoExistente.id || e.bank === cartaoExistente.name : false);
  const faturaDe = (e: ExistingExpense) => e.invoiceMonth ?? e.month;

  const comprasJan = naoReconhecidas.filter((e) => noCartaoBB(e) && faturaDe(e) === "2027-01");
  const somaJan = comprasJan.reduce((s, e) => s + e.valueCents, 0);
  if (comprasJan.length === 0) {
    push({
      tabela: "expenses",
      descricao: `Compras novas no ${cartaoNome} (a detalhar)`,
      valor: fmt(CARTAO.comprasNovasCents),
      acao: cartaoPendente ? "PENDENTE" : "CRIAR",
      detalhe: "Uma despesa VARIÁVEL de jan/2027, comprada em 03/12 (cai na fatura de jan); não paga. Nenhuma compra individual encontrada no cartão",
      op: cartaoPendente
        ? none
        : {
            op: "expense.create",
            input: {
              name: `Compras novas no ${cartaoNome} (a detalhar)`,
              category: cat("pessoal"),
              value: fromCents(CARTAO.comprasNovasCents),
              date: "2026-12-03T15:00:00.000Z",
              month: "2027-01",
              paid: false,
              clientId: "seed-pessoal:compras-novas-bb:2027-01",
              expenseType: "variable",
              bank: cartaoNome,
              paymentType: "credit",
            },
          },
    });
  } else {
    push({
      tabela: "expenses",
      descricao: `Compras novas no ${cartaoNome}`,
      valor: fmt(CARTAO.comprasNovasCents),
      acao: Math.abs(somaJan - CARTAO.comprasNovasCents) <= 100 ? "PRESERVAR" : "PENDENTE",
      detalhe: `Já há ${comprasJan.length} compra(s) individuais na fatura de jan somando ${fmt(somaJan)}: ${comprasJan.map((e) => `${e.name} ${fmt(e.valueCents)}`).join(", ")}${Math.abs(somaJan - CARTAO.comprasNovasCents) <= 100 ? "" : ". Valor diferente de R$ 404,00: confira; nada foi criado"}`,
      op: none,
    });
  }

  const comprasDez = naoReconhecidas.filter((e) => noCartaoBB(e) && faturaDe(e) === "2026-12");
  const anterioresDez = cartaoExistente ? "verificar no app" : "nenhuma";
  if (comprasDez.length === 0) {
    push({
      tabela: "expenses",
      descricao: `Fatura ${cartaoNome} dez/2026 (fechada)`,
      valor: fmt(CARTAO.faturaDezembroCents),
      acao: cartaoPendente ? "PENDENTE" : "CRIAR",
      detalhe: `Valor da fatura fechada (vence 05/12) como uma compra de 21/11 no cartão, NÃO paga; compras individuais de nov: ${anterioresDez}. Marque como paga só quando pagar`,
      op: cartaoPendente
        ? none
        : {
            op: "expense.create",
            input: {
              name: `Fatura ${cartaoNome} dez/2026 (fechada)`,
              category: cat("outro"),
              value: fromCents(CARTAO.faturaDezembroCents),
              date: "2026-11-21T15:00:00.000Z",
              month: "2026-12",
              paid: false,
              clientId: "seed-pessoal:fatura-bb:2026-12",
              expenseType: "fixed",
              bank: cartaoNome,
              paymentType: "credit",
            },
          },
    });
  } else {
    push({
      tabela: "expenses",
      descricao: `Fatura ${cartaoNome} dez/2026 (fechada)`,
      valor: fmt(CARTAO.faturaDezembroCents),
      acao: "PRESERVAR",
      detalhe: `Já há ${comprasDez.length} compra(s) individuais nessa fatura (${fmt(comprasDez.reduce((s, e) => s + e.valueCents, 0))}); o valor da fatura não foi lançado para não duplicar`,
      op: none,
    });
  }

  // ── Metas ──
  for (const g of METAS) {
    const ex = existing.goals.find((x) => normalizeName(x.name) === normalizeName(g.name) && x.status !== "cancelled");
    const plano = g.monthlyTargets.filter((t) => t.amountCents > 0);
    const resumo = g.plannedMonthlyCents
      ? `${fmt(g.plannedMonthlyCents)}/mês a partir de abr/2027`
      : plano.map((t) => `${t.competence.slice(5)}/${t.competence.slice(2, 4)} ${fmt(t.amountCents)}`).join(", ");
    push({
      tabela: "financial_goals",
      descricao: g.name,
      valor: fmt(g.targetCents),
      acao: ex ? "PRESERVAR" : "CRIAR",
      detalhe: ex
        ? `Já existe a meta "${ex.name}"; aportes planejados não alterados`
        : `Saldo inicial R$ 0,00 (nada guardado de fato)${g.targetMonth ? `, prazo ${g.targetMonth}` : ""}; aportes planejados: ${resumo}`,
      op: ex
        ? none
        : {
            op: "goal.create",
            input: {
              name: g.name,
              kind: g.kind,
              targetAmountCents: g.targetCents,
              initialAmountCents: 0,
              plannedMonthlyCents: g.plannedMonthlyCents,
              targetMonth: g.targetMonth,
              bankId: null,
              priority: g.kind === "car" ? 1 : 0,
              status: "active",
            },
            monthlyTargets: g.monthlyTargets,
          },
    });
  }

  // ── Validações (pelos dados informados, em centavos) ──
  const v = (item: string, esperadoCents: number, calculadoCents: number, nota?: string): Validacao => ({
    item,
    esperadoCents,
    calculadoCents,
    ok: esperadoCents === calculadoCents,
    nota,
  });
  const totalDescontos = DESCONTOS.reduce((s, d) => s + d.amountCents, 0);
  const liquido = SALARIO_BRUTO_CENTS - totalDescontos;
  const fixas = DESPESAS_FIXAS.reduce((s, f) => s + f.amountCents, 0);
  const parcelasDoMes = (m: Competence) =>
    PARCELAMENTOS.reduce((s, p) => {
      const n = p.current + (Number(m.slice(0, 4)) * 12 + Number(m.slice(5)) - (Number(mes.slice(0, 4)) * 12 + Number(mes.slice(5))));
      return n >= 1 && n <= p.total ? s + parcelaCents(p, n) : s;
    }, 0);
  const parcelasJan = parcelasDoMes("2027-01");
  const faturaJan =
    DESPESAS_FIXAS.filter((f) => f.noCartao).reduce((s, f) => s + f.amountCents, 0) +
    PARCELAMENTOS.filter((p) => p.noCartao).reduce((s, p) => s + parcelaCents(p, p.current), 0) +
    CARTAO.comprasNovasCents;
  const carroPlanejado = METAS[0].monthlyTargets.reduce((s, t) => s + t.amountCents, 0) + DECIMO_TERCEIRO.amountCents;

  const validacoes: Validacao[] = [
    v("Total de descontos", brl("1.510,03"), totalDescontos),
    v("Salário líquido", SALARIO_LIQUIDO_ESPERADO_CENTS, liquido),
    v("Renda disponível estimada (líquido + saldo do vale)", brl("3.686,73"), liquido + VALE_SALDO_CENTS),
    v("Despesas fixas mensais", brl("995,30"), fixas),
    v("Despesas variáveis planejadas", brl("600,00"), ORCAMENTO_VARIAVEL_CENTS),
    v("Janeiro: fixas + parcelas + R$ 404 já gastos", brl("3.133,81"), fixas + parcelasJan + CARTAO.comprasNovasCents, `parcelas de jan = ${fmt(parcelasJan)}`),
    v("Janeiro: fixas + parcelas + orçamento variável cheio", brl("3.329,81"), fixas + parcelasJan + ORCAMENTO_VARIAVEL_CENTS),
    v("A partir de abril: fixas + variáveis", brl("1.595,30"), fixas + parcelasDoMes("2027-04") + ORCAMENTO_VARIAVEL_CENTS),
    v("Fatura BB de janeiro (compras de dezembro)", CARTAO.faturaJaneiroEstimadaCents, faturaJan, "Faculdade + Academia + Guarda-roupa + Faculdade parcelada + Amazon + GTA 6 + R$ 404"),
    v(
      "Meta do carro: aportes planejados + 13º até dez/2027",
      METAS[0].targetCents,
      carroPlanejado,
      `faltam ${fmt(METAS[0].targetCents - carroPlanejado)} para os R$ 20.000,00 no prazo`,
    ),
  ];

  if (foraDoBB.length) {
    avisos.push(`Já estão em outras contas, e não no ${cartaoNome}: ${foraDoBB.join(", ")}. Foram preservados; por isso a fatura de jan do ${cartaoNome} no app fica menor que R$ 1.640,81 (o total a pagar no mês é o mesmo, dividido entre os cartões).`);
  }
  avisos.push(`Os descontos em folha valem a partir de ${mes}. Meses anteriores no histórico podem aparecer pelo bruto se não tiverem renda ajustada.`);
  avisos.push(`Dia de vencimento das contas não informado: usado o dia ${DIA_PADRAO}. As do cartão caem na fatura de jan (fecha 22/12, vence 05/01).`);
  avisos.push(`Limite do ${cartaoNome}: ${fmt(CARTAO.limiteCents)}; com a fatura de dez (${fmt(CARTAO.faturaDezembroCents)}) em aberto e as parcelas futuras, o limite disponível no app pode ficar negativo até a fatura de dez ser marcada como paga.`);

  return {
    actions,
    avisos,
    validacoes,
    naoReconhecidas,
    cartao: { nome: cartaoNome, id: cartaoExistente?.id ?? null },
  };
}

// ─── Argumentos ─────────────────────────────────────────────────────────────

export type SeedArgs = { api: string | null; token: string | null; execute: boolean };

export function parseSeedArgs(argv: string[], env: Record<string, string | undefined>): SeedArgs {
  const args: SeedArgs = { api: env.EXPO_PUBLIC_API_BASE_URL || null, token: env.ORGENYX_TOKEN || null, execute: false };
  for (let i = 0; i < argv.length; i++) {
    const [flag, inline] = argv[i].split(/=(.*)/s, 2);
    const value = () => {
      const v = inline ?? argv[++i];
      if (v == null || v === "") throw new Error(`Informe um valor para ${flag}`);
      return v;
    };
    switch (flag) {
      case "--api":
        args.api = value();
        break;
      case "--token":
        args.token = value();
        break;
      case "--execute":
        args.execute = true;
        break;
      default:
        throw new Error(`Opção desconhecida: ${flag}`);
    }
  }
  if (args.api) args.api = args.api.replace(/\/+$/, "");
  if (!COMPETENCE_RE.test(MES_INICIAL)) throw new Error("MES_INICIAL inválido");
  return args;
}
