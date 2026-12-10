import { randomUUID } from "node:crypto";
import { and, asc, eq } from "drizzle-orm";
import { z } from "zod";
import { banks, expenses, userCategories } from "../../drizzle/schema";
import { addMonths, competenceLabel, monthDiff, zCompetence, zISODate, type Competence } from "../../shared/competence";
import { formatBRL, fromCents, parseBRLCents, toCents } from "../../shared/money";
import type { Tool } from "../_core/llm";
import { cardAvailableLimit, listInvoices } from "../card-db";
import { DEFAULT_CATEGORIES } from "../category-router";
import type { Db } from "../db";
import { MAX_INSTALLMENTS } from "../finance/installments";
import { occurrenceDate } from "../finance/materialize";
import { MAX_PROJECTION_MONTHS } from "../finance/projection";
import { MAX_EXPENSE_CENTS, PurchaseError, type Verdict } from "../finance/scenario";
import { SUMMARY_MAX_MONTHS_AHEAD, summaryMonthAllowed } from "../finance/summary";
import type { Cents, PaymentType } from "../finance/types";
import { listGoals } from "../goal-db";
import {
  getAlerts,
  getBudgetStatus,
  getDebts,
  getProjection,
  readMonthSummary,
  simulatePurchase,
} from "../planning-db";

/**
 * Ferramentas do assistente (docs/PLANO-EVOLUCAO.md, Fase 9). Todas só LEEM
 * dados do usuário do contexto e chamam o serviço financeiro determinístico
 * (planning-db, card-db, goal-db). Os argumentos vêm do modelo e são
 * validados com zod; o usuário NUNCA vem dos argumentos (campos extras, como
 * `userId`, são descartados pelo zod). `propose_expense` também não grava:
 * devolve um rascunho que o app mostra para o usuário confirmar.
 *
 * Os resultados levam cada valor em centavos (`xCents`) e o texto formatado
 * ao lado (`xBRL`), para o modelo não fazer contas.
 */

export type ToolContext = { db: Db; userId: number; today: string; supportsInvoiceDraft?: boolean; requestedInvoiceMonth?: Competence };

/** Erro de uso (argumento inválido, conta inexistente...): a mensagem volta para o modelo. */
export class ToolError extends Error {}

type AssistantTool<S extends z.ZodType = z.ZodType> = {
  name: string;
  description: string;
  input: S;
  run: (ctx: ToolContext, args: z.output<S>) => Promise<unknown>;
};

const tool = <S extends z.ZodType>(t: AssistantTool<S>): AssistantTool => t as unknown as AssistantTool;

// ─── Argumentos ──────────────────────────────────────────────────────────────

const zMonth = zCompetence.optional().describe("Competência no formato AAAA-MM. Padrão: mês atual.");
const zBankName = z.string().trim().min(1).max(100).optional().describe("Nome da conta ou do cartão, como o usuário chama.");
const zAmount = z
  .union([z.string().max(30), z.number()])
  .describe('Valor em reais: texto como "1.500,50" ou número como 1500.5.');
const zPaymentType = z.enum(["debit", "credit"]).optional().describe("debit (débito/Pix) ou credit (crédito). Padrão: crédito em cartão, débito em conta.");

/** Valor em reais vindo do modelo → centavos (> 0). Aceita vírgula ("1.500,50"). */
export function amountToCents(v: string | number): Cents {
  const cents = typeof v === "number" ? (Number.isFinite(v) ? toCents(v) : null) : parseBRLCents(v);
  if (cents == null || cents <= 0) throw new ToolError('Valor inválido: informe em reais, por exemplo "1.500,50"');
  return cents;
}

/**
 * Juros ao mês em % vindos do modelo → pontos-base inteiros ("1,99" → 199),
 * sem float. 0 (ou vazio) = sem juros; o teto fica com planPurchase.
 */
export function interestToBps(v: string | number | undefined): number {
  if (v == null || (typeof v === "string" && v.trim() === "")) return 0;
  const bps = typeof v === "number" ? (Number.isFinite(v) ? toCents(v) : null) : parseBRLCents(v.replace(/%\s*$/, ""));
  if (bps == null || bps < 0) throw new ToolError('Juros inválidos: informe a taxa ao mês em %, por exemplo "1,99" (0 = sem juros)');
  return bps;
}

