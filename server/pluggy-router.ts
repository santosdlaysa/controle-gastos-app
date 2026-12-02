import { z } from "zod";
import { router, protectedProcedure } from "./_core/trpc";
import { toDecimal } from "../shared/money";
import { TRPCError } from "@trpc/server";
import { createConnectToken, getAccounts, getItemOwner, getTransactions } from "./pluggy";
import { bulkCreateExpenses } from "./expense-db";
import type { PluggySyncedExpense } from "../types/pluggy";

const PLUGGY_CATEGORY_MAP: Record<string, string> = {
  "food and groceries": "alimentacao",
  food: "alimentacao",
  groceries: "alimentacao",
  restaurants: "alimentacao",
  "eating out": "alimentacao",
  transportation: "transporte",
  transport: "transporte",
  travel: "transporte",
  gas: "transporte",
  health: "saude",
  "health and fitness": "saude",
  pharmacy: "saude",
  education: "educacao",
  entertainment: "lazer",
  recreation: "lazer",
  streaming: "lazer",
  housing: "moradia",
  rent: "moradia",
  utilities: "moradia",
  home: "moradia",
  alimentação: "alimentacao",
  supermercado: "alimentacao",
  restaurante: "alimentacao",
  transporte: "transporte",
  saúde: "saude",
  educação: "educacao",
  lazer: "lazer",
  moradia: "moradia",
};

type ExpenseCategory =
  | "transporte"
  | "alimentacao"
  | "moradia"
  | "saude"
  | "educacao"
  | "lazer"
  | "outro";

function mapPluggyCategory(pluggyCategory: string | null): ExpenseCategory {
  if (!pluggyCategory) return "outro";
  const lower = pluggyCategory.toLowerCase().trim();
  if (PLUGGY_CATEGORY_MAP[lower]) return PLUGGY_CATEGORY_MAP[lower] as ExpenseCategory;
  for (const [key, category] of Object.entries(PLUGGY_CATEGORY_MAP)) {
    if (lower.includes(key)) return category as ExpenseCategory;
  }
  return "outro";
}

/**
 * Garante que o item Pluggy pertence ao usuário logado. A posse é o
 * clientUserId gravado no item quando o connect token foi criado por este
 * servidor. Limite: itens criados antes dessa marcação (sem clientUserId) são
 * recusados, pois não há como provar a quem pertencem; o usuário precisa
 * reconectar o banco.
 */
async function assertItemOwnership(itemId: string, userId: number) {
  const owner = await getItemOwner(itemId);
  if (owner !== String(userId)) {
    throw new TRPCError({ code: "FORBIDDEN", message: "Conexão bancária não pertence a este usuário" });
  }
}

export const pluggyRouter = router({
  createConnectToken: protectedProcedure
    .input(z.object({ itemId: z.string().optional() }))
    .mutation(async ({ ctx, input }) => {
      if (input.itemId) await assertItemOwnership(input.itemId, ctx.user.id);
      const accessToken = await createConnectToken(String(ctx.user.id), input.itemId);
      return { accessToken };
    }),

  syncTransactions: protectedProcedure
    .input(
      z.object({
        itemId: z.string(),
        from: z.string(),
        to: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertItemOwnership(input.itemId, ctx.user.id);
      const accounts = await getAccounts(input.itemId);
      const allExpenses: PluggySyncedExpense[] = [];

      for (const account of accounts) {
        const transactions = await getTransactions(account.id, input.from, input.to);
        const debits = transactions
          .filter((t) => t.type === "DEBIT" && t.amount > 0)
          .map((t) => ({
            pluggyId: t.id,
            description: t.merchant?.name || t.description,
            amount: t.amount,
            date: t.date,
            pluggyCategory: t.category,
          }));
        allExpenses.push(...debits);
      }

      return {
        expenses: allExpenses,
        totalFetched: allExpenses.length,
      };
    }),

  syncAndSave: protectedProcedure
    .input(
      z.object({
        itemId: z.string(),
        from: z.string(),
        to: z.string(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      await assertItemOwnership(input.itemId, ctx.user.id);
      const accounts = await getAccounts(input.itemId);
      const toInsert: Parameters<typeof bulkCreateExpenses>[0] = [];

      for (const account of accounts) {
        const transactions = await getTransactions(account.id, input.from, input.to);
        for (const t of transactions) {
          if (t.type !== "DEBIT" || t.amount <= 0) continue;

          const date = new Date(t.date);
          const month = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
          const category = mapPluggyCategory(t.category);

          toInsert.push({
            userId: ctx.user.id,
            clientId: `pluggy_${t.id}`,
            name: t.merchant?.name || t.description,
            category,
            value: toDecimal(Math.abs(t.amount)),
            date: t.date,
            month,
            quantity: null,
            paid: false,
            source: "pluggy",
          });
        }
      }

      await bulkCreateExpenses(toInsert);

      return {
        added: toInsert.length,
        totalFetched: toInsert.length,
      };
    }),
});
