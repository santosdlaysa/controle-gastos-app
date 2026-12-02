/**
 * Plano do seed de dados pessoais (funções puras, sem rede nem banco).
 *
 * `buildSeedPlan` monta a lista de chamadas tRPC que cadastram os dados
 * financeiros do usuário e marca como "pular" o que já existe na conta.
 * O script `scripts/seed-dados-pessoais.ts` faz as leituras, imprime o plano
 * e, só com --execute, faz as chamadas de escrita.
 */
import type { inferRouterInputs } from "@trpc/server";
import type { AppRouter } from "../server/routers";
import { addMonths, COMPETENCE_RE, type Competence } from "../shared/competence";
import { formatBRL, fromCents, parseBRLCents, splitInstallments } from "../shared/money";

type Inputs = inferRouterInputs<AppRouter>;

/** Nome do cartão cadastrado (e usado nos parcelamentos com --cartao-bb). */
export const CARTAO_BB = "Cartão BB";
/** Dia de vencimento desconhecido: usado nas despesas e recorrências (ajustável no app). */
export const DIA_PADRAO = 10;

function brl(text: string): number {
  const cents = parseBRLCents(text);
  if (cents == null) throw new Error(`Valor inválido no seed: ${text}`);
  return cents;
}

// ─── Dados ──────────────────────────────────────────────────────────────────

export const SALARIO_LIQUIDO_CENTS = brl("2.695,73");
export const VALE_ESTIMADO_CENTS = brl("991,00");
export const ORCAMENTO_VARIAVEL_CENTS = brl("600,00");
export const LIMITE_CARTAO_BB_CENTS = brl("2.776,00");
export const VALE_DESCRICAO = "Vale (benefício)";

export type FixaSeed = { name: string; category: string; amountCents: number };

export const DESPESAS_FIXAS: FixaSeed[] = [
  { name: "Faculdade", category: "educacao", amountCents: brl("417,30") },
  { name: "Academia", category: "saude", amountCents: brl("125,00") },
  { name: "Vivo", category: "moradia", amountCents: brl("70,00") },
  { name: "Luz", category: "moradia", amountCents: brl("200,00") },
  { name: "Outra despesa", category: "outro", amountCents: brl("183,00") },
];

export type ParcelamentoSeed = {
  name: string;
  category: string;
  /** Parcela que cai no mês inicial */
  current: number;
  total: number;
  /** Valor da parcela informado */
  installmentCents: number;
  /** Total exato da compra (quando informado): divide pela regra do app */
  totalCents?: number;
  /** Término informado (competência da última parcela) */
  declaredEnd: Competence;
  /** Numeração da parcela deduzida, não informada pelo usuário */
  inferred?: boolean;
};

export const PARCELAMENTOS: ParcelamentoSeed[] = [
  { name: "PS5", category: "lazer", current: 3, total: 6, installmentCents: brl("490,00"), declaredEnd: "2027-03", inferred: true },
  {
    name: "GTA 6",
    category: "lazer",
    current: 1,
    total: 4,
    installmentCents: brl("112,48"),
    totalCents: brl("449,90"),
    declaredEnd: "2027-03",
  },
  { name: "Guarda-roupa", category: "moradia", current: 4, total: 6, installmentCents: brl("200,66"), declaredEnd: "2027-02" },
  { name: "Empréstimo", category: "outro", current: 1, total: 2, installmentCents: brl("550,00"), declaredEnd: "2027-01", inferred: true },
  { name: "Faculdade parcelada", category: "educacao", current: 1, total: 2, installmentCents: brl("220,60"), declaredEnd: "2027-01" },
  { name: "Amazon", category: "outro", current: 3, total: 4, installmentCents: brl("160,77"), declaredEnd: "2027-01" },
];

// ─── O que já existe na conta (lido da API) ─────────────────────────────────

export type ExistingData = {
  income: { salaryCents: number; valeCents: number; salaryMode: string } | null;
  revenues: { description: string; kind: string; startMonth: string | null; endMonth: string | null }[];
  variableBudgetCents: number | null;
  banks: { id: number; name: string; isCredit: boolean; creditLimitCents: number | null }[];
  recurrences: { name: string; startMonth: string; endMonth: string | null; active: boolean }[];
  expenses: {
    name: string;
    month: string;
    clientId: string | null;
    quantity: string | null;
    installmentNumber: number | null;
    installmentTotal: number | null;
  }[];
};