// ─── Apresentação ────────────────────────────────────────────────────────────

const brl = (cents: Cents) => formatBRL(fromCents(cents));

/** Acrescenta `xBRL` (texto formatado) ao lado de cada campo numérico `xCents`. */
export function present(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(present);
  if (value != null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = present(v);
      if (k.endsWith("Cents") && typeof v === "number") out[`${k.slice(0, -5)}BRL`] = brl(v);
    }
    return out;
  }
  return value;
}

// ─── Contas e categorias do usuário ──────────────────────────────────────────

const norm = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim();

type UserBank = {
  id: number;
  name: string;
  isCredit: boolean;
  creditLimit: string | null;
  closingDay: number | null;
  dueDay: number | null;
};

/** Cartão: marcado como crédito ou com limite (mesma regra do snapshot). */
const isCard = (b: UserBank) => b.isCredit || b.creditLimit != null;

async function loadBanks(ctx: ToolContext): Promise<UserBank[]> {
  return ctx.db
    .select({
      id: banks.id,
      name: banks.name,
      isCredit: banks.isCredit,
      creditLimit: banks.creditLimit,
      closingDay: banks.closingDay,
      dueDay: banks.dueDay,
    })
    .from(banks)
    .where(eq(banks.userId, ctx.userId))
    .orderBy(asc(banks.position), asc(banks.name));
}

/** Conta pelo nome (sem acento/caixa; nome exato ou parte única do nome). */
export function findBank<B extends { name: string }>(list: B[], name: string, kind: "conta" | "cartão" = "conta"): B {
  const q = norm(name);
  const exact = list.find((b) => norm(b.name) === q);
  if (exact) return exact;
  const partial = list.filter((b) => norm(b.name).includes(q) || q.includes(norm(b.name)));
  if (partial.length === 1) return partial[0];
  const known = list.map((b) => b.name).join(", ");
  if (kind === "cartão") throw new ToolError(`Cartão "${name}" não encontrado. ${known ? `Cartões: ${known}.` : "Nenhum cartão cadastrado."}`);
  throw new ToolError(`Conta "${name}" não encontrada. ${known ? `Contas: ${known}.` : "Nenhuma conta cadastrada."}`);
}

const cardName = (name: string) => norm(name).replace(/\bbacno\b/g, "banco").replace(/[^a-z0-9]+/g, " ").trim();
const bancoDoBrasilCard = /\b(?:banco(?: do)? brasil|bb|ourocard)\b/;
const bancoDoBrasilReference = /^(?:cartao(?: de credito)?(?: do)? )?(?:banco(?: do)? brasil|bb|ourocard)(?: (?:credito|cartao))?$/;

/** Só resolve um apelido de instituição se houver um cartão que corresponda. */
export function findInvoiceCard<B extends { name: string }>(cards: B[], name: string): B {
  const reference = cardName(name);
  const exact = cards.filter((card) => cardName(card.name) === reference);
  if (exact.length === 1) return exact[0];

  const issuerMatches = bancoDoBrasilReference.test(reference)
    ? cards.filter((card) => bancoDoBrasilCard.test(cardName(card.name)))
    : [];
  if (issuerMatches.length === 1) return issuerMatches[0];

  const ambiguous = exact.length > 1 ? exact : issuerMatches;
  if (ambiguous.length > 1) {
    throw new ToolError(`Mais de um cartão corresponde a "${name}". Pergunte qual usar: ${ambiguous.map((card) => card.name).join(", ")}.`);
  }
  return findBank(cards, name, "cartão");
}

type Category = { name: string; label: string };

async function loadCategories(ctx: ToolContext): Promise<Category[]> {
  const rows = await ctx.db
    .select({ name: userCategories.name, label: userCategories.label })
    .from(userCategories)
    .where(eq(userCategories.userId, ctx.userId));
  return rows.length > 0 ? rows : DEFAULT_CATEGORIES.map(({ name, label }) => ({ name, label }));
}

