import { beforeEach, expect, it, vi } from "vitest";
import { todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

// O LLM nunca é chamado de verdade: o teste só olha o prompt montado no servidor
const prompts: string[] = [];
vi.mock("../../server/_core/llm", () => ({
  invokeLLM: vi.fn(async (params: { messages: { role: string; content: string }[] }) => {
    prompts.push(params.messages[0].content);
    return { choices: [{ message: { content: "ok" } }] };
  }),
}));

const NOW = todayISO().slice(0, 7);

describeDb("assistente usa o orçamento resolvido (padrão ou ajuste do mês)", () => {
  setupTestDb();

  beforeEach(() => {
    prompts.length = 0;
  });

  const chat = (api: ReturnType<typeof callerFor>) =>
    api.assistant.chat({ month: NOW, messages: [{ role: "user", content: "Como estou?" }] });

  it("sem ajuste do mês, o orçamento padrão aparece no contexto", async () => {
    const api = callerFor(await createTestUser());
    await api.budget.updateDefaults({ totalBudgetCents: 300_050 });
    await chat(api);
    expect(prompts[0]).toContain("Orçamento: R$ 3000.50");
  });

  it("o ajuste do mês vence o padrão; sem nenhum, não há linha de orçamento", async () => {
    const api = callerFor(await createTestUser());
    await chat(api);
    expect(prompts[0]).not.toContain("Orçamento:");

    await api.budget.updateDefaults({ totalBudgetCents: 300_000 });
    await api.budget.updateMonth({ month: NOW, totalBudgetCents: 150_000 });
    await chat(api);
    expect(prompts[1]).toContain("Orçamento: R$ 1500.00");
  });
});
