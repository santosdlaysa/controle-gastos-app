import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { todayISO, zCompetence } from "../shared/competence";
import { assistantConfig } from "./_core/env";
import { invokeLLM, LLMHttpError } from "./_core/llm";
import { consumeRateLimit } from "./_core/rate-limit";
import { protectedProcedure, router } from "./_core/trpc";
import { runAssistantChat } from "./assistant/chat";
import { TOOL_DEFINITIONS } from "./assistant/tools";
import { getDb } from "./db";

/** Mensagens por conversa (o app manda só as últimas) e tamanho de cada uma. */
export const MAX_CHAT_MESSAGES = 20;
export const MAX_MESSAGE_CHARS = 8_000;
/** Limite por usuário (em memória, como o rate limit do login). */
export const CHAT_PER_MINUTE = 6;
export const CHAT_PER_HOUR = 30;

export const UNAVAILABLE_MESSAGE = "Assistente indisponível no momento: a IA não foi configurada neste servidor.";

function providerErrorDetail(error: unknown): string {
  if (error instanceof LLMHttpError) {
    return `HTTP ${error.status} · ${error.providerCode ?? "sem código"}`;
  }
  return error instanceof Error ? error.name : "erro";
}

/** Teste operacional que expira, usando a configuração real e texto sintético. */
export async function probeAssistantProvider() {
  const remaining = Date.parse(process.env.ASSISTANT_DIAGNOSTIC_UNTIL ?? "") - Date.now();
  if (!(remaining > 0 && remaining <= 30 * 60_000)) return;

  const config = assistantConfig();
  if (!config.configured) {
    console.warn("[assistant] diagnóstico de produção: sem chave configurada");
    return;
  }

  try {
    await invokeLLM(
      {
        messages: [{ role: "user", content: "Teste de disponibilidade. Responda apenas OK." }],
        tools: TOOL_DEFINITIONS,
        toolChoice: "auto",
      },
      { ...config, timeoutMs: 15_000 },
    );
    console.info("[assistant] diagnóstico de produção: provedor respondeu com sucesso");
  } catch (error) {
    console.warn(`[assistant] diagnóstico de produção: ${providerErrorDetail(error)}`);
  }
}

/**
 * Assistente financeiro (docs/PLANO-EVOLUCAO.md, Fase 9). O modelo consulta
 * os dados do usuário logado por ferramentas de leitura (server/assistant/);
 * nada é gravado aqui. Provedor, modelo e chave vêm do ambiente (ASSISTANT_*).
 */
export const assistantRouter = router({
  /** O servidor tem IA configurada? A tela mostra um aviso quando não tem. */
  status: protectedProcedure.query(() => ({ available: assistantConfig().configured })),

  chat: protectedProcedure
    .input(
      z.object({
        messages: z
          .array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().trim().min(1).max(MAX_MESSAGE_CHARS) }))
          .min(1)
          .max(MAX_CHAT_MESSAGES)
          .refine((m) => m[m.length - 1].role === "user", { message: "A última mensagem deve ser do usuário" }),
        /** Competência que o usuário está vendo (opcional; apps antigos mandam sempre). */
        month: zCompetence.optional(),
        supportsInvoiceDraft: z.boolean().optional(),
      }),
    )
    .mutation(async ({ ctx, input }) => {
      const config = assistantConfig();
      if (!config.configured) throw new TRPCError({ code: "PRECONDITION_FAILED", message: UNAVAILABLE_MESSAGE });

      const userId = ctx.user.id;
      const wait =
        consumeRateLimit(`assistant:minute:${userId}`, CHAT_PER_MINUTE, 60_000) ??
        consumeRateLimit(`assistant:hour:${userId}`, CHAT_PER_HOUR, 3_600_000);
      if (wait != null) {
        throw new TRPCError({
          code: "TOO_MANY_REQUESTS",
          message: `Muitas mensagens em pouco tempo. Tente de novo em ${wait < 60 ? `${wait} s` : `${Math.ceil(wait / 60)} min`}.`,
        });
      }

      const db = await getDb();
      if (!db) throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Banco de dados indisponível" });

      try {
        return await runAssistantChat({ db, userId, today: todayISO(), supportsInvoiceDraft: input.supportsInvoiceDraft }, input.messages, { config, month: input.month });
      } catch (e) {
        console.error(`[assistant] falha ao consultar o provedor: ${providerErrorDetail(e)}`);
        throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "O assistente não respondeu agora. Tente novamente em instantes." });
      }
    }),
});
