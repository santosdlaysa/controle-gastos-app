import { expect, it } from "vitest";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const base = { category: "lazer", value: 99.9, date: "2026-03-31T12:00:00.000Z" };

describeDb("idempotência de parcelas", () => {
  setupTestDb();

  const allMonths = async (api: ReturnType<typeof callerFor>) =>
    (await api.expense.getByYear({ year: "2026" })).concat(await api.expense.getByYear({ year: "2027" }));

  it("gera n+1..m nos meses seguintes, com o mesmo dia (limitado ao fim do mês)", async () => {
    const api = callerFor(await createTestUser());
    const { id } = await api.expense.create({ ...base, name: "TV", month: "2026-03", quantity: "2/5" });
    expect(await api.expense.generateInstallments({ id })).toEqual({ created: 3 });

    const rows = (await allMonths(api)).filter((e) => e.id !== id).sort((a, b) => a.month.localeCompare(b.month));
    expect(rows.map((r) => [r.month, r.quantity])).toEqual([
      ["2026-04", "3/5"],
      ["2026-05", "4/5"],
      ["2026-06", "5/5"],
    ]);
    expect(rows[0].date.slice(0, 10)).toBe("2026-04-30");
    expect(rows.every((r) => r.value === "99.90" && r.paid === false)).toBe(true);
  });

  it("duplo toque (sequencial) não duplica", async () => {
    const api = callerFor(await createTestUser());
    const { id } = await api.expense.create({ ...base, name: "Sofá", month: "2026-01", quantity: "1/4" });
    expect((await api.expense.generateInstallments({ id })).created).toBe(3);
    expect((await api.expense.generateInstallments({ id })).created).toBe(0);
    expect(await allMonths(api)).toHaveLength(4);
  });

  it("requisições concorrentes não duplicam", async () => {
    const api = callerFor(await createTestUser());
    const { id } = await api.expense.create({ ...base, name: "Notebook", month: "2026-01", quantity: "1/12" });
    const results = await Promise.all(Array.from({ length: 6 }, () => api.expense.generateInstallments({ id })));
    expect(results.reduce((s, r) => s + r.created, 0)).toBe(11);
    const rows = await allMonths(api);
    expect(rows).toHaveLength(12);
    expect(new Set(rows.map((r) => r.month)).size).toBe(12);
  });

  it("gerar a partir de outra parcela da mesma compra não duplica", async () => {
    const api = callerFor(await createTestUser());
    const { id } = await api.expense.create({ ...base, name: "Geladeira", month: "2026-01", quantity: "1/6" });
    await api.expense.generateInstallments({ id });
    const third = (await api.expense.getByMonth({ month: "2026-03" }))[0];
    expect(third.quantity).toBe("3/6");
    expect((await api.expense.generateInstallments({ id: third.id })).created).toBe(0);
    expect(await allMonths(api)).toHaveLength(6);
  });

  it("não duplica parcelas antigas criadas sem chave (versões anteriores do app)", async () => {
    const api = callerFor(await createTestUser());
    const { id } = await api.expense.create({ ...base, name: "Celular", month: "2026-01", quantity: "1/3" });
    await api.expense.create({ ...base, name: "Celular", month: "2026-02", quantity: "2/3" });
    expect((await api.expense.generateInstallments({ id })).created).toBe(1);
    expect(await allMonths(api)).toHaveLength(3);
  });

  it("bulkCreate de versões antigas é idempotente para parcelas", async () => {
    const api = callerFor(await createTestUser());
    const items = [2, 3].map((n) => ({ ...base, name: "Bike", month: `2026-0${n}`, quantity: `${n}/3` }));
    await Promise.all([api.expense.bulkCreate({ expenses: items }), api.expense.bulkCreate({ expenses: items })]);
    await api.expense.bulkCreate({ expenses: items });
    expect(await allMonths(api)).toHaveLength(2);
  });

  it("mandar para o próximo mês avisa quando já existe", async () => {
    const api = callerFor(await createTestUser());
    const { id } = await api.expense.create({ ...base, name: "Curso", month: "2026-12", quantity: "3/12" });
    expect(await api.expense.copyToNextMonth({ id })).toEqual({ created: true });
    expect(await api.expense.copyToNextMonth({ id })).toEqual({ created: false });
    const next = await api.expense.getByMonth({ month: "2027-01" });
    expect(next).toHaveLength(1);
    expect(next[0].quantity).toBe("4/12");
    // A parcela já existe: gerar as restantes não a duplica
    expect((await api.expense.generateInstallments({ id })).created).toBe(8);
  });

  it("mandar para o próximo mês sem parcela, concorrente, cria só uma cópia", async () => {
    const api = callerFor(await createTestUser());
    const { id } = await api.expense.create({ ...base, name: "Academia", month: "2026-05" });
    const results = await Promise.all(Array.from({ length: 5 }, () => api.expense.copyToNextMonth({ id })));
    expect(results.filter((r) => r.created)).toHaveLength(1);
    expect(await api.expense.getByMonth({ month: "2026-06" })).toHaveLength(1);
  });
});

describeDb("history.getSummaries", () => {
  setupTestDb();

  it("usa a renda específica do mês (override) quando existe", async () => {
    const api = callerFor(await createTestUser());
    await api.income.update({ salary: 3000.1, vale: 500.2, other: 0 });
    await api.expense.create({ ...base, name: "A", value: 1000.3, month: "2026-01" });
    await api.expense.create({ ...base, name: "B", value: 0.1, month: "2026-01" });
    await api.expense.create({ ...base, name: "C", value: 200, month: "2026-02" });
    await api.budget.updateIncomeOverride({ month: "2026-02", incomeOverride: 4000 });
    await api.budget.updateIncomeOverride({ month: "2026-03", incomeOverride: 9000 }); // mês sem despesas

    const { baseIncome, monthlyData } = await api.history.getSummaries();
    expect(baseIncome).toBe(3500.3);
    expect(monthlyData).toEqual([
      { month: "2026-01", totalExpenses: 1000.4, incomeOverride: null, totalIncome: 3500.3, balance: 2499.9 },
      { month: "2026-02", totalExpenses: 200, incomeOverride: 4000, totalIncome: 4000, balance: 3800 },
    ]);

    await api.budget.updateIncomeOverride({ month: "2026-02", incomeOverride: null });
    const after = await api.history.getSummaries();
    expect(after.monthlyData[1]).toMatchObject({ incomeOverride: null, totalIncome: 3500.3, balance: 3300.3 });
  });
});
