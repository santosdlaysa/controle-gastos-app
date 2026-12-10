import { beforeEach, describe, expect, it, vi } from "vitest";
import { assistantConfig } from "../../server/_core/env";
import { chatCompletionsUrl, type InvokeParams } from "../../server/_core/llm";
import { invoiceMonthWithoutYear, MAX_TOOL_ROUNDS, runAssistantChat, systemPrompt } from "../../server/assistant/chat";
import { amountToCents, findBank, findInvoiceCard, interestToBps, present, runTool, TOOL_DEFINITIONS, ToolError, type ToolContext } from "../../server/assistant/tools";

// O provedor nunca é chamado de verdade
const invoke = vi.hoisted(() => vi.fn());
vi.mock("../../server/_core/llm", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../server/_core/llm")>()),
  invokeLLM: invoke,
}));

/** Contexto sem banco: qualquer acesso ao db quebra o teste (validação acontece antes). */
const noDb: ToolContext = {
  db: new Proxy({}, { get: () => { throw new Error("db não deveria ser usado"); } }) as ToolContext["db"],
  userId: 1,
  today: "2026-12-02",
};

const config = { ...assistantConfig(), configured: true, apiKey: "k" };

const toolCall = (name: string, args: unknown, id = "c1") => ({
  choices: [{ message: { role: "assistant", content: "", tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }],
});
const answer = (text: string) => ({ choices: [{ message: { role: "assistant", content: text } }] });

describe("ferramentas do assistente: argumentos", () => {
  it("valor em reais aceita vírgula, milhar e número, sem float nos centavos", () => {
    expect(amountToCents("1.500,50")).toBe(150_050);
    expect(amountToCents("R$ 2.000")).toBe(200_000);
    expect(amountToCents(1500.5)).toBe(150_050);
    expect(amountToCents(0.1 + 0.2)).toBe(30);
    for (const bad of ["abc", "0", "-10,00", "1,234", Number.NaN]) expect(() => amountToCents(bad)).toThrow(ToolError);
  });

  it("juros em % viram pontos-base sem float; 0 = sem juros (não é erro)", () => {
    expect(interestToBps(undefined)).toBe(0);
    expect(interestToBps(0)).toBe(0);
    expect(interestToBps("0")).toBe(0);
    expect(interestToBps("0,00")).toBe(0);
    expect(interestToBps("1,99")).toBe(199);
    expect(interestToBps("2,5%")).toBe(250);
    expect(interestToBps(1.99)).toBe(199);
    for (const bad of ["abc", "-1", -1, Number.NaN]) expect(() => interestToBps(bad)).toThrow(ToolError);
  });

  it("todo campo em centavos ganha o texto formatado ao lado", () => {
    expect(present({ a: { totalCents: 150_050, n: 2 }, list: [{ xCents: -990 }], nullCents: null })).toEqual({
      a: { totalCents: 150_050, totalBRL: "R$ 1.500,50", n: 2 },
      list: [{ xCents: -990, xBRL: "-R$ 9,90" }],
      nullCents: null,
    });
  });

  it("conta pelo nome sem acento/caixa; ambígua ou inexistente vira erro com as cadastradas", () => {
    const banks = [{ name: "Itaú" }, { name: "Nubank Crédito" }, { name: "Nubank Conta" }];
    expect(findBank(banks, "itau").name).toBe("Itaú");
    expect(findBank(banks, "nubank credito").name).toBe("Nubank Crédito");
    expect(() => findBank(banks, "nubank")).toThrow(/Contas: Itaú, Nubank Crédito, Nubank Conta/);
    expect(() => findBank([], "Inter")).toThrow(/Nenhuma conta cadastrada/);
  });

  it("fatura do Banco do Brasil reconhece BB, Ourocard e erro de digitação", () => {
    const nubank = { name: "Nubank" };
    const ourocard = { name: "Ourocard Visa" };
    const bb = { name: "BB Platinum" };
    expect(findInvoiceCard([nubank, ourocard], "bacno do brasil")).toBe(ourocard);
    expect(findInvoiceCard([nubank, bb], "Cartão do Banco do Brasil")).toBe(bb);
    expect(findInvoiceCard([{ name: "Banco do Brasil" }], "BB").name).toBe("Banco do Brasil");
    expect(() => findInvoiceCard([nubank], "Banco do Brasil")).toThrow(/não encontrado/);
    expect(() => findInvoiceCard([nubank, ourocard, bb], "Banco do Brasil")).toThrow(/Pergunte qual usar: Ourocard Visa, BB Platinum/);
    expect(findInvoiceCard([nubank, ourocard, bb], "BB Platinum")).toBe(bb);
  });

  it("mês sem ano usa a próxima fatura e preserva pedidos com ano explícito ou relativos", () => {
    const today = "2026-12-10";
    expect(invoiceMonthWithoutYear("Compra na fatura do Banco do Brasil em janeiro", today)).toBe("2027-01");
    expect(invoiceMonthWithoutYear("Compra na fatura de dezembro", today)).toBe("2026-12");
    expect(invoiceMonthWithoutYear("Compra na fatura de janeiro de 2026", today)).toBeUndefined();
    expect(invoiceMonthWithoutYear("Compra na fatura de janeiro do ano passado", today)).toBeUndefined();
    expect(invoiceMonthWithoutYear("Compra na fatura de janeiro ou fevereiro", today)).toBeUndefined();
  });

  it("definições: nomes únicos, parâmetros objeto e nenhuma pede userId", () => {
    const names = TOOL_DEFINITIONS.map((t) => t.function.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(
      expect.arrayContaining([
        "get_month_summary",
        "get_projection",
        "get_alerts",
        "get_budget_status",
        "list_expenses",
        "get_card_invoices",
        "get_debts",
        "get_goals",
        "simulate_purchase",
        "propose_expense",
      ]),
    );
    for (const t of TOOL_DEFINITIONS) {
      expect(t.function.parameters?.type).toBe("object");
      expect(JSON.stringify(t.function.parameters)).not.toMatch(/userId/i);
    }
  });

  it("argumentos inválidos, JSON malformado e ferramenta desconhecida voltam como erro sem tocar no banco", async () => {
    await expect(runTool(noDb, "get_projection", JSON.stringify({ months: 99 }))).resolves.toMatchObject({ ok: false, error: expect.stringMatching(/^Argumentos inválidos: months/) });
    await expect(runTool(noDb, "get_month_summary", JSON.stringify({ month: "2026-13" }))).resolves.toMatchObject({ ok: false });
    await expect(runTool(noDb, "list_expenses", JSON.stringify({ limit: 500 }))).resolves.toMatchObject({ ok: false });
    await expect(runTool(noDb, "propose_expense", JSON.stringify({ name: "x", amount: "1", date: "02/12/2026" }))).resolves.toMatchObject({ ok: false });
    await expect(runTool(noDb, "get_goals", "{oops")).resolves.toEqual({ ok: false, error: "Argumentos inválidos (JSON malformado)" });
    await expect(runTool(noDb, "drop_tables", "{}")).resolves.toEqual({ ok: false, error: "Ferramenta desconhecida: drop_tables" });
  });

  it("mês muito à frente no resumo é recusado antes de ler o banco", async () => {
    await expect(runTool(noDb, "get_month_summary", JSON.stringify({ month: "2030-01" }))).resolves.toEqual({ ok: false, error: "Escolha um mês até 34 meses à frente" });
  });
});

describe("provedor configurável", () => {
  it("endpoint de chat a partir da base, da base com versão ou do endpoint completo", () => {
    expect(chatCompletionsUrl("https://api.openai.com")).toBe("https://api.openai.com/v1/chat/completions");
    expect(chatCompletionsUrl("https://api.openai.com/")).toBe("https://api.openai.com/v1/chat/completions");
    expect(chatCompletionsUrl("https://openrouter.ai/api/v1")).toBe("https://openrouter.ai/api/v1/chat/completions");
    expect(chatCompletionsUrl("https://generativelanguage.googleapis.com/v1beta/openai")).toBe(
      "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    );
    expect(chatCompletionsUrl("http://localhost:11434/v1/chat/completions")).toBe("http://localhost:11434/v1/chat/completions");
  });

  it("ASSISTANT_* ou BUILT_IN_FORGE_* como conjunto (chave e endereço do mesmo provedor); sem chave fica indisponível", () => {
    const keys = ["ASSISTANT_API_URL", "ASSISTANT_API_KEY", "ASSISTANT_MODEL", "ASSISTANT_MAX_TOKENS", "ASSISTANT_SEND_THINKING", "BUILT_IN_FORGE_API_URL", "BUILT_IN_FORGE_API_KEY", "BUILT_IN_FORGE_MODEL"];
    const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
    try {
      for (const k of keys) delete process.env[k];
      expect(assistantConfig()).toMatchObject({ configured: false, model: "gpt-4o-mini", maxTokens: 1024, sendThinking: false });

      process.env.BUILT_IN_FORGE_API_KEY = "forge";
      process.env.BUILT_IN_FORGE_MODEL = "m-forge";
      expect(assistantConfig()).toMatchObject({ configured: true, apiKey: "forge", apiUrl: "https://forge.manus.im", model: "m-forge" });
      process.env.BUILT_IN_FORGE_API_URL = "https://forge.example";
      // ASSISTANT_API_URL sem ASSISTANT_API_KEY não leva a chave do Forge para outro host
      process.env.ASSISTANT_API_URL = "https://outro.example";
      expect(assistantConfig()).toMatchObject({ apiKey: "forge", apiUrl: "https://forge.example" });

      // Chave própria: nunca vai para o endereço do Forge
      delete process.env.ASSISTANT_API_URL;
      process.env.ASSISTANT_API_KEY = "own";
      expect(assistantConfig()).toMatchObject({ apiKey: "own", apiUrl: "https://api.openai.com", model: "gpt-4o-mini" });
      process.env.ASSISTANT_API_URL = "https://openrouter.ai/api/v1";
      process.env.ASSISTANT_MODEL = "m-own";
      process.env.ASSISTANT_MAX_TOKENS = "abc";
      expect(assistantConfig()).toMatchObject({ apiKey: "own", apiUrl: "https://openrouter.ai/api/v1", model: "m-own", maxTokens: 1024 });

      // Chave só com espaços conta como ausente
      process.env.ASSISTANT_API_KEY = "   ";
      expect(assistantConfig()).toMatchObject({ apiKey: "forge", apiUrl: "https://forge.example" });
    } finally {
      for (const k of keys) {
        if (saved[k] == null) delete process.env[k];
        else process.env[k] = saved[k];
      }
    }
  });
});

describe("conversa (LLM mockado)", () => {
  beforeEach(() => invoke.mockReset());

  it("prompt de sistema em português com a data e as regras de não inventar valores nem gravar", () => {
    const p = systemPrompt("2026-12-02", "2027-01");
    expect(p).toContain("Hoje é 02/12/2026");
    expect(p).toContain("jan/2027");
    expect(p).toMatch(/Nunca invente/);
    expect(p).toMatch(/Você não altera dados/);
    expect(p).toMatch(/português do Brasil/);
  });

  it("sem ferramentas: devolve o texto e manda as ferramentas e as opções do provedor", async () => {
    invoke.mockResolvedValueOnce(answer("  Olá!  "));
    const r = await runAssistantChat(noDb, [{ role: "user", content: "Oi" }], { config });
    expect(r).toEqual({ message: "Olá!", suggestedAction: null });
    const [params, opts] = invoke.mock.calls[0] as [InvokeParams, Record<string, unknown>];
    expect(params.messages[0].role).toBe("system");
    expect(params.messages.at(-1)).toEqual({ role: "user", content: "Oi" });
    expect(params.tools).toBe(TOOL_DEFINITIONS);
    expect(opts).toMatchObject({ apiKey: "k", model: config.model, maxTokens: config.maxTokens });
  });

  it("erro da ferramenta volta para o modelo como role 'tool' com o mesmo id", async () => {
    invoke.mockResolvedValueOnce(toolCall("get_projection", { months: 0 }, "abc")).mockResolvedValueOnce(answer("Não consegui."));
    await runAssistantChat(noDb, [{ role: "user", content: "Projeção" }], { config });
    const second = (invoke.mock.calls[1] as [InvokeParams])[0].messages;
    expect(second.at(-2)).toMatchObject({ role: "assistant", tool_calls: [{ id: "abc" }] });
    expect(second.at(-1)).toMatchObject({ role: "tool", tool_call_id: "abc" });
    expect(JSON.parse(second.at(-1)!.content as string).error).toMatch(/^Argumentos inválidos/);
  });

  it(`para depois de ${MAX_TOOL_ROUNDS} rodadas de ferramentas`, async () => {
    invoke.mockResolvedValue(toolCall("nao_existe", {}));
    const r = await runAssistantChat(noDb, [{ role: "user", content: "?" }], { config });
    expect(invoke).toHaveBeenCalledTimes(MAX_TOOL_ROUNDS);
    expect(r.message).toMatch(/Não consegui concluir/);
    expect(r.suggestedAction).toBeNull();
  });

  it("resposta vazia vira mensagem amigável", async () => {
    invoke.mockResolvedValueOnce(answer(""));
    expect((await runAssistantChat(noDb, [{ role: "user", content: "?" }], { config })).message).toMatch(/Não consegui gerar/);
  });
});