const labelOf = (cats: Category[], name: string) => cats.find((c) => c.name === name)?.label ?? name;

function findCategory(cats: Category[], input: string): Category | null {
  const q = norm(input);
  return cats.find((c) => norm(c.name) === q || norm(c.label) === q) ?? null;
}

function requireCategory(cats: Category[], input: string): Category {
  const found = findCategory(cats, input);
  if (!found) throw new ToolError(`Categoria "${input}" não existe. Categorias: ${cats.map((c) => c.label).join(", ")}.`);
  return found;
}

/** Categoria pedida, ou "Outro" (ou a primeira) quando não informada. */
function categoryOrDefault(cats: Category[], input: string | undefined): Category {
  if (input) return requireCategory(cats, input);
  return cats.find((c) => c.name === "outro") ?? cats[0];
}

// ─── Ferramentas ─────────────────────────────────────────────────────────────

const VERDICT_TEXT: Record<Verdict, string> = {
  ok: "Cabe no planejamento: o saldo continua positivo e acima da margem de segurança em todos os meses.",
  tight: "Dá, mas fica apertado: em algum mês o saldo livre fica abaixo da margem de segurança ou não cobre o guardado em metas.",
  negative: "Não cabe agora: com a compra o saldo previsto fica negativo em algum mês.",
};

export const PROPOSE_EXPENSE = "propose_expense";

/** Rascunho de despesa proposto pelo assistente; só vira despesa quando o usuário confirma no app (expense.create). */
export type ExpenseDraft = {
  name: string;
  /** Valor total (amountMode 'total') ou de cada parcela ('perInstallment'). */
  valueCents: Cents;
  category: string;
  categoryLabel: string;
  /** ISO (meio-dia UTC), como as despesas gravadas. */
  date: string;
  month: Competence;
  monthSelectable?: true;
  bank: string | null;
  paymentType: PaymentType | null;
  invoice?: { cardId: number; month: Competence; requestId: string };
  installments: { total: number; amountMode: "total" | "perInstallment" } | null;
};

