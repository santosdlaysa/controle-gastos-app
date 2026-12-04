/**
 * Cadastra os dados financeiros pessoais na conta do dono do token, pela API
 * tRPC (nunca acessa o banco diretamente: só a conta da sessão é alterada e
 * cada gravação roda numa transação no servidor, com as mesmas regras do app).
 *
 *   npx tsx scripts/seed-dados-pessoais.ts --api <url> [--token <jwt>] [--execute]
 *
 * Sem --execute é dry-run: só leituras + prévia. O token nunca é impresso.
 * Guia: docs/SEED-DADOS-PESSOAIS.md
 */
import { createTRPCClient, httpLink, type TRPCClient } from "@trpc/client";
import superjson from "superjson";
import type { AppRouter } from "../server/routers";
import { toCents } from "../shared/money";
import {
  buildSeedPlan,
  fmt,
  parseSeedArgs,
  type Acao,
  type ExistingData,
  type Op,
  type SeedAction,
  type SeedPlan,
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

const cents = (v: string | number | null | undefined) => (v == null ? 0 : toCents(v));

/** Só leituras. getByYear não lança recorrências (getByMonth lançaria). */
async function readExisting(client: Client): Promise<ExistingData> {
  const [me, income, deductions, revenues, budget, categories, banks, recurrences, exp2026, exp2027, goals] = await Promise.all([
    client.auth.me.query(),
    client.income.get.query(),
    client.income.listDeductions.query(),
    client.income.listRevenues.query(),
    client.budget.getDefaults.query(),
    client.category.getAll.query(),
    client.bank.getAll.query(),
    client.recurrence.list.query(),
    client.expense.getByYear.query({ year: "2026" }),
    client.expense.getByYear.query({ year: "2027" }),
    client.goal.list.query(),
  ]);
  if (!me) throw new Error("Token inválido: sessão não encontrada");
  return {
    user: { id: me.id, email: me.email ?? null },
    income: income
      ? {
          salaryMode: income.salaryMode,
          salaryCents: cents(income.salary),
          grossCents: income.grossSalary == null ? null : cents(income.grossSalary),
          valeCents: cents(income.vale),
          otherCents: cents(income.other),
        }
      : null,
    deductions: deductions.map((d) => ({ id: d.id, description: d.description, amountCents: d.amountCents, status: d.status })),
    revenues: revenues.map((r) => ({
      description: r.description,
      kind: r.kind,
      amountCents: r.amountCents,
      startMonth: r.startMonth,
      endMonth: r.endMonth,
      competence: r.competence,
    })),
    budget: { variableBudgetCents: budget.variableBudgetCents, categories: budget.categories },
    categories: categories.map((c) => ({ name: c.name, label: c.label })),
    banks: banks.map((b) => ({
      id: b.id,
      name: b.name,
      isCredit: b.isCredit,
      creditLimitCents: b.creditLimit == null ? null : cents(b.creditLimit),
      closingDay: b.closingDay ?? null,
      dueDay: b.dueDay ?? null,
    })),
    recurrences: recurrences.map((r) => ({
      id: r.id,
      name: r.name,
      startMonth: r.startMonth,
      endMonth: r.endMonth,
      active: r.active,
      amountCents: r.amountCents,
    })),
    expenses: [...exp2026, ...exp2027]
      .filter((e) => e.month >= "2026-11")
      .map((e) => ({
        id: e.id,
        name: e.name,
        month: e.month,
        valueCents: cents(e.value),
        date: String(e.date ?? ""),
        clientId: e.clientId ?? null,
        quantity: e.quantity ?? null,
        installmentNumber: e.installmentNumber ?? null,
        installmentTotal: e.installmentTotal ?? null,
        bank: e.bank ?? null,
        bankId: e.bankId ?? null,
        paymentType: e.paymentType ?? null,
        paid: Boolean(e.paid),
        invoiceMonth: e.invoiceMonth ?? null,
      })),
    goals: goals.goals.map((g) => ({ id: g.id, name: g.name, status: g.status })),
  };
}

type Ids = { cardId: number | null; cardName: string };

async function run(client: Client, op: Op, ids: Ids): Promise<string> {
  switch (op.op) {
    case "none":
      return "—";
    case "category.create":
      await client.category.create.mutate(op.input);
      return "ok";
    case "bank.create": {
      const b = await client.bank.create.mutate(op.input);
      ids.cardId = b.id;
      ids.cardName = b.name;
      return `id ${b.id}`;
    }
    case "bank.updateLimits":
      await client.bank.updateLimits.mutate(op.input);
      return "ok";
    case "income.updateProfile":
      await client.income.updateProfile.mutate(op.input);
      return "ok";
    case "income.upsertDeduction": {
      const d = await client.income.upsertDeduction.mutate(op.input);
      return `id ${d.id}`;
    }
    case "income.upsertRevenue": {
      const r = await client.income.upsertRevenue.mutate(op.input);
      return `id ${r.id}`;
    }
    case "budget.updateDefaults":
      await client.budget.updateDefaults.mutate(op.input);
      return "ok";
    case "recurrence.create": {
      if (op.onCard && ids.cardId == null) throw new Error("Cartão BB não encontrado para a recorrência");
      const input = op.onCard ? { ...op.input, bankId: ids.cardId, paymentType: "credit" as const } : op.input;
      const r = await client.recurrence.create.mutate(input);
      return `id ${r.id}`;
    }
    case "expense.create": {
      const r = await client.expense.create.mutate(op.input);
      let out = r.duplicate ? `já existia (id ${r.id})` : `id ${r.id}, +${r.installmentsCreated ?? 0} parcela(s) futura(s)`;
      if (op.adjustLast) {
        const year = op.adjustLast.month.slice(0, 4);
        const list = await client.expense.getByYear.query({ year });
        const last = list.find(
          (e) => e.month === op.adjustLast!.month && e.name === op.input.name && (e.installmentNumber ?? null) === op.adjustLast!.n,
        );
        if (!last) {
          out += `; ATENÇÃO: parcela ${op.adjustLast.n} não encontrada para ajustar a ${fmt(op.adjustLast.valueCents)}`;
        } else if (cents(last.value) !== op.adjustLast.valueCents) {
          await client.expense.update.mutate({ id: last.id, value: op.adjustLast.valueCents / 100, scope: "this" });
          out += `; parcela ${op.adjustLast.n} ajustada para ${fmt(op.adjustLast.valueCents)}`;
        }
      }
      return out;
    }
    case "expense.generateInstallments": {
      const r = await client.expense.generateInstallments.mutate({ id: op.id });
      return `+${r.created} parcela(s)`;
    }
    case "goal.create": {
      const g = await client.goal.upsert.mutate(op.input);
      for (const t of op.monthlyTargets) {
        await client.goal.setMonthlyTarget.mutate({ goalId: g.id, competence: t.competence, amountCents: t.amountCents });
      }
      return `id ${g.id}, ${op.monthlyTargets.length} meta(s) mensal(is)`;
    }
  }
}

function printInventory(e: ExistingData): void {
  console.log(`Usuário: id ${e.user.id} · ${e.user.email ?? "(sem e-mail)"}`);
  console.log(
    `Hoje na conta: ${e.banks.length} conta(s)/cartão(ões) [${e.banks.map((b) => `${b.name}${b.isCredit ? " (crédito)" : ""}`).join(", ") || "—"}], ` +
      `${e.recurrences.length} recorrência(s), ${e.deductions.length} desconto(s) em folha, ${e.revenues.length} receita(s), ` +
      `${e.expenses.length} despesa(s) de nov/2026 em diante, ${e.goals.length} meta(s)`,
  );
  if (e.income) {
    console.log(
      `Renda atual: modo ${e.income.salaryMode === "gross" ? "bruto" : "líquido"}, salário ${fmt(e.income.salaryCents)}` +
        `${e.income.grossCents != null ? `, bruto ${fmt(e.income.grossCents)}` : ""}, vale ${fmt(e.income.valeCents)}, outras ${fmt(e.income.otherCents)}`,
    );
  }
}

function printPlan(plan: SeedPlan): void {
  console.table(
    plan.actions.map((a) => ({ Tabela: a.tabela, Item: a.descricao, Valor: a.valor, Ação: a.acao, Detalhe: a.detalhe })),
  );

  console.log("\nValidações (centavos inteiros):");
  console.table(
    plan.validacoes.map((v) => ({
      Item: v.item,
      Esperado: fmt(v.esperadoCents),
      Calculado: fmt(v.calculadoCents),
      OK: v.ok ? "sim" : "NÃO",
      Nota: v.nota ?? "",
    })),
  );

  if (plan.naoReconhecidas.length) {
    console.log("\nDespesas já cadastradas (dez/2026 a mar/2027) que não correspondem a nenhum item do seed (preservadas; confira se alguma é duplicata com outro nome):");
    console.table(
      plan.naoReconhecidas.map((e) => ({
        Mês: e.month,
        Nome: e.name,
        Valor: fmt(e.valueCents),
        Parcela: e.installmentNumber != null ? `${e.installmentNumber}/${e.installmentTotal}` : (e.quantity ?? ""),
        Conta: e.bank ? `${e.bank}${e.paymentType === "credit" ? " (crédito)" : ""}` : "sem conta",
        Fatura: e.invoiceMonth ?? "",
        Paga: e.paid ? "sim" : "não",
      })),
    );
  }

  console.log("\nAvisos:");
  for (const a of plan.avisos) console.log(`  - ${a}`);
}

function printSummary(actions: SeedAction[], results: Map<SeedAction, string>): void {
  const byTable = new Map<string, Record<Acao, string[]>>();
  for (const a of actions) {
    const t = byTable.get(a.tabela) ?? { CRIAR: [], ATUALIZAR: [], PRESERVAR: [], PENDENTE: [] };
    const r = results.get(a);
    t[a.acao].push(`${a.descricao}${r && r !== "—" ? ` (${r})` : ""}`);
    byTable.set(a.tabela, t);
  }
  const label: Record<Acao, string> = { CRIAR: "inseridos", ATUALIZAR: "atualizados", PRESERVAR: "preservados", PENDENTE: "pendentes" };
  console.log("\nResumo por tabela:");
  for (const [tabela, grupos] of byTable) {
    console.log(`  ${tabela}`);
    for (const acao of ["CRIAR", "ATUALIZAR", "PRESERVAR", "PENDENTE"] as Acao[]) {
      if (grupos[acao].length) console.log(`    ${label[acao]}: ${grupos[acao].join("; ")}`);
    }
  }
}

let secret: string | null = null;
function errorMessage(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  return secret ? msg.split(secret).join("***") : msg;
}

async function main(): Promise<void> {
  const args = parseSeedArgs(process.argv.slice(2), process.env);
  secret = args.token;
  if (!args.api || !args.token) throw new Error("Informe --api e o token (variável ORGENYX_TOKEN).");

  console.log(`Modo: ${args.execute ? "EXECUÇÃO (grava na conta)" : "dry-run (nada é gravado)"}`);
  console.log(`API: ${args.api}\n`);

  const client = makeClient(args.api, args.token);
  const existing = await readExisting(client);
  printInventory(existing);
  console.log("");

  const plan = buildSeedPlan(existing);
  printPlan(plan);

  const todo = plan.actions.filter((a) => a.acao === "CRIAR" || a.acao === "ATUALIZAR");
  if (!args.execute) {
    console.log(`\nDry-run: ${todo.length} operação(ões) seriam gravadas. Confira e rode de novo com --execute.`);
    printSummary(plan.actions, new Map());
    return;
  }

  console.log(`\nGravando ${todo.length} operação(ões) na conta de ${existing.user.email} (id ${existing.user.id})...`);
  const ids: Ids = { cardId: plan.cartao.id, cardName: plan.cartao.nome };
  const results = new Map<SeedAction, string>();
  for (const action of todo) {
    try {
      const r = await run(client, action.op, ids);
      results.set(action, r);
      console.log(`  OK   ${action.tabela} · ${action.descricao}: ${r}`);
    } catch (err) {
      console.log(`  ERRO ${action.tabela} · ${action.descricao}: ${errorMessage(err)}`);
      console.log("\nInterrompido. O que já foi gravado fica; rode de novo e o que existe é preservado.");
      printSummary(plan.actions, results);
      process.exitCode = 1;
      return;
    }
  }

  // Conferência no servidor
  const dez = await client.income.getSummary.query({ month: "2026-12" });
  console.log(`\nServidor: líquido de dez/2026 = ${fmt(dez.netSalaryCents)}; benefício restrito = ${fmt(dez.restrictedBenefitCents)}`);
  printSummary(plan.actions, results);
  console.log("\nConcluído. Nada foi marcado como pago e nenhum saldo bancário foi alterado.");
}

main().catch((err) => {
  console.error(`Erro: ${errorMessage(err)}`);
  process.exitCode = 1;
});
