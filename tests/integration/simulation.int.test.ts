import { sql } from "drizzle-orm";
import { beforeEach, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { getDb } from "../../server/db";
import { addMonths, todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const NOW = todayISO().slice(0, 7);
const M1 = addMonths(NOW, 1);

/** Linhas de todas as tabelas do schema (exceto o registro de backfills). */
async function countAll(): Promise<Record<string, number>> {
  const db = await getDb();
  const tables = (await db!.execute(sql`
    SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename <> 'app_migrations' ORDER BY tablename
  `)) as unknown as { tablename: string }[];
  const out: Record<string, number> = {};
  for (const { tablename } of tables) {
    const rows = (await db!.execute(sql.raw(`SELECT count(*)::int AS n FROM "${tablename}"`))) as unknown as { n: number }[];
    out[tablename] = rows[0].n;
  }
  return out;
}

describeDb("simulador (router simulation)", () => {
  setupTestDb();

  let user: User;
  let api: ReturnType<typeof callerFor>;

  beforeEach(async () => {
    user = await createTestUser();
    api = callerFor(user);
  });

  it("run não altera nenhuma tabela nem o saldo", async () => {
    const account = await api.bank.create({ name: "Conta", debitBalance: 2000 });
    const card = await api.bank.create({ name: "Cartão", isCredit: true, creditLimit: 5000, closingDay: 5, dueDay: 15 });
    await api.recurrence.create({ name: "Aluguel", category: "moradia", amountCents: 100_000, startMonth: NOW });
    const before = await countAll();

    const r = await api.simulation.run({
      purchase: { description: "TV", category: "outros", amountCents: 300_000, installments: 10, bankId: card.id },
    });
    await api.simulation.run({ purchase: { description: "Mercado", category: "alimentacao", amountCents: 10_000, installments: 1, bankId: account.id } });

    expect(await countAll()).toEqual(before);
    expect((await api.bank.getById({ id: account.id }))?.debitBalance).toBe("2000.00");
    expect(r.purchase).toMatchObject({ paymentType: "credit", onCard: true, totalCents: 300_000, installments: 10 });
    expect(r.purchase.items).toHaveLength(10);
    expect(r.baseline).toHaveLength(r.simulated.length);
    expect(r.coversAllInstallments).toBe(true);
    expect(r.simulated.length).toBeGreaterThanOrEqual(11); // horizonte cresce até a última fatura
    expect(["ok", "tight", "negative"]).toContain(r.verdict);
  });

  it("confirmar grava exatamente o que foi simulado: a projeção passa a bater com o cenário", async () => {
    const account = await api.bank.create({ name: "Conta", debitBalance: 5000 });
    const card = await api.bank.create({ name: "Cartão", isCredit: true, creditLimit: 10000, closingDay: 5, dueDay: 15 });
    await api.income.updateProfile({ salaryMode: "net", netCents: 400_000, salaryDay: null });

    // 1) Débito na conta com saldo, à vista no mês atual
    const debit = { description: "Geladeira", category: "casa", amountCents: 250_050, installments: 1, bankId: account.id } as const;
    const simDebit = await api.simulation.run({ months: 4, purchase: debit });
    await api.simulation.confirmPurchase({ clientRequestId: "req-debit-0001", purchase: debit });
    // O débito desconta o saldo na criação (regra 0.7)
    expect((await api.bank.getById({ id: account.id }))?.debitBalance).toBe("2499.50");
    const afterDebit = await api.planning.getProjection({ months: 4 });
    expect(afterDebit.months.map((m) => m.closingCents)).toEqual(simDebit.simulated.map((m) => m.closingCents));

    // 2) Crédito parcelado com juros, começando no mês seguinte
    const credit = { description: "Notebook", category: "outros", amountCents: 600_000, installments: 6, bankId: card.id, interestBps: 199, firstMonth: M1 } as const;
    const simCredit = await api.simulation.run({ months: 12, purchase: credit });
    expect(simCredit.purchase.amountMode).toBe("perInstallment");
    expect(simCredit.purchase.interestCents).toBeGreaterThan(0);
    const confirmed = await api.simulation.confirmPurchase({ clientRequestId: "req-credit-0001", purchase: credit });
    expect(confirmed).toMatchObject({ duplicate: false, installments: 6, totalCents: simCredit.purchase.totalCents });

    const after = await api.planning.getProjection({ months: simCredit.simulated.length });
    expect(after.months.map((m) => m.closingCents)).toEqual(simCredit.simulated.map((m) => m.closingCents));
    expect(after.months.map((m) => m.debtRemainingCents)).toEqual(simCredit.simulated.map((m) => m.debtRemainingCents));

    // As parcelas gravadas são as do plano (mês da despesa e fatura)
    const db = await getDb();
    const rows = (await db!.execute(sql`
      SELECT value, month, "invoiceMonth", "installmentNumber", "installmentTotal", "paymentType", "bankId"
      FROM expenses WHERE "userId" = ${user.id} AND name = 'Notebook' ORDER BY "installmentNumber"
    `)) as unknown as { value: string; month: string; invoiceMonth: string; installmentNumber: number; installmentTotal: number; paymentType: string; bankId: number }[];
    expect(rows.map((r) => [Math.round(Number(r.value) * 100), r.month, r.invoiceMonth])).toEqual(
      simCredit.purchase.items.map((i) => [i.amountCents, i.month, i.invoiceMonth]),
    );
    expect(rows.every((r) => r.paymentType === "credit" && r.bankId === card.id && r.installmentTotal === 6)).toBe(true);
  });

  it("débito parcelado começando num mês futuro: a projeção depois de confirmar bate mês a mês com a simulada", async () => {
    const account = await api.bank.create({ name: "Conta", debitBalance: 5000 });
    const purchase = { description: "Sofá", category: "casa", amountCents: 100_000, installments: 3, bankId: account.id, firstMonth: addMonths(NOW, 2) };
    const sim = await api.simulation.run({ months: 6, purchase });
    // A confirmação desconta a 1ª parcela do saldo na hora (regra 0.7); a simulação também
    expect(sim.diff[0]).toMatchObject({ closingDeltaCents: -33_333, purchaseOutCents: 33_333 });
    await api.simulation.confirmPurchase({ clientRequestId: "req-debito-futuro-01", purchase });
    expect((await api.bank.getById({ id: account.id }))?.debitBalance).toBe("4666.67");
    const after = await api.planning.getProjection({ months: 6 });
    expect(after.months.map((m) => m.closingCents)).toEqual(sim.simulated.map((m) => m.closingCents));
  });

  it("confirmar é idempotente pelo clientRequestId (repetido e em paralelo)", async () => {
    const card = await api.bank.create({ name: "Cartão", isCredit: true, creditLimit: 10000, closingDay: 5, dueDay: 15 });
    const purchase = { description: "Celular", category: "outros", amountCents: 240_000, installments: 12, bankId: card.id };
    const results = await Promise.all([
      api.simulation.confirmPurchase({ clientRequestId: "req-paralelo-01", purchase }),
      api.simulation.confirmPurchase({ clientRequestId: "req-paralelo-01", purchase }),
      api.simulation.confirmPurchase({ clientRequestId: "req-paralelo-01", purchase }),
    ]);
    expect(new Set(results.map((r) => r.id)).size).toBe(1);
    expect(results.filter((r) => !r.duplicate)).toHaveLength(1);
    const again = await api.simulation.confirmPurchase({ clientRequestId: "req-paralelo-01", purchase });
    expect(again).toMatchObject({ id: results[0].id, duplicate: true });

    const db = await getDb();
    const [{ n }] = (await db!.execute(sql`SELECT count(*)::int AS n FROM expenses WHERE "userId" = ${user.id}`)) as unknown as { n: number }[];
    expect(n).toBe(12);
    // Outro pedido (nova abertura do formulário) cria outra compra
    await api.simulation.confirmPurchase({ clientRequestId: "req-paralelo-02", purchase });
    const [{ n: n2 }] = (await db!.execute(sql`SELECT count(*)::int AS n FROM expenses WHERE "userId" = ${user.id}`)) as unknown as { n: number }[];
    expect(n2).toBe(24);
  });

  it("despesa sem conta (dinheiro) é aceita e o débito à vista não mexe em saldo alheio", async () => {
    const r = await api.simulation.run({ purchase: { description: "Bicicleta", category: "lazer", amountCents: 80_000, installments: 1 } });
    expect(r.purchase).toMatchObject({ bankId: null, paymentType: null, onCard: false });
    expect(r.diff[0].closingDeltaCents).toBe(-80_000);
    const c = await api.simulation.confirmPurchase({ clientRequestId: "req-dinheiro-01", purchase: { description: "Bicicleta", category: "lazer", amountCents: 80_000, installments: 1 } });
    expect(c.duplicate).toBe(false);
  });

  it("valida entradas e nunca usa conta de outro usuário", async () => {
    const otherUser = await createTestUser();
    const other = callerFor(otherUser);
    const foreign = await other.bank.create({ name: "Conta do outro", debitBalance: 1000, isCredit: true, creditLimit: 1000 });
    const base = { description: "X", category: "outros", amountCents: 1_000, installments: 1 };

    await expect(api.simulation.run({ purchase: { ...base, bankId: foreign.id } })).rejects.toThrow(/Conta não encontrada/);
    await expect(
      api.simulation.confirmPurchase({ clientRequestId: "req-alheio-001", purchase: { ...base, bankId: foreign.id, paymentType: "credit" } }),
    ).rejects.toThrow(/Conta não encontrada/);
    await expect(api.simulation.run({ purchase: { ...base, firstMonth: addMonths(NOW, -1) } })).rejects.toThrow(/primeira parcela/);
    await expect(api.simulation.run({ purchase: { ...base, firstMonth: addMonths(NOW, 36) } })).rejects.toThrow(/primeira parcela/);
    await expect(api.simulation.run({ purchase: { ...base, amountCents: 10.5 } })).rejects.toThrow();
    await expect(api.simulation.run({ months: 37, purchase: base })).rejects.toThrow();
    const account = await api.bank.create({ name: "Conta", debitBalance: 100 });
    await expect(api.simulation.run({ purchase: { ...base, bankId: account.id, paymentType: "credit" } })).rejects.toThrow(/cartão/);

    // Nada foi gravado para o usuário nem para o outro
    const db = await getDb();
    const [{ n }] = (await db!.execute(sql`SELECT count(*)::int AS n FROM expenses WHERE "userId" IN (${user.id}, ${otherUser.id})`)) as unknown as { n: number }[];
    expect(n).toBe(0);
    expect((await other.bank.getById({ id: foreign.id }))?.debitBalance).toBe("1000.00");
  });
});