export const ASSISTANT_TOOLS: AssistantTool[] = [
  tool({
    name: "get_month_summary",
    description:
      "Resumo de uma competência: saldo real das contas, renda do mês, despesas lançadas (pagas, a pagar, no cartão), saldo previsto ao fim do mês, orçamento e limite seguro para gastar (hoje, por dia e por semana), próximas faturas, parcelas terminando e alertas.",
    input: z.object({ month: zMonth }),
    run: async (ctx, { month }) => {
      const current = ctx.today.slice(0, 7);
      const m = month ?? current;
      if (!summaryMonthAllowed(m, current)) throw new ToolError(`Escolha um mês até ${SUMMARY_MAX_MONTHS_AHEAD} meses à frente`);
      const s = await readMonthSummary(ctx.db, ctx.userId, ctx.today, m);
      return {
        today: s.today,
        month: s.month,
        period: s.period,
        hasBalance: s.hasBalance,
        realBalanceCents: s.realBalanceCents,
        balanceUpdatedAt: s.balanceUpdatedAt,
        accountsWithoutBalance: s.accountsWithoutBalance,
        restrictedBenefitCents: s.restrictedBenefitCents,
        income: s.income,
        expenses: s.expenses,
        nextMonthExpenses: s.nextMonthExpenses,
        forecast: s.forecast && {
          openingCents: s.forecast.openingCents,
          inCents: s.forecast.inCents,
          outCents: s.forecast.outCents,
          closingCents: s.forecast.closingCents,
          reservedForGoalsCents: s.forecast.reservedForGoalsCents,
          freeCents: s.forecast.freeCents,
          negative: s.forecast.negative,
        },
        nextMonthClosingCents: s.nextMonthClosingCents,
        budget: s.budget,
        cards: { count: s.cards.count, creditLimitCents: s.cards.creditLimitCents, availableLimitCents: s.cards.availableLimitCents },
        upcomingInvoices: s.upcomingInvoices.map((i) => ({
          card: i.bankName,
          competence: i.competence,
          dueDate: i.dueDate,
          amountCents: i.amountCents,
          paidCents: i.paidCents,
          status: i.status,
        })),
        endingInstallments: s.endingInstallments.map(({ groupId: _groupId, ...g }) => g),
        alertsCount: s.alertsCount,
        alerts: s.alerts.map((a) => a.message),
      };
    },
  }),

  tool({
    name: "get_projection",
    description:
      "Projeção mês a mês do saldo a partir do mês atual (entradas, saídas, saldo final, saldo livre fora das metas, valor liberado por dívidas que terminam, saldo devedor) e os principais alertas do período.",
    input: z.object({
      months: z.number().int().min(1).max(MAX_PROJECTION_MONTHS).default(6).describe("Quantos meses projetar (1 a 36). Padrão: 6."),
    }),
    run: async (ctx, { months }) => {
      const p = await getProjection(ctx.db, ctx.userId, ctx.today, ctx.today.slice(0, 7), months);
      return {
        hasBalance: p.hasBalance,
        realBalanceCents: p.realBalanceCents,
        summary: p.summary,
        months: p.months.map((m) => ({
          month: m.month,
          openingCents: m.openingCents,
          inCents: m.inCents,
          outCents: m.outCents,
          resultCents: m.resultCents,
          closingCents: m.closingCents,
          reservedForGoalsCents: m.reservedForGoalsCents,
          freeCents: m.freeCents,
          freedCents: m.freedCents,
          debtRemainingCents: m.debtRemainingCents,
          negative: m.negative,
          deficit: m.deficit,
        })),
        alerts: p.alerts.slice(0, 8).map((a) => ({ severity: a.severity, month: a.month ?? null, message: a.message })),
      };
    },
  }),

  tool({
    name: "get_alerts",
    description: "Alertas dos próximos 12 meses (saldo negativo, faturas vencendo, orçamento estourado, limite do cartão, dívidas terminando, metas atrasadas). Com `month`, só os daquele mês e os gerais.",
    input: z.object({ month: zCompetence.optional().describe("Competência AAAA-MM para filtrar (opcional).") }),
    run: async (ctx, { month }) => {
      const alerts = await getAlerts(ctx.db, ctx.userId, ctx.today);
      return alerts
        .filter((a) => month == null || a.month == null || a.month === month)
        .map((a) => ({ severity: a.severity, month: a.month ?? null, message: a.message, amountCents: a.amountCents ?? null }));
    },
  }),

  tool({
    name: "get_budget_status",
    description:
      "Orçamento da competência: total, gasto, restante, orçamento variável, margem de segurança, limite seguro para gastar no mês, por dia e por semana, e cada categoria com orçamento, gasto e restante.",
    input: z.object({ month: zMonth }),
    run: async (ctx, { month }) => {
      const [status, cats] = await Promise.all([
        getBudgetStatus(ctx.db, ctx.userId, month ?? ctx.today.slice(0, 7), ctx.today),
        loadCategories(ctx),
      ]);
      const { cash: _cash, categories, ...rest } = status;
      return { ...rest, categories: categories.map((c) => ({ ...c, category: labelOf(cats, c.category) })) };
    },
  }),

  tool({
    name: "list_expenses",
    description:
      "Despesas lançadas numa competência, com o total e os totais por categoria (gastos por categoria). Filtros opcionais por categoria e por conta/cartão. Itens ordenados do maior para o menor valor.",
    input: z.object({
      month: zMonth,
      category: z.string().trim().min(1).max(100).optional().describe("Categoria (nome ou rótulo, ex.: Alimentação)."),
      bankName: zBankName,
      limit: z.number().int().min(1).max(50).default(20).describe("Máximo de itens listados (1 a 50). Padrão: 20."),
    }),
    run: async (ctx, { month, category, bankName, limit }) => {
      const m = month ?? ctx.today.slice(0, 7);
      const [rows, cats, userBanks] = await Promise.all([
        ctx.db
          .select({
            name: expenses.name,
            category: expenses.category,
            value: expenses.value,
            date: expenses.date,
            paid: expenses.paid,
            bank: expenses.bank,
            bankId: expenses.bankId,
            paymentType: expenses.paymentType,
            installmentNumber: expenses.installmentNumber,
            installmentTotal: expenses.installmentTotal,
          })
          .from(expenses)
          .where(and(eq(expenses.userId, ctx.userId), eq(expenses.month, m))),
        loadCategories(ctx),
        bankName ? loadBanks(ctx) : Promise.resolve([] as UserBank[]),
      ]);
      const cat = category ? requireCategory(cats, category) : null;
      const bank = bankName ? findBank(userBanks, bankName) : null;
      const filtered = rows.filter(
        (r) =>
          (cat == null || r.category === cat.name) &&
          (bank == null || r.bankId === bank.id || (r.bankId == null && r.bank != null && norm(r.bank) === norm(bank.name))),
      );

      const byCategory = new Map<string, { totalCents: Cents; count: number }>();
      let totalCents = 0;
      for (const r of filtered) {
        const v = toCents(r.value);
        totalCents += v;
        const acc = byCategory.get(r.category) ?? { totalCents: 0, count: 0 };
        acc.totalCents += v;
        acc.count += 1;
        byCategory.set(r.category, acc);
      }
      const items = filtered
        .map((r) => ({ ...r, valueCents: toCents(r.value) }))
        .sort((a, b) => b.valueCents - a.valueCents)
        .slice(0, limit);

      return {
        month: m,
        filters: { category: cat?.label ?? null, bank: bank?.name ?? null },
        count: filtered.length,
        totalCents,
        byCategory: [...byCategory]
          .map(([c, t]) => ({ category: labelOf(cats, c), ...t }))
          .sort((a, b) => b.totalCents - a.totalCents),
        items: items.map((r) => ({
          name: r.name,
          category: labelOf(cats, r.category),
          valueCents: r.valueCents,
          date: r.date.slice(0, 10),
          paid: r.paid ?? false,
          bank: r.bank,
          paymentType: r.paymentType,
          installment: r.installmentNumber != null && r.installmentTotal != null ? `${r.installmentNumber}/${r.installmentTotal}` : null,
        })),
        truncated: filtered.length > items.length,
      };
    },
  }),

  tool({
    name: "get_card_invoices",
    description:
      "Faturas dos cartões de crédito: sem `month`, as 3 próximas competências (mês do vencimento) a partir do mês atual; com `month`, só aquela. Inclui total, pago, restante, previsão de recorrências, vencimento, status, limite e limite disponível.",
    input: z.object({ bankName: zBankName, month: zCompetence.optional().describe("Competência da fatura (mês do vencimento), AAAA-MM.") }),
    run: async (ctx, { bankName, month }) => {
      const cards = (await loadBanks(ctx)).filter(isCard);
      const selected = bankName ? [findInvoiceCard(cards, bankName)] : cards;
      const from = month ?? ctx.today.slice(0, 7);
      const count = month ? 1 : 3;
      return {
        cards: await Promise.all(
          selected.map(async (card) => {
            const [invoices, availableLimitCents] = await Promise.all([
              listInvoices(ctx.db, ctx.userId, card.id, from, count, ctx.today),
              cardAvailableLimit(ctx.db, ctx.userId, card, ctx.today),
            ]);
            return {
              name: card.name,
              closingDay: card.closingDay,
              dueDay: card.dueDay,
              creditLimitCents: card.creditLimit == null ? null : toCents(card.creditLimit),
              availableLimitCents,
              invoices: invoices.map((i) => ({
                competence: i.competence,
                dueDate: i.dueDate,
                closingDate: i.closingDate,
                totalCents: i.totalCents,
                paidCents: i.paidCents,
                remainingCents: i.remainingCents,
                forecastCents: i.forecastCents,
                toPayCents: i.remainingCents + i.forecastCents,
                status: i.status,
              })),
            };
          }),
        ),
      };
    },
  }),

  tool({
    name: "get_debts",
    description:
      "Parcelamentos, empréstimos (recorrências com término) e consignados em aberto: parcela mensal, quantas faltam, saldo restante, quando terminam e quanto é liberado por mês a partir de quando.",
    input: z.object({}),
    run: async (ctx) => {
      const d = await getDebts(ctx.db, ctx.userId, ctx.today.slice(0, 7));
      return { ...d, installments: d.installments.map(({ groupId: _groupId, ...g }) => g) };
    },
  }),

  tool({
    name: "get_goals",
    description:
      "Metas financeiras: alvo, guardado, quanto falta, progresso, meta do mês e quanto falta aportar nele, se está no ritmo, previsão de conclusão e aporte mensal necessário; e quanto do saldo está reservado em metas.",
    input: z.object({}),
    run: async (ctx) => {
      const list = await listGoals(ctx.db, ctx.userId, ctx.today.slice(0, 7));
      return {
        month: list.month,
        reservedCents: list.allocation.reservedCents,
        availableCents: list.allocation.availableCents,
        freeCents: list.allocation.freeCents,
        overallocated: list.allocation.overallocated,
        goals: list.goals.map((g) => ({
          name: g.name,
          kind: g.kind,
          status: g.status,
          targetMonth: g.targetMonth,
          bank: g.bankName,
          targetCents: g.targetCents,
          savedCents: g.progress.savedCents,
          remainingCents: g.progress.remainingCents,
          percent: g.progress.percent,
          completed: g.progress.completed,
          monthTargetCents: g.progress.monthTargetCents,
          monthContributedCents: g.progress.monthContributedCents,
          monthPendingCents: g.progress.monthPendingCents,
          onTrack: g.progress.onTrack,
          projectedMonth: g.progress.projection.projectedMonth,
          meetsDeadline: g.progress.projection.meetsDeadline,
          requiredMonthlyCents: g.progress.projection.requiredMonthlyCents,
        })),
      };
    },
  }),

  tool({
    name: "simulate_purchase",
    description:
      'Simula uma compra ("Posso comprar?") sobre a projeção, sem gravar nada: veredito (ok, tight = apertado, negative = não cabe), parcela, total, juros, primeira fatura, menor saldo com e sem a compra, meses abaixo da margem e alertas novos.',
    input: z.object({
      amount: zAmount,
      installments: z.number().int().min(1).max(MAX_INSTALLMENTS).default(1).describe("Número de parcelas (1 = à vista)."),
      description: z.string().trim().min(1).max(255).optional().describe("O que vai comprar."),
      category: z.string().trim().min(1).max(100).optional(),
      bankName: zBankName,
      paymentType: zPaymentType,
      interestPercent: z
        .union([z.string().max(10), z.number()])
        .optional()
        .describe('Juros ao mês em %, ex.: "1,99". Padrão: sem juros.'),
      firstMonth: zCompetence.optional().describe("Competência da 1ª parcela, AAAA-MM. Padrão: mês atual."),
    }),
    run: async (ctx, a) => {
      const current = ctx.today.slice(0, 7);
      const firstMonth = a.firstMonth ?? current;
      const offset = monthDiff(current, firstMonth);
      if (offset < 0 || offset >= MAX_PROJECTION_MONTHS) {
        throw new ToolError(`A primeira parcela deve estar entre este mês e ${competenceLabel(addMonths(current, MAX_PROJECTION_MONTHS - 1))}`);
      }
      const amountCents = amountToCents(a.amount);
      if (amountCents > MAX_EXPENSE_CENTS) throw new ToolError("Valor acima do máximo permitido");
      const interestBps = interestToBps(a.interestPercent);
      const [userBanks, cats] = await Promise.all([loadBanks(ctx), loadCategories(ctx)]);
      const bank = a.bankName ? findBank(userBanks, a.bankName) : null;

      const r = await simulatePurchase(
        ctx.db,
        ctx.userId,
        ctx.today,
        {
          description: a.description ?? "Compra simulada",
          category: categoryOrDefault(cats, a.category).name,
          amountCents,
          installments: a.installments,
          bankId: bank?.id ?? null,
          paymentType: bank ? (a.paymentType ?? null) : null,
          interestBps,
          firstMonth,
        },
        12,
      );
      const lowest = (months: { month: Competence; closingCents: Cents }[]) =>
        months.reduce((low, m) => (m.closingCents < low.closingCents ? m : low), months[0]);
      const low = lowest(r.simulated);
      const p = r.purchase;
      return {
        note: "Simulação: nada foi gravado.",
        verdict: r.verdict,
        verdictText: VERDICT_TEXT[r.verdict],
        baselineVerdict: r.baselineVerdict,
        hasBalance: r.hasBalance,
        realBalanceCents: r.realBalanceCents,
        purchase: {
          description: p.description,
          installments: p.installments,
          installmentCents: p.installmentCents,
          totalCents: p.totalCents,
          interestCents: p.interestCents,
          bank: p.bankName,
          paymentType: p.paymentType,
          firstMonth: p.firstMonth,
          firstInvoiceMonth: p.items[0].invoiceMonth,
        },
        lowestWithPurchase: { month: low.month, closingCents: low.closingCents },
        lowestWithoutPurchaseCents: lowest(r.baseline).closingCents,
        monthsBelowMargin: r.diff.filter((d) => d.belowMargin).map((d) => d.month),
        coversAllInstallments: r.coversAllInstallments,
        alertsAdded: r.alertsAdded.slice(0, 6).map((al) => al.message),
      };
    },
  }),

  tool({
    name: PROPOSE_EXPENSE,
    description:
      "Prepara um rascunho de despesa quando o usuário pede para lançar/registrar um gasto. NÃO grava nada: o app mostra um botão para o usuário confirmar. Sem conta = dinheiro ou empréstimo.",
    input: z.object({
      name: z.string().trim().min(1).max(255).describe("Descrição da despesa."),
      amount: zAmount.describe('Copie o valor citado, sem fazer contas. Para "6x de R$ 232,90" envie "232,90", nunca o total calculado.'),
      category: z.string().trim().min(1).max(100).optional().describe("Categoria somente se o usuário a informou. Omita para usar Outro."),
      date: zISODate.optional().describe("Data da compra, AAAA-MM-DD. Envie somente se o usuário informou a data."),
      targetMonth: zCompetence.optional().describe("Mês do lançamento na lista de despesas, AAAA-MM. Envie somente se o usuário escolheu esse mês separadamente da data da compra e da fatura."),
      invoiceMonth: zCompetence.optional().describe("Mês de vencimento da 1ª fatura, AAAA-MM. Use quando o usuário escolher uma fatura. Não substitui a data da compra."),
      bankName: zBankName,
      paymentType: zPaymentType,
      installments: z.number().int().min(1).max(MAX_INSTALLMENTS).optional().describe("Número de parcelas (padrão: 1)."),
      amountMode: z
        .enum(["total", "perInstallment"])
        .default("total")
        .describe("Com parcelas: 'total' se o valor citado é o total da compra; 'perInstallment' se foi dito '6x de R$ 232,90' ou outro valor por parcela."),
    }),
    run: async (ctx, a) => {
      const valueCents = amountToCents(a.amount);
      const n = a.installments ?? 1;
      if (valueCents > MAX_EXPENSE_CENTS) throw new ToolError("Valor acima do máximo permitido");
      if (n > 1 && a.amountMode === "total" && valueCents < n) throw new ToolError("Cada parcela precisa ser de pelo menos R$ 0,01");
      const day = a.date ?? ctx.today;
      const purchaseMonth = day.slice(0, 7);
      const invoiceMonth = a.invoiceMonth && ctx.requestedInvoiceMonth?.slice(-2) === a.invoiceMonth.slice(-2)
        ? ctx.requestedInvoiceMonth
        : a.invoiceMonth;
      if (invoiceMonth) {
        if (!ctx.supportsInvoiceDraft) throw new ToolError("Esta versão do app não consegue confirmar uma compra em uma fatura específica.");
        if (invoiceMonth < purchaseMonth) throw new ToolError("A fatura é anterior à data da compra. Pergunte a data da compra ou confirme o mês e ano da fatura.");
        if (a.paymentType === "debit") throw new ToolError("Débito não vai para a fatura do cartão. Pergunte se a compra foi no crédito.");
      }

      const [userBanks, cats] = await Promise.all([
        a.bankName || invoiceMonth ? loadBanks(ctx) : Promise.resolve([]),
        loadCategories(ctx),
      ]);
      let bank: UserBank | null;
      if (invoiceMonth) {
        const cards = userBanks.filter(isCard);
        if (cards.length === 0) throw new ToolError("Cadastre um cartão de crédito para lançar nessa fatura.");
        if (!a.bankName && cards.length > 1) {
          throw new ToolError(`Há mais de um cartão. Pergunte ao usuário qual usar: ${cards.map((card) => card.name).join(", ")}.`);
        }
        bank = a.bankName ? findInvoiceCard(cards, a.bankName) : cards[0];
      } else {
        bank = a.bankName ? findBank(userBanks, a.bankName) : null;
      }
      const paymentType: PaymentType | null = bank
        ? invoiceMonth ? "credit" : a.paymentType ?? (isCard(bank) ? "credit" : "debit")
        : null;
      if (paymentType === "credit" && bank && !isCard(bank)) throw new ToolError(`${bank.name} não é um cartão de crédito`);
      const category = categoryOrDefault(cats, a.category);

      const draft: ExpenseDraft = {
        name: a.name,
        valueCents,
        category: category.name,
        categoryLabel: category.label,
        date: occurrenceDate(purchaseMonth, parseInt(day.slice(8, 10), 10)),
        month: a.targetMonth ?? invoiceMonth ?? purchaseMonth,
        ...(!a.targetMonth && !invoiceMonth && !a.date ? { monthSelectable: true } : {}),
        bank: bank?.name ?? null,
        paymentType,
        ...(bank && invoiceMonth ? { invoice: { cardId: bank.id, month: invoiceMonth, requestId: randomUUID() } } : {}),
        installments: n > 1 ? { total: n, amountMode: a.amountMode } : null,
      };
      return {
        saved: false,
        note: "Rascunho criado. Nada foi gravado: o usuário precisa tocar em confirmar no app.",
        draft,
      };
    },
  }),
];

