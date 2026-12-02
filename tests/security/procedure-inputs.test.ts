import { describe, expect, it } from "vitest";
import { z } from "zod";
import { appRouter } from "../../server/routers";

/**
 * Regra transversal (docs/PLANO-EVOLUCAO.md 0.7): o dono dos dados vem
 * sempre de ctx.user.id. Nenhuma procedure pode aceitar o id do usuário vindo
 * do app, em nenhum nível do input.
 */

const OWNER_KEYS = /^(userId|user_id|ownerId|owner_id|uid)$/i;

type AnyProcedure = { _def: { inputs?: unknown[]; type?: string } };

function propertyNames(schema: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(schema)) {
    for (const s of schema) propertyNames(s, out);
  } else if (schema && typeof schema === "object") {
    for (const [key, value] of Object.entries(schema)) {
      if (key === "properties" && value && typeof value === "object") {
        for (const name of Object.keys(value)) out.add(name);
      }
      propertyNames(value, out);
    }
  }
  return out;
}

describe("inputs das procedures", () => {
  const procedures = Object.entries(appRouter._def.procedures as unknown as Record<string, AnyProcedure>);

  it("o router expõe as procedures de todas as fases", () => {
    const names = procedures.map(([name]) => name);
    expect(names).toEqual(
      expect.arrayContaining([
        "expense.create",
        "income.upsertRevenue",
        "recurrence.create",
        "card.payInvoice",
        "budget.updateDefaults",
        "goal.contribute",
        "planning.getProjection",
        "simulation.run",
        "assistant.chat",
      ]),
    );
  });

  const inputKeys = (proc: AnyProcedure) =>
    (proc._def.inputs ?? []).flatMap((input) => [
      ...propertyNames(z.toJSONSchema(input as z.ZodType, { io: "input", unrepresentable: "any" })),
    ]);

  it("lê os campos de inputs aninhados (prova de que a verificação enxerga o input)", () => {
    const byName = Object.fromEntries(procedures);
    expect(inputKeys(byName["card.payInvoice"])).toEqual(expect.arrayContaining(["bankId", "amountCents", "clientRequestId"]));
    expect(inputKeys(byName["simulation.run"]).length).toBeGreaterThan(1);
  });

  it("nenhuma procedure aceita o id do usuário vindo do app", () => {
    const offenders = procedures
      .map(([name, proc]) => [name, inputKeys(proc).filter((k) => OWNER_KEYS.test(k))] as const)
      .filter(([, keys]) => keys.length > 0)
      .map(([name, keys]) => `${name}: ${keys.join(", ")}`);
    expect(offenders).toEqual([]);
  });
});
