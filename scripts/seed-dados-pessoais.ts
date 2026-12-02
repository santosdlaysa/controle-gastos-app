/**
 * Cadastra os dados financeiros pessoais na conta do dono do token, pela API
 * tRPC HTTP (nunca acessa o banco diretamente).
 *
 *   npx tsx scripts/seed-dados-pessoais.ts [--api <url>] [--token <jwt>] [--mes-inicial 2026-12] [--cartao-bb] [--execute]
 *
 * Sem --execute é dry-run: lê o que já existe (se houver API e token) e só
 * imprime o plano. Nenhuma escrita é feita. O token nunca é impresso.
 * Guia: docs/SEED-DADOS-PESSOAIS.md
 */
import { createTRPCClient, httpLink, type TRPCClient } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../server/routers";
import { toCents } from "../shared/money";
import {
  buildSeedPlan,
  parseSeedArgs,
  type ExistingData,
  type SeedAction,
  type SeedCall,
} from "./seed-dados-pessoais-plano";

type Client = TRPCClient<AppRouter>;

function makeClient(api: string, token: string): Client {
  return createTRPCClient<AppRouter>({
    links: [
      httpLink({
        url: `${api}/api/trpc`,
        transformer: superjson,
        headers: () => ({ Authorization: `Bearer ${token}` }),
      }),
    ],
  });
}

/** Só leituras (queries que não lançam recorrências: getByYear em vez de getByMonth). */
async function readExisting(client: Client, mesInicial: string): Promise<ExistingData> {
  const [income, revenues, defaults, banks, recurrences, expenses] = await Promise.all([
    client.income.get.query(),
    client.income.listRevenues.query(),
    client.budget.getDefaults.query(),
    client.bank.getAll.query(),
    client.recurrence.list.query(),
    client.expense.getByYear.query({ year: mesInicial.slice(0, 4) }),
  ]);
  return {
    income: income
      ? { salaryCents: toCents(income.salary), valeCents: toCents(income.vale), salaryMode: income.salaryMode }
      : null,
    revenues: revenues.map((r) => ({
      description: r.description,
      kind: r.kind,
      startMonth: r.startMonth,
      endMonth: r.endMonth,
    })),
    variableBudgetCents: defaults.variableBudgetCents,
    banks: banks.map((b) => ({
      id: b.id,
      name: b.name,
      isCredit: b.isCredit,
      creditLimitCents: b.creditLimit == null ? null : toCents(b.creditLimit),
    })),
    recurrences: recurrences.map((r) => ({
      name: r.name,
      startMonth: r.startMonth,
      endMonth: r.endMonth,
      active: r.active,
    })),
    expenses: expenses
      .filter((e) => e.month === mesInicial)
      .map((e) => ({
        name: e.name,
        month: e.month,
        clientId: e.clientId ?? null,
        quantity: e.quantity ?? null,
        installmentNumber: "installmentNumber" in e ? (e.installmentNumber ?? null) : null,
        installmentTotal: "installmentTotal" in e ? (e.installmentTotal ?? null) : null,
      })),
  };
}

async function run(client: Client, call: SeedCall): Promise<string> {
  switch (call.procedure) {
    case "income.updateProfile":
      await client.income.updateProfile.mutate(call.input);
      return "ok";
    case "income.upsertRevenue": {
      const r = await client.income.upsertRevenue.mutate(call.input);
      return `id ${r.id}`;
    }
    case "budget.updateDefaults":
      await client.budget.updateDefaults.mutate(call.input);
      return "ok";
    case "bank.create": {
      const b = await client.bank.create.mutate(call.input);
      return `id ${b.id}`;
    }
    case "recurrence.create": {
      const r = await client.recurrence.create.mutate(call.input);
      return `id ${r.id}`;
    }
    case "expense.create": {
      const r = await client.expense.create.mutate(call.input);
      return r.duplicate ? `já existia (id ${r.id})` : `id ${r.id}, +${r.installmentsCreated} parcela(s) futura(s)`;
    }
  }
}

function printTable(actions: SeedAction[]): void {
  const rows = actions.map((a) => ({
    Tipo: a.tipo,
    Descrição: a.descricao,
    Valor: a.valor,
    Ação: a.pular ? `PULAR: ${a.pular}` : "CRIAR",
    Detalhe: a.detalhe,
  }));
  console.table(rows);
}

/** Token em uso, só para mascará-lo em mensagens de erro. */
let secret: string | null = null;

/** Mensagem de erro sem dados sensíveis (o token nunca entra na mensagem). */
function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return secret ? msg.split(secret).join("***") : msg;
}

async function main(): Promise<void> {
  const args = parseSeedArgs(process.argv.slice(2), process.env);
  secret = args.token;
  const canRead = Boolean(args.api && args.token);
  if (args.execute && !canRead) {
    throw new Error("--execute exige --api (ou EXPO_PUBLIC_API_BASE_URL) e --token (ou ORGENYX_TOKEN).");
  }

  console.log(`Modo: ${args.execute ? "EXECUÇÃO (grava na conta)" : "dry-run (nada é gravado)"}`);
  console.log(`API: ${args.api ?? "(não informada)"} · token: ${args.token ? "informado" : "não informado"}`);
  console.log(`Mês inicial: ${args.mesInicial} · parcelamentos no Cartão BB: ${args.cartaoBB ? "sim" : "não"}\n`);

  const client = canRead ? makeClient(args.api!, args.token!) : null;
  const existing = client ? await readExisting(client, args.mesInicial) : null;
  const plan = buildSeedPlan({ mesInicial: args.mesInicial, cartaoBB: args.cartaoBB }, existing);

  printTable(plan.actions);
  console.log("\nAvisos:");
  for (const a of plan.avisos) console.log(`  - ${a}`);

  const todo = plan.actions.filter((a) => !a.pular);
  if (!args.execute || !client) {
    console.log(`\nDry-run: ${todo.length} item(ns) seriam criados. Rode de novo com --execute para gravar.`);
    return;
  }

  // Para no primeiro erro: com --cartao-bb, seguir sem o cartão criaria a
  // conta "Cartão BB" como débito ao lançar as parcelas. Rodar de novo pula
  // o que já foi criado.
  console.log(`\nCriando ${todo.length} item(ns)...`);
  for (const action of todo) {
    try {
      const result = await run(client, action.call);
      console.log(`  OK   ${action.tipo} · ${action.descricao}: ${result}`);
    } catch (err) {
      console.log(`  ERRO ${action.tipo} · ${action.descricao}: ${errorMessage(err)}`);
      console.log("\nInterrompido. Corrija e rode de novo: o que já foi criado é pulado.");
      process.exitCode = 1;
      return;
    }
  }
  console.log("\nConcluído.");
}

main().catch((err) => {
  console.error(`Erro: ${errorMessage(err)}`);
  process.exitCode = 1;
});
