import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { getDb } from "../../server/db";
import { addMonths, todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

/**
 * Regressões da revisão da Fase 3: saldo bancário em alterações propagadas,
 * devedor nas parcelas futuras e "encerrar" recorrência sem dividir a regra.
 */

const NOW = todayISO().slice(0, 7);
const base = { category: "lazer", date: "2026-03-15T12:00:00.000Z" };

async function rowsOf(userId: number) {
  const db = (await getDb())!;
  return (await db.execute(sql`
    SELECT id, month, value, bank, "paymentType", "balanceApplied", "debtorId", "installmentNumber", "recurrenceId"
    FROM expenses WHERE "userId" = ${userId} ORDER BY month, id
  `)) as unknown as {
    id: number; month: string; value: string; bank: string | null; paymentType: string | null;
    balanceApplied: boolean; debtorId: number | null; installmentNumber: number | null; recurrenceId: number | null;
  }[];
}

describeDb("revisão Fase 3: saldo e vínculos em alterações propagadas", () => {
  setupTestDb();

  it("'esta e as próximas' trocando para débito só desconta a parcela editada", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    await api.bank.create({ name: "Conta", debitBalance: 1000 });
    await api.expense.create({
      ...base, name: "TV", value: 100, month: "2026-01", paymentType: "credit", bank: "Cartão",
      installments: { total: 4, amountMode: "perInstallment" },
    });
    const second = (await rowsOf(user.id))[1];
    await api.expense.update({ id: second.id, bank: "Conta", paymentType: "debit", scope: "thisAndFuture" });

    const rows = await rowsOf(user.id);
    expect(rows.map((r) => [r.installmentNumber, r.bank, r.paymentType, r.balanceApplied])).toEqual([
      [1, "Cartão", "credit", false],
      [2, "Conta", "debit", true],
      [3, "Conta", "debit", false],
      [4, "Conta", "debit", false],
    ]);
    const conta = (await api.bank.getAll()).find((b) => b.name === "Conta")!;
    expect(conta.debitBalance).toBe("900.00");
  });

  it("alterar a conta da recorrência não desconta as ocorrências lançadas", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const bank = await api.bank.create({ name: "Inter", debitBalance: 500 });
    const { id } = await api.recurrence.create({ name: "Aluguel", category: "moradia", amountCents: 10_000, startMonth: NOW });
    await api.expense.getByMonth({ month: NOW });
    await api.expense.getByMonth({ month: addMonths(NOW, 1) });

    await api.recurrence.update({ id, fromMonth: NOW, bankId: bank.id, paymentType: "debit" });

    const rows = (await rowsOf(user.id)).filter((r) => r.recurrenceId === id);
    expect(rows).toHaveLength(2);
    expect(rows.every((r) => r.bank === "Inter" && r.paymentType === "debit" && !r.balanceApplied)).toBe(true);
    expect((await api.bank.getById({ id: bank.id }))?.debitBalance).toBe("500.00");
  });

  it("parcelas futuras (create e gerar parcelas) mantêm o devedor", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const debtor = await api.debtor.create({ name: "Ana" });
    await api.expense.create({
      ...base, name: "Celular da Ana", value: 300, month: "2026-01", debtorId: debtor.id,
      installments: { total: 3, amountMode: "total" },
    });
    expect((await rowsOf(user.id)).map((r) => r.debtorId)).toEqual([debtor.id, debtor.id, debtor.id]);

    const { id } = await api.expense.create({ ...base, name: "Fone do Beto", value: 50, month: "2026-01", quantity: "1/3", debtorId: debtor.id });
    expect(await api.expense.generateInstallments({ id })).toEqual({ created: 2 });
    const fone = (await rowsOf(user.id)).filter((r) => r.value === "50.00");
    expect(fone.map((r) => r.debtorId)).toEqual([debtor.id, debtor.id, debtor.id]);
  });

  it("encerrar após este mês (só o término) não divide a regra", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const start = addMonths(NOW, -2);
    const { id } = await api.recurrence.create({ name: "Empréstimo", category: "outro", amountCents: 20_000, startMonth: start });
    await api.expense.getByMonth({ month: NOW });
    await api.expense.getByMonth({ month: addMonths(NOW, 1) });

    const res = await api.recurrence.update({ id, fromMonth: NOW, endMonth: NOW });
    expect(res.id).toBe(id);
    const rules = await api.recurrence.list();
    expect(rules).toHaveLength(1);
    expect(rules[0]).toMatchObject({ id, startMonth: start, endMonth: NOW });
    const rows = (await rowsOf(user.id)).filter((r) => r.recurrenceId != null);
    expect(rows.map((r) => [r.month, r.recurrenceId])).toEqual([[NOW, id]]);

    // Alterar o valor a partir de um mês posterior ao início continua dividindo
    const { id: other } = await api.recurrence.create({ name: "Escola", category: "educacao", amountCents: 5_000, startMonth: start });
    const split = await api.recurrence.update({ id: other, fromMonth: NOW, amountCents: 6_000 });
    expect(split.id).not.toBe(other);
  });
});
