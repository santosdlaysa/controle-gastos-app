export const ENV = {
  appId: process.env.VITE_APP_ID ?? "",
  cookieSecret: process.env.JWT_SECRET ?? "",
  databaseUrl: process.env.DATABASE_URL ?? "",
  oAuthServerUrl: process.env.OAUTH_SERVER_URL ?? "",
  ownerOpenId: process.env.OWNER_OPEN_ID ?? "",
  isProduction: process.env.NODE_ENV === "production",
  forgeApiUrl: process.env.BUILT_IN_FORGE_API_URL ?? "",
  forgeApiKey: process.env.BUILT_IN_FORGE_API_KEY ?? "",
  forgeModel: process.env.BUILT_IN_FORGE_MODEL ?? "gpt-4o-mini",
  pluggyClientId: process.env.PLUGGY_CLIENT_ID ?? "",
  pluggyClientSecret: process.env.PLUGGY_CLIENT_SECRET ?? "",
  resendApiKey: process.env.RESEND_API_KEY ?? "",
  resendFrom: process.env.RESEND_FROM ?? "Orgenyx <onboarding@resend.dev>",
};

const positiveInt = (raw: string | undefined, fallback: number) => {
  const n = raw == null ? NaN : parseInt(raw, 10);
  return Number.isInteger(n) && n > 0 ? n : fallback;
};

const envValue = (name: string) => (process.env[name] ?? "").trim();

/**
 * Provedor do assistente (docs/PLANO-EVOLUCAO.md, Fase 9): qualquer API
 * compatível com o chat/completions da OpenAI. Com ASSISTANT_API_KEY, usa só
 * ASSISTANT_API_URL (padrão https://api.openai.com) e ASSISTANT_MODEL; sem
 * ela, cai no conjunto BUILT_IN_FORGE_* inteiro. Chave e endereço vêm sempre
 * do MESMO conjunto, para a chave de um provedor nunca ir para outro host.
 * Lido a cada chamada (os testes mudam o ambiente). Sem chave, o assistente
 * fica indisponível.
 */
export function assistantConfig() {
  const own = envValue("ASSISTANT_API_KEY");
  const apiKey = own || envValue("BUILT_IN_FORGE_API_KEY");
  const apiUrl = own
    ? envValue("ASSISTANT_API_URL") || "https://api.openai.com"
    : envValue("BUILT_IN_FORGE_API_URL") || "https://forge.manus.im";
  const model = envValue("ASSISTANT_MODEL") || (own ? "" : envValue("BUILT_IN_FORGE_MODEL")) || "gpt-4o-mini";
  return {
    configured: apiKey.length > 0,
    apiKey,
    apiUrl,
    model,
    maxTokens: positiveInt(process.env.ASSISTANT_MAX_TOKENS, 1024),
    /** Campo não padrão `thinking` (provedores OpenAI rejeitam ou ignoram). */
    sendThinking: process.env.ASSISTANT_SEND_THINKING === "true",
  };
}

export type AssistantConfig = ReturnType<typeof assistantConfig>;