// ─── Plano ──────────────────────────────────────────────────────────────────

export type SeedCall =
  | { procedure: "income.updateProfile"; input: Inputs["income"]["updateProfile"] }
  | { procedure: "income.upsertRevenue"; input: Inputs["income"]["upsertRevenue"] }
  | { procedure: "budget.updateDefaults"; input: Inputs["budget"]["updateDefaults"] }
  | { procedure: "bank.create"; input: Inputs["bank"]["create"] }
  | { procedure: "recurrence.create"; input: Inputs["recurrence"]["create"] }
  | { procedure: "expense.create"; input: Inputs["expense"]["create"] };

export type SeedAction = {
  tipo: "Renda" | "Receita" | "Orçamento" | "Cartão" | "Recorrente" | "Parcelado";
  descricao: string;
  valor: string;
  detalhe: string;
  /** Motivo para não criar (já existe ou incompatível); null = será criado */
  pular: string | null;
  call: SeedCall;
};

export type SeedPlan = { actions: SeedAction[]; avisos: string[] };

export type SeedOptions = { mesInicial: Competence; cartaoBB: boolean };

/** Nome normalizado para comparar duplicados (sem acento, caixa e espaços extras). */
export function normalizeName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim()
    .replace(/\s+/g, " ")
    .toLowerCase();
}

/** Identificador estável da parcela (idempotência no servidor pelo clientId). */
export function seedClientId(name: string, month: Competence, current: number, total: number): string {
  const slug = normalizeName(name).replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `seed-pessoal:${slug}:${month}:${current}/${total}`;
}

/** Data ISO (12:00 em Brasília) do dia `day` da competência. */
export function seedDate(month: Competence, day: number = DIA_PADRAO): string {
  return `${month}-${String(day).padStart(2, "0")}T15:00:00.000Z`;
}

/** Valores de cada parcela (1..total), em centavos, pela regra do app. */
export function installmentValues(p: ParcelamentoSeed): number[] {
  return p.totalCents != null
    ? splitInstallments(p.totalCents, p.total)
    : Array.from({ length: p.total }, () => p.installmentCents);
}

/** Competência da última parcela, contando a partir do mês inicial. */
export function computedEnd(p: ParcelamentoSeed, mesInicial: Competence): Competence {
  return addMonths(mesInicial, p.total - p.current);
}

const fmt = (cents: number) => formatBRL(fromCents(cents));

function isActiveIn(r: { startMonth: string | null; endMonth: string | null }, m: Competence): boolean {
  return r.startMonth != null && r.startMonth <= m && (r.endMonth == null || m <= r.endMonth);
}

