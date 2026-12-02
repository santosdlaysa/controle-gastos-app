import { beforeAll, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const MONTH = "2026-05";

describeDb("isolamento entre usuários", () => {
  setupTestDb();

  let alice: User;
  let bob: User;
  let bobExpenseId: number;
  let bobBankId: number;
  let bobDebtorId: number;
  let bobCategoryId: number;

  beforeAll(async () => {
    alice = await createTestUser();
    bob = await createTestUser();
    const api = callerFor(bob);
    bobBankId = (await api.bank.create({ name: "Banco do Bob", debitBalance: 1000 })).id;
    bobExpenseId = (await api.expense.create({
      name: "Aluguel do Bob", category: "moradia", value: 500, date: "2026-05-10T12:00:00.000Z", month: MONTH, quantity: "1/3",
    })).id;
    bobDebtorId = (await api.debtor.create({ name: "Fulano", totalOwed: 300 })).id;
    const cats = await api.category.getAll();
    bobCategoryId = cats[0].id;
    await api.budget.updateTotal({ month: MONTH, totalBudget: 2000 });
    await api.budget.updateIncomeOverride({ month: MONTH, incomeOverride: 7000 });
    await api.income.update({ salary: 5000, vale: 0, other: 0 });
  });

  it("A não lê despesas, bancos, devedores, categorias, renda nem orçamento de B", async () => {
    const api = callerFor(alice);
    expect(await api.expense.getByMonth({ month: MONTH })).toEqual([]);
    expect(await api.expense.getByYear({ year: "2026" })).toEqual([]);
    expect(await api.expense.getByBank({ bankName: "Banco do Bob" })).toEqual([]);
    expect(await api.bank.getAll()).toEqual([]);
    expect(await api.debtor.getAll()).toEqual([]);
    expect((await api.category.getAll()).some((c) => c.id === bobCategoryId)).toBe(false);
    expect(await api.income.get()).toBeNull();
    expect(await api.budget.get({ month: MONTH })).toMatchObject({
      budget: null,
      categoryBudgets: [],
      resolved: { totalBudgetCents: null, variableBudgetCents: null, categories: [] },
    });
    expect(await api.budget.getStatus({ month: MONTH })).toMatchObject({ totalBudgetCents: null, totalSpentCents: 0, categories: [] });
    expect((await api.history.getSummaries()).monthlyData).toEqual([]);
  });

  it("bank.getById não retorna banco de outro usuário (IDOR)", async () => {
    expect(await callerFor(alice).bank.getById({ id: bobBankId })).toBeNull();
    expect(await callerFor(bob).bank.getById({ id: bobBankId })).toMatchObject({ id: bobBankId, name: "Banco do Bob" });
  });

  it("A não edita nem exclui despesa de B", async () => {
    const api = callerFor(alice);
    await expect(api.expense.update({ id: bobExpenseId, name: "hack", value: 1 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(api.expense.delete({ id: bobExpenseId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(api.expense.generateInstallments({ id: bobExpenseId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(api.expense.copyToNextMonth({ id: bobExpenseId })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const [expense] = await callerFor(bob).expense.getByMonth({ month: MONTH });
    expect(expense).toMatchObject({ id: bobExpenseId, name: "Aluguel do Bob", value: "500.00" });
    expect(await callerFor(bob).expense.getByMonth({ month: "2026-06" })).toEqual([]);
  });

  it("A não vincula despesa a devedor de B", async () => {
    const api = callerFor(alice);
    await expect(
      api.expense.create({ name: "x", category: "outro", value: 1, date: "2026-05-01", month: MONTH, debtorId: bobDebtorId }),
    ).rejects.toMatchObject({ code: "BAD_REQUEST" });
  });

  it("A não altera bancos de B", async () => {
    const api = callerFor(alice);
    await api.bank.updateLimits({ id: bobBankId, debitBalance: 0 });
    await api.bank.reorder([{ id: bobBankId, position: 99 }]);
    await api.bank.delete({ id: bobBankId });
    const aliceBank = await api.bank.create({ name: "Banco da Alice", debitBalance: 10 });
    await expect(api.bank.transfer({ fromId: aliceBank.id, toId: bobBankId, amount: 5 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(api.bank.transfer({ fromId: bobBankId, toId: aliceBank.id, amount: 5 })).rejects.toMatchObject({ code: "NOT_FOUND" });

    const bobBank = await callerFor(bob).bank.getById({ id: bobBankId });
    expect(bobBank).toMatchObject({ debitBalance: "1000.00" });
    expect((await callerFor(bob).bank.getAll())[0]).toMatchObject({ position: 0 });
  });

  it("A não altera devedores de B", async () => {
    const api = callerFor(alice);
    await expect(api.debtor.update({ id: bobDebtorId, mode: "set", amount: 0 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(api.debtor.update({ id: bobDebtorId, mode: "rename", name: "hack" })).rejects.toMatchObject({ code: "NOT_FOUND" });
    await api.debtor.delete({ id: bobDebtorId });
    expect(await callerFor(bob).debtor.getAll()).toMatchObject([{ id: bobDebtorId, name: "Fulano", totalOwed: "300.00" }]);
  });

  it("A não altera categorias de B", async () => {
    const api = callerFor(alice);
    await api.category.update({ id: bobCategoryId, label: "hack", color: "#000000", icon: "x" });
    await api.category.delete({ id: bobCategoryId });
    const bobCats = await callerFor(bob).category.getAll();
    const cat = bobCats.find((c) => c.id === bobCategoryId);
    expect(cat).toBeDefined();
    expect(cat?.label).not.toBe("hack");
  });

  it("orçamento de A não sobrescreve o de B no mesmo mês", async () => {
    const api = callerFor(alice);
    await api.budget.updateTotal({ month: MONTH, totalBudget: 1 });
    await api.budget.updateCategories({ month: MONTH, budgets: [{ category: "lazer", amount: 1 }] });
    const bobBudget = await callerFor(bob).budget.get({ month: MONTH });
    expect(bobBudget.budget).toMatchObject({ totalBudget: "2000.00", incomeOverride: "7000.00" });
    expect(bobBudget.categoryBudgets).toEqual([]);
  });
});
