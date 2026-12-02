import { describe, expect, it } from "vitest";
import { budgetFormPayload } from "../../lib/budget-form";

const CATS = ["alimentacao", "lazer", "saude"];

describe("budgetFormPayload (Configurações → orçamento)", () => {
  it("sem nada editado não envia nenhum campo (não apaga o que está salvo)", () => {
    expect(budgetFormPayload({}, CATS)).toEqual({
      invalid: false,
      totalBudgetCents: undefined,
      variableBudgetCents: undefined,
      safetyMarginCents: undefined,
      categories: [],
    });
  });

  it("envia só os campos editados e aceita vírgula e milhar", () => {
    const p = budgetFormPayload({ variable: "1.500,50", "cat:lazer": "300" }, CATS);
    expect(p).toEqual({
      invalid: false,
      totalBudgetCents: undefined,
      variableBudgetCents: 150_050,
      safetyMarginCents: undefined,
      categories: [{ category: "lazer", amountCents: 30_000 }],
    });
  });

  it("campo apagado vira null (remove o limite / volta ao padrão); margem vazia vira 0", () => {
    const p = budgetFormPayload({ total: "  ", margin: "", "cat:saude": "" }, CATS);
    expect(p.totalBudgetCents).toBeNull();
    expect(p.safetyMarginCents).toBe(0);
    expect(p.categories).toEqual([{ category: "saude", amountCents: null }]);
    expect(p.invalid).toBe(false);
  });

  it("texto inválido ou negativo marca o formulário como inválido", () => {
    expect(budgetFormPayload({ total: "abc" }, CATS).invalid).toBe(true);
    expect(budgetFormPayload({ "cat:lazer": "-10" }, CATS).invalid).toBe(true);
    expect(budgetFormPayload({ margin: "1,234" }, CATS).invalid).toBe(true);
  });

  it("ignora edição de categoria que não existe mais", () => {
    expect(budgetFormPayload({ "cat:apagada": "10" }, CATS).categories).toEqual([]);
  });
});
