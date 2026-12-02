import { parseBRLCents } from "@/shared/money";

/**
 * Formulário de orçamento (Configurações) → payload de budget.updateDefaults /
 * budget.updateMonth. Só vão os campos que o usuário mexeu (`edits`): os
 * outros ficam como estão no servidor, mesmo que a tela ainda não tenha os
 * valores salvos. Campo vazio = null (sem limite no padrão; no ajuste, volta
 * ao padrão). Aceita "1.500,50"; texto inválido ou negativo = inválido.
 * Chaves: "total", "variable", "margin" e "cat:<categoria>".
 */
export type BudgetFormPayload = {
  invalid: boolean;
  totalBudgetCents?: number | null;
  variableBudgetCents?: number | null;
  /** Margem vazia = 0 (não há "sem margem" diferente de zero). */
  safetyMarginCents?: number;
  categories: { category: string; amountCents: number | null }[];
};

export function budgetFormPayload(edits: Readonly<Record<string, string>>, categoryNames: readonly string[]): BudgetFormPayload {
  let invalid = false;
  const read = (key: string): number | null | undefined => {
    if (!(key in edits)) return undefined;
    const text = edits[key].trim();
    if (!text) return null;
    const cents = parseBRLCents(text);
    if (cents == null || cents < 0) {
      invalid = true;
      return null;
    }
    return cents;
  };

  const totalBudgetCents = read("total");
  const variableBudgetCents = read("variable");
  const margin = read("margin");
  const categories = categoryNames
    .filter((name) => `cat:${name}` in edits)
    .map((name) => ({ category: name, amountCents: read(`cat:${name}`) ?? null }));

  return {
    invalid,
    totalBudgetCents,
    variableBudgetCents,
    safetyMarginCents: margin === undefined ? undefined : (margin ?? 0),
    categories,
  };
}
