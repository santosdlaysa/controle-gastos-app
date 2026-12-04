/**
 * Caches curtos, em memória, por usuário — para a Home não refazer o mesmo
 * trabalho em ~20 requisições simultâneas.
 *
 * - Qualquer mutation do usuário (middleware do tRPC) limpa tudo dele, então
 *   o que ele grava aparece na hora; o TTL só cobre mudanças vindas de fora
 *   do tRPC.
 * - Desligado nos testes (cada teste grava direto no banco e lê em seguida).
 */

const enabled = !process.env.VITEST && process.env.NODE_ENV !== "test";

type Entry<T> = { at: number; value: T };

class TtlCache<T> {
  private map = new Map<string, Entry<T>>();
  constructor(private ttlMs: number) {}

  get(key: string): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (Date.now() - e.at > this.ttlMs) {
      this.map.delete(key);
      return undefined;
    }
    return e.value;
  }

  set(key: string, value: T): void {
    this.map.set(key, { at: Date.now(), value });
    if (this.map.size > 5_000) this.prune();
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  deletePrefix(prefix: string): void {
    for (const k of this.map.keys()) if (k.startsWith(prefix)) this.map.delete(k);
  }

  private prune(): void {
    const now = Date.now();
    for (const [k, e] of this.map) if (now - e.at > this.ttlMs) this.map.delete(k);
  }
}

/** Leituras pesadas compartilhadas entre requisições simultâneas (a promise, não só o resultado). */
const reads = new TtlCache<Promise<unknown>>(5_000);
/** Meses cujas recorrências já foram lançadas hoje. */
const materialized = new TtlCache<true>(10 * 60_000);
/** Usuário da sessão (evita uma consulta ao banco por requisição). */
const sessionUsers = new TtlCache<unknown>(30_000);

/**
 * Executa `load` uma vez por chave dentro do TTL; chamadas simultâneas recebem
 * a mesma promise. Falha não fica em cache.
 */
export function sharedRead<T>(userId: number, key: string, load: () => Promise<T>): Promise<T> {
  if (!enabled) return load();
  const k = `${userId}|${key}`;
  const hit = reads.get(k) as Promise<T> | undefined;
  if (hit) return hit;
  const p = load();
  reads.set(k, p);
  p.catch(() => reads.delete(k));
  return p;
}

/** Roda `run` só se o mês ainda não foi preparado hoje para o usuário. */
export async function onceMaterialized(userId: number, today: string, month: string, run: () => Promise<unknown>): Promise<void> {
  if (!enabled) {
    await run();
    return;
  }
  const k = `${userId}|${today}|${month}`;
  if (materialized.get(k)) return;
  await run();
  materialized.set(k, true);
}

export function getCachedSessionUser<T>(openId: string): T | undefined {
  return enabled ? (sessionUsers.get(openId) as T | undefined) : undefined;
}

export function setCachedSessionUser(openId: string, user: unknown): void {
  if (enabled) sessionUsers.set(openId, user);
}

/** Depois de qualquer gravação do usuário: descarta tudo o que foi guardado dele. */
export function invalidateUserData(userId: number, openId?: string | null): void {
  reads.deletePrefix(`${userId}|`);
  materialized.deletePrefix(`${userId}|`);
  if (openId) sessionUsers.delete(openId);
}