export function buildSeedPlan(opts: SeedOptions, existing: ExistingData | null): SeedPlan {
  const { mesInicial, cartaoBB } = opts;
  if (!COMPETENCE_RE.test(mesInicial)) throw new Error(`Mês inicial inválido: ${mesInicial} (use AAAA-MM)`);
  const actions: SeedAction[] = [];
  const avisos: string[] = [];
  if (!existing) {
    avisos.push("Sem leitura da conta (API ou token ausente): duplicados não foram verificados.");
  }

  // Salário líquido (renda principal recorrente)
  const income = existing?.income ?? null;
  let pularSalario: string | null = null;
  if (income?.salaryMode === "gross") {
    pularSalario = "Renda cadastrada no modo bruto: ajuste o líquido pela tela de renda";
  } else if (income?.salaryCents === SALARIO_LIQUIDO_CENTS) {
    pularSalario = "Já cadastrado";
  }
  actions.push({
    tipo: "Renda",
    descricao: "Salário líquido",
    valor: fmt(SALARIO_LIQUIDO_CENTS),
    detalhe:
      income && income.salaryCents > 0 && income.salaryCents !== SALARIO_LIQUIDO_CENTS
        ? `Renda principal mensal (substitui ${fmt(income.salaryCents)})`
        : "Renda principal mensal",
    pular: pularSalario,
    call: { procedure: "income.updateProfile", input: { salaryMode: "net", netCents: SALARIO_LIQUIDO_CENTS } },
  });

  // Vale: receita recorrente estimada, benefício restrito (fora do saldo bancário)
  const valeExistente = existing?.revenues.find(
    (r) => r.kind === "recurring" && normalizeName(r.description).includes("vale") && isActiveIn(r, mesInicial),
  );
  actions.push({
    tipo: "Receita",
    descricao: VALE_DESCRICAO,
    valor: fmt(VALE_ESTIMADO_CENTS),
    detalhe: `Recorrente a partir de ${mesInicial}, estimado, benefício restrito (não soma ao saldo)`,
    pular: valeExistente ? `Já existe a receita "${valeExistente.description}"` : null,
    call: {
      procedure: "income.upsertRevenue",
      input: {
        description: VALE_DESCRICAO,
        kind: "recurring",
        amountCents: VALE_ESTIMADO_CENTS,
        isEstimate: true,
        isRestricted: true,
        bankId: null,
        startMonth: mesInicial,
        endMonth: null,
      },
    },
  });
  if (income && income.valeCents > 0) {
    avisos.push(
      `O perfil de renda já tem vale de ${fmt(income.valeCents)}. Com a receita "${VALE_DESCRICAO}" o benefício contaria duas vezes: zere o vale na tela de renda.`,
    );
  }

  // Orçamento exclusivo de despesas variáveis (o limite total não é alterado)
  const varAtual = existing?.variableBudgetCents ?? null;
  actions.push({
    tipo: "Orçamento",
    descricao: "Orçamento de gastos variáveis",
    valor: fmt(ORCAMENTO_VARIAVEL_CENTS),
    detalhe:
      varAtual != null && varAtual !== ORCAMENTO_VARIAVEL_CENTS
        ? `Padrão de todo mês, só variáveis (substitui ${fmt(varAtual)}); limite total não muda`
        : "Padrão de todo mês, só variáveis; limite total não muda",
    pular: varAtual === ORCAMENTO_VARIAVEL_CENTS ? "Já cadastrado" : null,
    call: { procedure: "budget.updateDefaults", input: { variableBudgetCents: ORCAMENTO_VARIAVEL_CENTS } },
  });

  // Cartão BB
  const cartao = existing?.banks.find((b) => normalizeName(b.name) === normalizeName(CARTAO_BB));
  let pularCartao: string | null = null;
  if (cartao && !cartao.isCredit) {
    pularCartao = `Já existe a conta "${cartao.name}", mas como débito: ajuste no app`;
  } else if (cartao) {
    pularCartao =
      cartao.creditLimitCents === LIMITE_CARTAO_BB_CENTS
        ? "Já cadastrado"
        : `Já cadastrado com limite ${cartao.creditLimitCents == null ? "não informado" : fmt(cartao.creditLimitCents)} (não alterado)`;
  }
  actions.push({
    tipo: "Cartão",
    descricao: CARTAO_BB,
    valor: fmt(LIMITE_CARTAO_BB_CENTS),
    detalhe: "Cartão de crédito; fechamento e vencimento vazios",
    pular: pularCartao,
    call: {
      procedure: "bank.create",
      input: { name: CARTAO_BB, isCredit: true, creditLimit: fromCents(LIMITE_CARTAO_BB_CENTS) },
    },
  });
  avisos.push(
    `${CARTAO_BB}: dias de fechamento e vencimento desconhecidos, ficaram vazios. Informe-os em Bancos → ${CARTAO_BB} → "Limite e datas" para as compras caírem na fatura certa.`,
  );
  if (cartaoBB && cartao && !cartao.isCredit) {
    avisos.push(`--cartao-bb: "${cartao.name}" não é cartão de crédito; os parcelamentos seriam lançados como débito nela.`);
  }

  // Despesas fixas recorrentes (sem término)
  for (const f of DESPESAS_FIXAS) {
    const dup = existing?.recurrences.find(
      (r) => r.active && normalizeName(r.name) === normalizeName(f.name) && isActiveIn(r, mesInicial),
    );
    actions.push({
      tipo: "Recorrente",
      descricao: f.name,
      valor: fmt(f.amountCents),
      detalhe: `Fixa, mensal a partir de ${mesInicial}, sem término, dia ${DIA_PADRAO}`,
      pular: dup ? `Já existe recorrência "${dup.name}" desde ${dup.startMonth}` : null,
      call: {
        procedure: "recurrence.create",
        input: {
          name: f.name,
          category: f.category,
          amountCents: f.amountCents,
          dayOfMonth: DIA_PADRAO,
          startMonth: mesInicial,
          endMonth: null,
          expenseType: "fixed",
        },
      },
    });
  }

  // Parcelamentos
  for (const p of PARCELAMENTOS) {
    const values = installmentValues(p);
    const end = computedEnd(p, mesInicial);
    const clientId = seedClientId(p.name, mesInicial, p.current, p.total);
    const dup = existing?.expenses.find(
      (e) =>
        e.month === mesInicial &&
        (e.clientId === clientId ||
          (normalizeName(e.name) === normalizeName(p.name) &&
            ((e.installmentNumber === p.current && e.installmentTotal === p.total) ||
              e.quantity?.replace(/\s/g, "") === `${p.current}/${p.total}`))),
    );
    const restantes = values.slice(p.current - 1);
    const detalhe = [
      `Parcela ${p.current}/${p.total} em ${mesInicial}, última em ${end}`,
      `${restantes.length} a lançar = ${fmt(restantes.reduce((s, v) => s + v, 0))}`,
      cartaoBB ? `no ${CARTAO_BB} (crédito)` : "sem conta",
    ].join("; ");

    actions.push({
      tipo: "Parcelado",
      descricao: p.name,
      valor: fmt(values[p.current - 1]),
      detalhe,
      pular: dup ? `Já existe a parcela ${p.current}/${p.total} em ${mesInicial}` : null,
      call: {
        procedure: "expense.create",
        input: {
          name: p.name,
          category: p.category,
          value: fromCents(p.totalCents ?? p.installmentCents),
          date: seedDate(mesInicial),
          month: mesInicial,
          paid: false,
          clientId,
          expenseType: "fixed",
          ...(cartaoBB ? { bank: CARTAO_BB, paymentType: "credit" as const } : {}),
          installments: {
            total: p.total,
            current: p.current,
            amountMode: p.totalCents != null ? "total" : "perInstallment",
          },
        },
      },
    });

    if (end !== p.declaredEnd) {
      avisos.push(
        `${p.name} ${p.current}/${p.total}: começando em ${mesInicial}, termina em ${end}, mas o informado foi ${p.declaredEnd}. Confira antes de executar.`,
      );
    } else {
      avisos.push(`${p.name} ${p.current}/${p.total}: ${mesInicial} → ${end} confere com o término informado.`);
    }
    if (p.inferred) {
      avisos.push(`${p.name}: a numeração ${p.current}/${p.total} foi INFERIDA e precisa de confirmação.`);
    }
    if (p.totalCents != null) {
      const distrib = values.map((v, i) => `${i + 1}ª ${fmt(v)}`).join(", ");
      const soma = values.reduce((s, v) => s + v, 0);
      avisos.push(
        `${p.name}: total exato ${fmt(p.totalCents)} dividido pela regra do app (diferença na última parcela): ${distrib} (soma ${fmt(soma)}).`,
      );
      if (values[p.current - 1] !== p.installmentCents) {
        avisos.push(
          `${p.name}: a parcela informada era ${fmt(p.installmentCents)}, mas ${p.total} × ${fmt(p.installmentCents)} = ${fmt(p.installmentCents * p.total)}; prevaleceu o total exato.`,
        );
      }
    }
  }
  if (!cartaoBB) {
    avisos.push(`Parcelamentos lançados sem conta. Use --cartao-bb para lançá-los no ${CARTAO_BB} (crédito).`);
  }
  avisos.push(`Dia de vencimento desconhecido: usado o dia ${DIA_PADRAO} nas despesas e recorrências.`);

  return { actions, avisos };
}

// ─── Argumentos ─────────────────────────────────────────────────────────────

export type SeedArgs = {
  api: string | null;
  token: string | null;
  mesInicial: Competence;
  execute: boolean;
  cartaoBB: boolean;
};

export function parseSeedArgs(argv: string[], env: Record<string, string | undefined>): SeedArgs {
  const args: SeedArgs = {
    api: env.EXPO_PUBLIC_API_BASE_URL || null,
    token: env.ORGENYX_TOKEN || null,
    mesInicial: "2026-12",
    execute: false,
    cartaoBB: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const [flag, inline] = arg.split(/=(.*)/s, 2);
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
      case "--mes-inicial":
        args.mesInicial = value();
        break;
      case "--execute":
        args.execute = true;
        break;
      case "--cartao-bb":
        args.cartaoBB = true;
        break;
      default:
        throw new Error(`Opção desconhecida: ${flag}`);
    }
  }
  if (!COMPETENCE_RE.test(args.mesInicial)) throw new Error(`--mes-inicial inválido: ${args.mesInicial} (use AAAA-MM)`);
  if (args.api) args.api = args.api.replace(/\/+$/, "");
  return args;
}