/** Definições no formato de function calling da OpenAI (parâmetros gerados do zod). */
export const TOOL_DEFINITIONS: Tool[] = ASSISTANT_TOOLS.map((t) => {
  const { $schema: _schema, ...parameters } = z.toJSONSchema(t.input, { io: "input" }) as Record<string, unknown>;
  return { type: "function", function: { name: t.name, description: t.description, parameters } };
});

const byName = new Map(ASSISTANT_TOOLS.map((t) => [t.name, t]));

/** `result`: o que volta para o modelo (com os textos em BRL); `raw`: o retorno da ferramenta. */
export type ToolRun = { ok: true; result: unknown; raw: unknown } | { ok: false; error: string };

/**
 * Executa uma ferramenta pelo nome com os argumentos (JSON) vindos do modelo.
 * O usuário vem sempre de `ctx`. Erros de uso viram `{ ok: false, error }`
 * com mensagem em português; erros inesperados viram uma mensagem genérica
 * (sem vazar detalhes) e são registrados sem os dados.
 */
export async function runTool(ctx: ToolContext, name: string, rawArgs: string): Promise<ToolRun> {
  const t = byName.get(name);
  if (!t) return { ok: false, error: `Ferramenta desconhecida: ${name}` };
  let json: unknown;
  try {
    json = rawArgs.trim() ? JSON.parse(rawArgs) : {};
  } catch {
    return { ok: false, error: "Argumentos inválidos (JSON malformado)" };
  }
  const parsed = t.input.safeParse(json);
  if (!parsed.success) {
    return { ok: false, error: `Argumentos inválidos: ${parsed.error.issues.map((i) => `${i.path.join(".") || "args"}: ${i.message}`).join("; ")}` };
  }
  try {
    const raw = await t.run(ctx, parsed.data);
    return { ok: true, result: present(raw), raw };
  } catch (e) {
    if (e instanceof ToolError || e instanceof PurchaseError) return { ok: false, error: e.message };
    console.error(`[assistant] ferramenta ${name} falhou`);
    return { ok: false, error: "Não foi possível consultar esses dados agora" };
  }
}
