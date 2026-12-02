import { beforeEach, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const MONTH = "2026-05";
const DATE = "2026-05-10T12:00:00.000Z";

describeDb("saldo bancário centralizado no servidor", () => {
  setupTestDb();

  let user: User;
  let api: ReturnType<typeof callerFor>;
  const balanceOf = async (name: string) => (await api.bank.getAll()).find((b) => b.name === name)?.debitBalance;

  beforeEach(async () => {
    user = await createTestUser();
    api = callerFor(user);
    await api.bank.create({ name: "Conta", debitBalance: 1000 });
    await api.bank.create({ name: "Outra", debitBalance: 200 });
    await api.bank.create({ name: "SemSaldo" });
  });

  const debit = (over: Record<string, unknown> = {}) =>
    api.expense.create({ name: "Mercado", category: "alimentacao", value: 100.1, date: DATE, month: MONTH, bank: "Conta", paymentType: "debit", ...over });

  it("criar despesa de débito desconta do saldo (qualquer tela)", async () => {
    await debit();
    expect(await balanceOf("Conta")).toBe("899.90");
  });

  it("crédito, sem banco ou banco sem saldo não alteram saldo", async () => {
    await debit({ paymentType: "credit" });
    await debit({ paymentType: undefined });
    await api.expense.create({ name: "Dinheiro", category: "outro", value: 50, date: DATE, month: MONTH });
    await debit({ bank: "SemSaldo" });
    expect(await balanceOf("Conta")).toBe("1000.00");
    expect(await balanceOf("SemSaldo")).toBeNull();
  });

  it("editar valor estorna o antigo e aplica o novo", async () => {
    const { id } = await debit();
    await api.expense.update({ id, value: 30 });
    expect(await balanceOf("Conta")).toBe("970.00");
  });

  it("trocar de banco move o desconto; trocar para crédito devolve", async () => {
    const { id } = await debit({ value: 50 });
    await api.expense.update({ id, bank: "Outra" });
    expect(await balanceOf("Conta")).toBe("1000.00");
    expect(await balanceOf("Outra")).toBe("150.00");
    await api.expense.update({ id, paymentType: "credit" });
    expect(await balanceOf("Outra")).toBe("200.00");
  });

  it("classificar como débito uma despesa sem tipo passa a descontar", async () => {
    const { id } = await debit({ paymentType: undefined, value: 40 });
    expect(await balanceOf("Conta")).toBe("1000.00");
    await api.expense.update({ id, paymentType: "debit" });
    expect(await balanceOf("Conta")).toBe("960.00");
  });

  it("marcar como paga não altera saldo", async () => {
    const { id } = await debit();
    await api.expense.update({ id, paid: true });
    await api.expense.update({ id, paid: false });
    expect(await balanceOf("Conta")).toBe("899.90");
  });

  it("excluir devolve o valor ao saldo", async () => {
    const { id } = await debit();
    await api.expense.delete({ id });
    expect(await balanceOf("Conta")).toBe("1000.00");
  });

  it("despesa criada antes de definir saldo não estorna ao excluir", async () => {
    const { id } = await debit({ bank: "SemSaldo" });
    const bank = (await api.bank.getAll()).find((b) => b.name === "SemSaldo")!;
    await api.bank.updateLimits({ id: bank.id, debitBalance: 300 });
    await api.expense.delete({ id });
    expect(await balanceOf("SemSaldo")).toBe("300.00");
  });

  it("parcelas geradas não descontam do saldo", async () => {
    const { id } = await debit({ quantity: "1/3", value: 10 });
    expect(await balanceOf("Conta")).toBe("990.00");
    await api.expense.generateInstallments({ id });
    expect(await balanceOf("Conta")).toBe("990.00");
  });

  it("criações concorrentes descontam exatamente a soma", async () => {
    await Promise.all(Array.from({ length: 10 }, () => debit({ value: 10.01 })));
    expect(await balanceOf("Conta")).toBe("899.90");
  });
});

describeDb("bank.transfer atômico", () => {
  setupTestDb();

  it("transfere entre contas do usuário", async () => {
    const api = callerFor(await createTestUser());
    const a = await api.bank.create({ name: "A", debitBalance: 100 });
    const b = await api.bank.create({ name: "B", debitBalance: 0.1 });
    await api.bank.transfer({ fromId: a.id, toId: b.id, amount: 0.2 });
    const banks = await api.bank.getAll();
    expect(banks.find((x) => x.id === a.id)?.debitBalance).toBe("99.80");
    expect(banks.find((x) => x.id === b.id)?.debitBalance).toBe("0.30");
  });

  it("recusa origem igual ao destino e saldo insuficiente", async () => {
    const api = callerFor(await createTestUser());
    const a = await api.bank.create({ name: "A", debitBalance: 50 });
    const b = await api.bank.create({ name: "B" });
    await expect(api.bank.transfer({ fromId: a.id, toId: a.id, amount: 1 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    await expect(api.bank.transfer({ fromId: a.id, toId: b.id, amount: 50.01 })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect((await api.bank.getById({ id: a.id }))?.debitBalance).toBe("50.00");
    expect((await api.bank.getById({ id: b.id }))?.debitBalance).toBeNull();
  });

  it("transferências concorrentes nunca deixam a origem negativa", async () => {
    const api = callerFor(await createTestUser());
    const a = await api.bank.create({ name: "A", debitBalance: 100 });
    const b = await api.bank.create({ name: "B", debitBalance: 0 });
    const results = await Promise.allSettled(
      Array.from({ length: 8 }, () => api.bank.transfer({ fromId: a.id, toId: b.id, amount: 30 })),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(3);
    expect((await api.bank.getById({ id: a.id }))?.debitBalance).toBe("10.00");
    expect((await api.bank.getById({ id: b.id }))?.debitBalance).toBe("90.00");
  });

  it("transferências cruzadas concorrentes não travam (deadlock)", async () => {
    const api = callerFor(await createTestUser());
    const a = await api.bank.create({ name: "A", debitBalance: 1000 });
    const b = await api.bank.create({ name: "B", debitBalance: 1000 });
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        i % 2 ? api.bank.transfer({ fromId: a.id, toId: b.id, amount: 1 }) : api.bank.transfer({ fromId: b.id, toId: a.id, amount: 1 }),
      ),
    );
    expect((await api.bank.getById({ id: a.id }))?.debitBalance).toBe("1000.00");
    expect((await api.bank.getById({ id: b.id }))?.debitBalance).toBe("1000.00");
  });
});

describeDb("debtor.update atômico", () => {
  setupTestDb();

  it("adições concorrentes somam todas; pagamento não fica negativo", async () => {
    const api = callerFor(await createTestUser());
    const d = await api.debtor.create({ name: "Zé", totalOwed: 0 });
    await Promise.all(Array.from({ length: 10 }, () => api.debtor.update({ id: d.id, mode: "add", amount: 10.1 })));
    expect((await api.debtor.getAll())[0].totalOwed).toBe("101.00");
    await api.debtor.update({ id: d.id, mode: "subtract", amount: 500 });
    expect((await api.debtor.getAll())[0].totalOwed).toBe("0.00");
    await api.debtor.update({ id: d.id, mode: "set", amount: 42.5 });
    await api.debtor.update({ id: d.id, mode: "rename", name: "José" });
    expect((await api.debtor.getAll())[0]).toMatchObject({ name: "José", totalOwed: "42.50" });
  });
});
