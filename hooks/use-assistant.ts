import { trpc } from "@/lib/trpc";

/**
 * Assistente financeiro (router assistant). `status` diz se a IA está
 * configurada no servidor; `chat` só consulta dados (nada é gravado). Uma
 * despesa sugerida é gravada pela procedure normal, quando o usuário confirma.
 */
export function useAssistant() {
  const status = trpc.assistant.status.useQuery(undefined, { staleTime: 5 * 60_000 });
  const chat = trpc.assistant.chat.useMutation();
  return { status, chat };
}

export type AssistantReply = NonNullable<ReturnType<typeof useAssistant>["chat"]["data"]>;
export type SuggestedAction = NonNullable<AssistantReply["suggestedAction"]>;
