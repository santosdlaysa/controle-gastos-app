import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { User } from "../../drizzle/schema";
import type { InvokeParams } from "../../server/_core/llm";
import { addMonths, todayISO } from "../../shared/competence";
import { callerFor, countAll, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";
import { resetRateLimits } from "../../server/_core/rate-limit";
import { CHAT_PER_MINUTE } from "../../server/assistant-router";
import { runTool, type ToolContext } from "../../server/assistant/tools";
import { getDb } from "../../server/db";

// O provedor nunca é chamado de verdade: cada teste programa as respostas
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../server/_core/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../server/_core/llm")>()),
  invokeLLM: invoke,
}));

const TODAY = todayISO();
const NOW = TODAY.slice(0, 7);

const toolCalls = (...calls: { name: string; args: unknown }[]) => ({
  choices: [
    {
      message: {
        role: "assistant",
        content: "",
        tool_calls: calls.map((c, i) => ({ id: `call-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })),
      },
    },
  ],
});
const answer = (text: string) => ({ choices: [{ message: { role: "assistant", content: text } }] });

/** Resultados das ferramentas (role 'tool') que o servidor mandou ao modelo na chamada `n`. */
function toolResults(n: number): Record<string, unknown>[] {
  const params = invoke.mock.calls[n][0] as InvokeParams;
  return params.messages.filter((m) => m.role === "tool").map((m) => JSON.parse(m.content as string));
}

describeDb("assistente financeiro (ferramentas e chat)", () => {
  setupTestDb();

  let a: User;
  let b: User;
  let ctxA: ToolContext;
  let ctxB: ToolContext;
  const run = async (ctx: ToolContext, name: string, args: unknown = {}) => {
    const r = await runTool(ctx, name, JSON.stringify(args));
    if (!r.ok) throw new Error(r.error);
    return r.result as Record<string, any>;
  };

  beforeAll(async () => {
    process.env.ASSISTANT_API_KEY = "test-key";
    const db = (await getDb())!;
    a = await createTestUser();
    b = await createTestUser();
    ctxA = { db, userId: a.id, today: TODAY };
    ctxB = { db, userId: b.id, today: TODAY };

    const apiA = callerFor(a);
    await apiA.category.getAll();
    await apiA.bank.create({ name: "Itaú", debitBalance: 1000 });
    await apiA.bank.create({ name: "Nubank", isCredit: true, creditLimit: 5000, closingDay: 5, dueDay: 15 });
    await apiA.expense.create({ name: "Mercado", category: "alimentacao", value: 100.5, date: `${TODAY}T12:00:00.000Z`, month: NOW, bank: "Itaú", paymentType: "debit" });
    await apiA.expense.create({ name: "Uber", category: "transporte", value: 30, date: `${TODAY}T12:00:00.000Z`, month: NOW });
    await apiA.expense.create({
      name: "Celular", category: "outro", value: 1200, date: `${TODAY}T12:00:00.000Z`, month: NOW, bank: "Nubank", paymentType: "credit",
      installments: { total: 12, amountMode: "total" },
    });
    await apiA.budget.updateDefaults({ totalBudgetCents: 300_050 });
    await apiA.goal.upsert({ name: "Viagem", targetAmountCents: 500_000, initialAmountCents: 20_000 });

    const apiB = callerFor(b);
    await apiB.bank.create({ name: "Inter", debitBalance: 9999 });
    await apiB.bank.create({ name: "Cartão B", isCredit: true, creditLimit: 800 });
    await apiB.expense.create({ name: "Segredo de B", category: "lazer", value: 777, date: `${TODAY}T12:00:00.000Z`, month: NOW, bank: "Inter", paymentType: "debit" });
    await apiB.goal.upsert({ name: "Meta de B", targetAmountCents: 100_000 });
  });

  afterAll(() => {
    delete process.env.ASSISTANT_API_KEY;
  });

  beforeEach(() => {
    invoke.mockReset();
    resetRateLimits();
  });

  // ─── Ferramentas: valores do serviço financeiro, só do usuário ───────────────

  it("resumo do mês: saldo real e despesas de A com os textos em BRL", async () => {
    const s = await run(ctxA, "get_month_summary");
    expect(s.realBalanceCents).toBe(89_950); // 1.000,00 − 100,50 (débito desconta na criação)
    expect(s.realBalanceBRL).toBe("R$ 899,50");
    expect(s.expenses.count).toBe(3);
    expect(s.expenses.totalCents).toBe(10_050 + 3_000 + 10_000);
    expect(s.budget.totalBudgetCents).toBe(300_050);
    expect(s.cards.creditLimitCents).toBe(500_000);
  });

  it("despesas por categoria com rótulos e filtros por categoria e conta", async () => {
    const all = await run(ctxA, "list_expenses", { month: NOW });
    expect(all.totalCents).toBe(23_050);
    expect(all.byCategory).toEqual([
      { category: "Alimentação", totalCents: 10_050, count: 1, totalBRL: "R$ 100,50" },
      { category: "Outro", totalCents: 10_000, count: 1, totalBRL: "R$ 100,00" },
      { category: "Transporte", totalCents: 3_000, count: 1, totalBRL: "R$ 30,00" },
    ]);
    expect(all.items.map((i: { name: string }) => i.name)).toEqual(["Mercado", "Celular", "Uber"]);
    expect(all.items[1].installment).toBe("1/12");

    const food = await run(ctxA, "list_expenses", { category: "alimentação" });
    expect(food).toMatchObject({ count: 1, totalCents: 10_050, filters: { category: "Alimentação" } });
    const itau = await run(ctxA, "list_expenses", { bankName: "itau", limit: 1 });
    expect(itau).toMatchObject({ count: 1, totalCents: 10_050, filters: { bank: "Itaú" }, truncated: false });
  });

  it("orçamento resolvido (padrão) e limite seguro vêm do serviço", async () => {
    const st = await run(ctxA, "get_budget_status");
    expect(st).toMatchObject({ month: NOW, totalBudgetCents: 300_050, totalBudgetBRL: "R$ 3.000,50", totalSource: "default" });
    expect(typeof st.safeToSpendCents).toBe("number");
    expect(st.cash).toBeUndefined();
  });

  it("faturas, dívidas, metas, projeção e alertas", async () => {
    const inv = await run(ctxA, "get_card_invoices");
    expect(inv.cards).toHaveLength(1);
    expect(inv.cards[0]).toMatchObject({ name: "Nubank", creditLimitCents: 500_000, availableLimitCents: 500_000 - 120_000 });
    expect(inv.cards[0].invoices).toHaveLength(3);
    const invoiceSum = inv.cards[0].invoices.reduce((s: number, i: { totalCents: number }) => s + i.totalCents, 0);
    expect(invoiceSum).toBeGreaterThanOrEqual(10_000);

    const debts = await run(ctxA, "get_debts");
    expect(debts.installments).toHaveLength(1);
    expect(debts.installments[0]).toMatchObject({ name: "Celular", total: 12, installmentCents: 10_000, remainingCents: 120_000 });
    expect(debts.installments[0].groupId).toBeUndefined();

    const goals = await run(ctxA, "get_goals");
    expect(goals.goals).toEqual([expect.objectContaining({ name: "Viagem", targetCents: 500_000, savedCents: 20_000, remainingCents: 480_000, percent: 4 })]);
    expect(goals.reservedCents).toBe(20_000);

    const proj = await run(ctxA, "get_projection", { months: 3 });
    expect(proj.months).toHaveLength(3);
    expect(proj.months[0].month).toBe(NOW);
    expect(proj.realBalanceCents).toBe(89_950);

    expect(Array.isArray(await run(ctxA, "get_alerts"))).toBe(true);
  });

  it("isolamento: userId vindo do modelo é ignorado e contas de outro usuário não existem", async () => {
    const asA = await run(ctxA, "list_expenses", { month: NOW, userId: b.id });
    expect(asA.items.map((i: { name: string }) => i.name)).not.toContain("Segredo de B");
    expect(JSON.stringify(await run(ctxA, "get_goals", { userId: b.id }))).not.toContain("Meta de B");

    const r = await runTool(ctxA, "get_card_invoices", JSON.stringify({ bankName: "Cartão B" }));
    expect(r).toEqual({ ok: false, error: 'Cartão "Cartão B" não encontrado. Cartões: Nubank.' });
    expect((await runTool(ctxA, "simulate_purchase", JSON.stringify({ amount: 10, bankName: "Inter" }))).ok).toBe(false);

    const s = await run(ctxB, "get_month_summary");
    expect(s.realBalanceCents).toBe(999_900 - 77_700);
    expect(s.expenses.count).toBe(1);
  });

  it("simulação e rascunho de despesa não gravam nada", async () => {
    const before = await countAll();
    const sim = await run(ctxA, "simulate_purchase", { amount: "1.500,50", installments: 10, bankName: "nubank", description: "TV" });
    expect(sim.purchase).toMatchObject({ totalCents: 150_050, installments: 10, bank: "Nubank", paymentType: "credit", totalBRL: "R$ 1.500,50" });
    expect(["ok", "tight", "negative"]).toContain(sim.verdict);
    expect(sim.verdictText).toBeTruthy();

    const juros = await run(ctxA, "simulate_purchase", { amount: 1000, installments: 3, interestPercent: "1,99" });
    expect(juros.purchase.interestCents).toBeGreaterThan(0);
    expect(juros.purchase.bank).toBeNull();
    // Modelos costumam mandar juros 0 explicitamente: é "sem juros", não erro
    const semJuros = await run(ctxA, "simulate_purchase", { amount: 1000, installments: 3, interestPercent: 0 });
    expect(semJuros.purchase).toMatchObject({ totalCents: 100_000, interestCents: 0 });

    const draft = await run(ctxA, "propose_expense", { name: "Padaria", amount: "12,50", category: "Alimentação", bankName: "Itaú" });
    expect(draft.saved).toBe(false);
    expect(draft.draft).toMatchObject({ name: "Padaria", valueCents: 1_250, category: "alimentacao", bank: "Itaú", paymentType: "debit", month: NOW, installments: null });
    expect(draft.draft.date).toBe(`${TODAY}T12:00:00.000Z`);

    const bad = await runTool(ctxA, "propose_expense", JSON.stringify({ name: "X", amount: 10, category: "Inexistente" }));
    expect(bad).toMatchObject({ ok: false, error: expect.stringMatching(/^Categoria "Inexistente" não existe/) });

    expect(await countAll()).toEqual(before);
  });

  // ─── Chat pelo router (LLM mockado) ──────────────────────────────────────────

  it("chat: o modelo pede ferramentas, recebe só dados de A e responde", async () => {
    invoke
      .mockResolvedValueOnce(toolCalls({ name: "get_month_summary", args: {} }, { name: "list_expenses", args: { userId: b.id } }))
      .mockResolvedValueOnce(answer("Seu saldo é R$ 899,50."));
    const before = await countAll();

    const r = await callerFor(a).assistant.chat({ month: NOW, messages: [{ role: "user", content: "Como estou?" }] });
    expect(r).toEqual({ message: "Seu saldo é R$ 899,50.", suggestedAction: null });
    expect(invoke).toHaveBeenCalledTimes(2);
    const [summary, list] = toolResults(1);
    expect(summary.realBalanceBRL).toBe("R$ 899,50");
    expect(JSON.stringify(list)).not.toContain("Segredo de B");
    expect(await countAll()).toEqual(before);
  });

  it("chat: pedido de lançamento volta como sugestão; nada é gravado até o usuário confirmar", async () => {
    invoke
      .mockResolvedValueOnce(toolCalls({ name: "propose_expense", args: { name: "Farmácia", amount: "45,90", category: "saude", installments: 1 } }))
      .mockResolvedValueOnce(answer("Preparei a despesa; confirme no botão abaixo."));
    const before = await countAll();

    const api = callerFor(a);
    const r = await api.assistant.chat({ messages: [{ role: "user", content: "Lança 45,90 de farmácia" }] });
    expect(r.suggestedAction).toEqual({
      type: "create_expense",
      draft: expect.objectContaining({ name: "Farmácia", valueCents: 4_590, category: "saude", categoryLabel: "Saúde", bank: null, paymentType: null, month: NOW, monthSelectable: true }),
    });
    expect(await countAll()).toEqual(before);

    // A confirmação do app usa a procedure normal
    const d = r.suggestedAction!.draft;
    await api.expense.create({ name: d.name, category: d.category, value: d.valueCents / 100, date: d.date, month: d.month });
    const after = await run(ctxA, "list_expenses", { category: "saude" });
    expect(after).toMatchObject({ count: 1, totalCents: 4_590 });
  });

  it.each([
    ["este mês", NOW],
    ["próximo mês", addMonths(NOW, 1)],
  ])("chat: o rascunho de %s usa a competência escolhida com a data da compra intacta", async (label, targetMonth) => {
    const api = callerFor(await createTestUser());
    invoke
      .mockResolvedValueOnce(toolCalls({ name: "propose_expense", args: { name: "Farmácia", amount: "45,90", date: TODAY, targetMonth } }))
      .mockResolvedValueOnce(answer("Confira o rascunho antes de lançar."));

    const { suggestedAction } = await api.assistant.chat({ messages: [{ role: "user", content: `Lança 45,90 da compra de hoje na farmácia para ${label}` }] });
    const draft = suggestedAction!.draft;
    expect(draft).toMatchObject({ month: targetMonth, date: `${TODAY}T12:00:00.000Z` });
    expect(draft.monthSelectable).toBeUndefined();
    await api.expense.create({ name: draft.name, category: draft.category, value: draft.valueCents / 100, date: draft.date, month: draft.month });
    expect(await api.expense.getByMonth({ month: targetMonth })).toMatchObject([{ name: "Farmácia", date: draft.date }]);
    expect(await api.expense.getByMonth({ month: targetMonth === NOW ? addMonths(NOW, 1) : NOW })).toHaveLength(0);
  });

  it("chat: confirmação lança as parcelas nas faturas escolhidas e mantém a data da compra", async () => {
    const api = callerFor(await createTestUser());
    const card = await api.bank.create({ name: "Cartão de teste", isCredit: true, closingDay: 25, dueDay: 28 });
    const messages = [{ role: "user" as const, content: "Lance a TV que comprei em 10/12/2026 na fatura de janeiro de 2027, em 2x de R$ 232,90." }];
    invoke
      .mockResolvedValueOnce(toolCalls({ name: "propose_expense", args: {
        name: "TV", amount: "232,90", installments: 2, amountMode: "perInstallment", date: "2026-12-10", invoiceMonth: "2027-01",
      } }))
      .mockResolvedValueOnce(answer("Confira o rascunho antes de lançar."));

    const before = await countAll();
    const { message, suggestedAction } = await api.assistant.chat({ messages, supportsInvoiceDraft: true });
    const draft = suggestedAction!.draft;
    expect(draft).toMatchObject({ bank: card.name, paymentType: "credit", date: "2026-12-10T12:00:00.000Z", month: "2027-01", invoice: { cardId: card.id, month: "2027-01" } });
    expect(draft.monthSelectable).toBeUndefined();
    expect(message).toContain("lista de despesas de jan/2027");
    expect(await countAll()).toEqual(before);

    const input = {
      name: draft.name,
      category: draft.category,
      value: draft.valueCents / 100,
      date: draft.date,
      month: draft.month,
      bank: draft.bank!,
      paymentType: "credit" as const,
      clientId: `assistant:${draft.invoice!.requestId}`,
      invoice: { cardId: draft.invoice!.cardId, month: draft.invoice!.month },
      installments: { ...draft.installments!, current: 1 },
    };
    await expect(api.expense.create(input)).resolves.toMatchObject({ installmentsCreated: 1, duplicate: false });
    await expect(api.expense.create(input)).resolves.toMatchObject({ duplicate: true });

    const december = await api.card.getInvoice({ bankId: card.id, competence: "2026-12" });
    const january = await api.card.getInvoice({ bankId: card.id, competence: "2027-01" });
    const february = await api.card.getInvoice({ bankId: card.id, competence: "2027-02" });
    expect(december.items).toHaveLength(0);
    expect(january.items).toMatchObject([{ name: "TV", date: "2026-12-10T12:00:00.000Z", value: "232.90", installmentNumber: 1 }]);
    expect(february.items).toMatchObject([{ name: "TV", value: "232.90", installmentNumber: 2 }]);
    expect(await api.expense.getByMonth({ month: "2026-12" })).toHaveLength(0);
    expect(await api.expense.getByMonth({ month: "2027-01" })).toMatchObject([{ name: "TV", date: draft.date, invoiceMonth: "2027-01" }]);
    expect(await api.expense.getByMonth({ month: "2027-02" })).toMatchObject([{ name: "TV", invoiceMonth: "2027-02" }]);
    await expect(callerFor(b).expense.create(input)).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("chat: sem chave configurada, erro amigável e o provedor não é chamado", async () => {
    delete process.env.ASSISTANT_API_KEY;
    try {
      expect(await callerFor(a).assistant.status()).toEqual({ available: false });
      await expect(callerFor(a).assistant.chat({ messages: [{ role: "user", content: "Oi" }] })).rejects.toMatchObject({
        code: "PRECONDITION_FAILED",
        message: expect.stringMatching(/^Assistente indisponível no momento/),
      });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      process.env.ASSISTANT_API_KEY = "test-key";
    }
    expect(await callerFor(a).assistant.status()).toEqual({ available: true });
  });

  it("chat: limite de mensagens por usuário por minuto (outro usuário não é afetado)", async () => {
    invoke.mockResolvedValue(answer("ok"));
    const api = callerFor(a);
    for (let i = 0; i < CHAT_PER_MINUTE; i++) await api.assistant.chat({ messages: [{ role: "user", content: `oi ${i}` }] });
    await expect(api.assistant.chat({ messages: [{ role: "user", content: "mais uma" }] })).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });
    await expect(callerFor(b).assistant.chat({ messages: [{ role: "user", content: "oi" }] })).resolves.toMatchObject({ message: "ok" });
    expect(invoke).toHaveBeenCalledTimes(CHAT_PER_MINUTE + 1);
  });

  it("chat: valida o histórico e esconde o erro do provedor", async () => {
    const api = callerFor(a);
    await expect(api.assistant.chat({ messages: [] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.assistant.chat({ messages: [{ role: "assistant", content: "oi" }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.assistant.chat({ messages: [{ role: "user", content: "x".repeat(8_001) }] })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    const many = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 ? ("assistant" as const) : ("user" as const), content: "oi" }));
    await expect(api.assistant.chat({ messages: many })).rejects.toMatchObject({ code: "BAD_REQUEST" });

    invoke.mockRejectedValueOnce(new Error("LLM invoke failed: 401 Unauthorized – conteúdo"));
    await expect(api.assistant.chat({ messages: [{ role: "user", content: "oi" }] })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: "O assistente não respondeu agora. Tente novamente em instantes.",
    });
  });

  it("mês seguinte no resumo usa a projeção (sem lançar recorrências)", async () => {
    await callerFor(a).recurrence.create({ name: "Academia", category: "saude", amountCents: 9_000, startMonth: NOW });
    const before = await countAll();
    const s = await run(ctxA, "get_month_summary", { month: addMonths(NOW, 1) });
    expect(s.period).toBe("future");
    expect(s.forecast).not.toBeNull();
    expect(await countAll()).toEqual(before);
  });
});
