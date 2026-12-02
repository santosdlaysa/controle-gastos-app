import { sql } from "drizzle-orm";
import { expect, it } from "vitest";
import { getDb } from "../../server/db";
import { ensureSchema } from "../../server/db-migrate";
import { addMonths, todayISO } from "../../shared/competence";
import { callerFor, createTestUser, describeDb, setupTestDb } from "../helpers/test-db";

const NOW = todayISO().slice(0, 7);
const base = { category: "lazer", date: "2026-03-31T12:00:00.000Z" };
type Api = ReturnType<typeof callerFor>;

async function rowsOf(userId: number) {
  const db = (await getDb())!;
  return (await db.execute(sql`
    SELECT id, name, month, value, quantity, paid, "installmentGroupId", "installmentNumber", "installmentTotal",
      "installmentEndMonth", "recurrenceId", "bankId", bank
    FROM expenses WHERE "userId" = ${userId} ORDER BY month, id
  `)) as unknown as {
    id: number; name: string; month: string; value: string; quantity: string | null; paid: boolean | null;
    installmentGroupId: string | null; installmentNumber: number | null; installmentTotal: number | null;
    installmentEndMonth: string | null; recurrenceId: number | null; bankId: number | null; bank: string | null;
  }[];
}

const occurrence = async (api: Api, month: string, recurrenceId: number) =>
  (await api.expense.getByMonth({ month })).find((e) => e.recurrenceId === recurrenceId);

describeDb("parcelamentos (grupo estável)", () => {
  setupTestDb();

  it("valor total 449,90 em 4x: centavos exatos, resto na última parcela", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const res = await api.expense.create({
      ...base, name: "Fone", value: 449.9, month: "2026-11", paymentType: "credit", bank: "Nubank",
      installments: { total: 4, amountMode: "total" },
    });
    expect(res.installmentsCreated).toBe(3);

    const rows = await rowsOf(user.id);
    expect(rows.map((r) => [r.month, r.value, r.quantity, r.installmentNumber])).toEqual([
      ["2026-11", "112.47", "1/4", 1],
      ["2026-12", "112.47", "2/4", 2],
      ["2027-01", "112.47", "3/4", 3],
      ["2027-02", "112.49", "4/4", 4],
    ]);
    expect(new Set(rows.map((r) => r.installmentGroupId)).size).toBe(1);
    expect(rows.every((r) => r.installmentEndMonth === "2027-02" && r.installmentTotal === 4)).toBe(true);
    expect(rows.every((r) => r.bankId != null && r.bank === "Nubank")).toBe(true);
    // A parcela de fevereiro fica no dia 28 (31 limitado ao fim do mês)
    expect((await api.expense.getByMonth({ month: "2027-02" }))[0].date.slice(0, 10)).toBe("2027-02-28");
    // Gerar de novo não cria nada
    expect(await api.expense.generateInstallments({ id: res.id })).toEqual({ created: 0 });
  });

  it("valor da parcela a partir da 3ª de 5", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    await api.expense.create({ ...base, name: "Curso", value: 100, month: "2026-05", installments: { total: 5, current: 3, amountMode: "perInstallment" } });
    const rows = await rowsOf(user.id);
    expect(rows.map((r) => [r.month, r.quantity, r.value])).toEqual([
      ["2026-05", "3/5", "100.00"],
      ["2026-06", "4/5", "100.00"],
      ["2026-07", "5/5", "100.00"],
    ]);
    expect(rows[0].installmentEndMonth).toBe("2026-07");
  });

  it("app antigo: create com quantity liga ao grupo da mesma compra", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    await api.expense.create({ ...base, name: "Celular", value: 50, month: "2026-01", quantity: "1/3" });
    await api.expense.create({ ...base, name: " celular ", value: 50, month: "2026-02", quantity: "2/3" });
    const rows = await rowsOf(user.id);
    expect(rows[0].installmentGroupId).toBeTruthy();
    expect(rows[1].installmentGroupId).toBe(rows[0].installmentGroupId);
    expect(rows[1]).toMatchObject({ installmentNumber: 2, installmentTotal: 3, installmentEndMonth: "2026-03" });
  });

  it("compra repetida (mesma parcela, concorrente) não é perdida nem quebra o índice", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const item = { ...base, name: "Uber", value: 20, month: "2026-04", quantity: "1/2" };
    await Promise.all([api.expense.create(item), api.expense.create(item)]);
    const rows = await rowsOf(user.id);
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.installmentGroupId != null)).toHaveLength(1);
  });

  it("geração concorrente sobre o novo modelo é idempotente", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const { id } = await api.expense.create({ ...base, name: "Notebook", value: 300, month: "2026-01", quantity: "1/10" });
    const results = await Promise.all(Array.from({ length: 6 }, () => api.expense.generateInstallments({ id })));
    expect(results.reduce((s, r) => s + r.created, 0)).toBe(9);
    const rows = await rowsOf(user.id);
    expect(rows).toHaveLength(10);
    expect(new Set(rows.map((r) => r.installmentGroupId)).size).toBe(1);
    expect(rows.map((r) => r.installmentNumber)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it("mandar para o próximo mês continua a mesma compra", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const { id } = await api.expense.create({ ...base, name: "Sofá", value: 80, month: "2026-06", quantity: "2/4" });
    expect(await api.expense.copyToNextMonth({ id })).toEqual({ created: true });
    expect(await api.expense.copyToNextMonth({ id })).toEqual({ created: false });
    expect((await api.expense.generateInstallments({ id })).created).toBe(1);
    const rows = await rowsOf(user.id);
    expect(rows.map((r) => r.quantity)).toEqual(["2/4", "3/4", "4/4"]);
    expect(new Set(rows.map((r) => r.installmentGroupId)).size).toBe(1);
  });

  it("editar 'esta e as próximas' só altera da parcela em diante", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    await api.expense.create({ ...base, name: "Geladeira", value: 200, month: "2026-01", installments: { total: 4, amountMode: "perInstallment" } });
    const third = (await api.expense.getByMonth({ month: "2026-03" }))[0];
    await api.expense.update({ id: third.id, value: 150.5, name: "Geladeira nova", paid: true, scope: "thisAndFuture" });
    const rows = await rowsOf(user.id);
    expect(rows.map((r) => [r.name, r.value, r.paid])).toEqual([
      ["Geladeira", "200.00", false],
      ["Geladeira", "200.00", false],
      ["Geladeira nova", "150.50", true],
      ["Geladeira nova", "150.50", false],
    ]);
    // 'this' (padrão) altera só a linha
    await api.expense.update({ id: rows[0].id, value: 10 });
    expect((await rowsOf(user.id)).map((r) => r.value)).toEqual(["10.00", "200.00", "150.50", "150.50"]);
  });

  it("excluir esta e as próximas / todas, devolvendo o saldo descontado", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    await api.bank.create({ name: "Conta", debitBalance: 1000 });
    const { id } = await api.expense.create({
      ...base, name: "Carnê", value: 400, month: "2026-01", bank: "Conta", paymentType: "debit",
      installments: { total: 4, amountMode: "total" },
    });
    // Só a parcela lançada agora desconta do saldo
    expect((await api.bank.getAll())[0].debitBalance).toBe("900.00");

    const third = (await rowsOf(user.id))[2];
    await api.expense.delete({ id: third.id, scope: "thisAndFuture" });
    expect((await rowsOf(user.id)).map((r) => r.installmentNumber)).toEqual([1, 2]);

    await api.expense.delete({ id, scope: "all" });
    expect(await rowsOf(user.id)).toHaveLength(0);
    expect((await api.bank.getAll())[0].debitBalance).toBe("1000.00");
  });
});

describeDb("despesas recorrentes", () => {
  setupTestDb();

  it("materializa sob demanda uma única vez, mesmo em paralelo", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const { id } = await api.recurrence.create({ name: "Academia", category: "saude", amountCents: 9_990, dayOfMonth: 31, startMonth: addMonths(NOW, -1) });

    await Promise.all(Array.from({ length: 5 }, () => api.expense.getByMonth({ month: NOW })));
    await api.expense.getByMonth({ month: NOW });
    const rows = (await rowsOf(user.id)).filter((r) => r.recurrenceId === id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ month: NOW, value: "99.90", quantity: null, paid: false });
  });

  it("sem término: materializa até o próximo mês e nunca além", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const { id } = await api.recurrence.create({ name: "Internet", category: "moradia", amountCents: 12_000, startMonth: NOW });
    expect(await occurrence(api, addMonths(NOW, 1), id)).toBeTruthy();
    expect(await occurrence(api, addMonths(NOW, 2), id)).toBeUndefined();
    expect(await occurrence(api, addMonths(NOW, 12), id)).toBeUndefined();
    expect(await occurrence(api, addMonths(NOW, -1), id)).toBeUndefined(); // antes do início
    expect(await rowsOf(user.id)).toHaveLength(1);
  });

  it("com término: nada depois do último mês", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const { id } = await api.recurrence.create({ name: "Empréstimo", category: "outro", amountCents: 50_000, startMonth: addMonths(NOW, -3), endMonth: NOW });
    expect(await occurrence(api, NOW, id)).toBeTruthy();
    expect(await occurrence(api, addMonths(NOW, 1), id)).toBeUndefined();
    expect(await occurrence(api, addMonths(NOW, -3), id)).toBeTruthy();
    await expect(
      api.recurrence.create({ name: "x", category: "outro", amountCents: 1, startMonth: NOW, endMonth: addMonths(NOW, -1) }),
    ).rejects.toThrow(/término/);
  });

  it("conta opcional; a conta precisa ser do usuário; aparece na tela do banco", async () => {
    const user = await createTestUser();
    const other = await createTestUser();
    const api = callerFor(user);
    const bank = await api.bank.create({ name: "Inter", debitBalance: 500 });
    const foreign = await callerFor(other).bank.create({ name: "Alheio" });
    await expect(
      api.recurrence.create({ name: "x", category: "outro", amountCents: 100, startMonth: NOW, bankId: foreign.id }),
    ).rejects.toThrow(/Conta não encontrada/);

    const { id } = await api.recurrence.create({ name: "Streaming", category: "lazer", amountCents: 3_990, startMonth: NOW, bankId: bank.id, paymentType: "debit" });
    const byBank = await api.expense.getByBank({ bankName: "Inter" });
    expect(byBank.filter((e) => e.recurrenceId === id).map((e) => e.month)).toEqual([NOW, addMonths(NOW, 1)]);
    // Ocorrência materializada não mexe no saldo
    expect((await api.bank.getById({ id: bank.id }))?.debitBalance).toBe("500.00");
    expect(byBank[0].bankId).toBe(bank.id);
  });

  it("excluir só esta: o mês não volta a ser materializado", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const { id } = await api.recurrence.create({ name: "Diarista", category: "moradia", amountCents: 20_000, startMonth: NOW });
    const occ = (await occurrence(api, NOW, id))!;
    await api.expense.delete({ id: occ.id });
    expect(await occurrence(api, NOW, id)).toBeUndefined();
    expect(await occurrence(api, NOW, id)).toBeUndefined();
    expect(await occurrence(api, addMonths(NOW, 1), id)).toBeTruthy();
  });

  it("editar esta e as próximas divide a regra; pagas e meses anteriores ficam", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const start = addMonths(NOW, -2);
    const { id } = await api.recurrence.create({ name: "Escola", category: "educacao", amountCents: 80_000, dayOfMonth: 5, startMonth: start });
    for (const m of [start, addMonths(NOW, -1), NOW, addMonths(NOW, 1)]) await api.expense.getByMonth({ month: m });
    const next = (await occurrence(api, addMonths(NOW, 1), id))!;
    await api.expense.update({ id: next.id, paid: true }); // paga adiantado

    const current = (await occurrence(api, NOW, id))!;
    await api.expense.update({ id: current.id, value: 850, date: `${NOW}-10T15:00:00.000Z`, scope: "thisAndFuture" });

    const rules = await api.recurrence.list();
    expect(rules).toHaveLength(2);
    const [old, created] = rules.sort((a, b) => a.id - b.id);
    expect(old).toMatchObject({ startMonth: start, endMonth: addMonths(NOW, -1), amountCents: 80_000 });
    expect(created).toMatchObject({ startMonth: NOW, endMonth: null, amountCents: 85_000, dayOfMonth: 10 });

    const rows = (await rowsOf(user.id)).filter((r) => r.recurrenceId != null);
    expect(rows.map((r) => [r.month, r.value, r.recurrenceId])).toEqual([
      [start, "800.00", old.id],
      [addMonths(NOW, -1), "800.00", old.id],
      [NOW, "850.00", created.id],
      [addMonths(NOW, 1), "800.00", created.id], // paga: valor mantido, mas segue a regra nova
    ]);
    // Não materializa de novo os meses que mudaram de regra
    await api.expense.getByMonth({ month: NOW });
    await api.expense.getByMonth({ month: addMonths(NOW, 1) });
    expect((await rowsOf(user.id)).filter((r) => r.recurrenceId != null)).toHaveLength(4);
  });

  it("editar esta e as próximas no 1º mês altera a própria regra", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const { id } = await api.recurrence.create({ name: "Plano", category: "saude", amountCents: 30_000, startMonth: NOW });
    const occ = (await occurrence(api, NOW, id))!;
    await api.expense.getByMonth({ month: addMonths(NOW, 1) });
    await api.expense.update({ id: occ.id, name: "Plano de saúde", scope: "thisAndFuture" });
    const rules = await api.recurrence.list();
    expect(rules).toHaveLength(1);
    expect(rules[0].name).toBe("Plano de saúde");
    expect((await rowsOf(user.id)).map((r) => r.name)).toEqual(["Plano de saúde", "Plano de saúde"]);
  });

  it("recurrence.update encurta o término e remove as ocorrências não pagas depois dele", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const { id } = await api.recurrence.create({ name: "Aluguel", category: "moradia", amountCents: 150_000, startMonth: NOW });
    await api.expense.getByMonth({ month: NOW });
    await api.expense.getByMonth({ month: addMonths(NOW, 1) });
    await api.recurrence.update({ id, fromMonth: NOW, endMonth: NOW });
    expect((await rowsOf(user.id)).map((r) => r.month)).toEqual([NOW]);
    expect(await occurrence(api, addMonths(NOW, 1), id)).toBeUndefined();
  });

  it("excluir esta e as próximas termina a regra; excluir todas mantém as pagas", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const start = addMonths(NOW, -1);
    const { id } = await api.recurrence.create({ name: "Revista", category: "lazer", amountCents: 1_500, startMonth: start });
    const first = (await occurrence(api, start, id))!;
    await api.expense.update({ id: first.id, paid: true });
    await api.expense.getByMonth({ month: addMonths(NOW, 1) });
    const current = (await occurrence(api, NOW, id))!;

    await api.expense.delete({ id: current.id, scope: "thisAndFuture" });
    expect((await api.recurrence.list())[0].endMonth).toBe(start);
    expect((await rowsOf(user.id)).map((r) => r.month)).toEqual([start]);
    expect(await occurrence(api, NOW, id)).toBeUndefined();

    const second = await api.recurrence.create({ name: "Jornal", category: "lazer", amountCents: 1_000, startMonth: start });
    const paid = (await occurrence(api, start, second.id))!;
    await api.expense.update({ id: paid.id, paid: true });
    const now = (await occurrence(api, NOW, second.id))!;
    await api.expense.delete({ id: now.id, scope: "all" });
    expect((await api.recurrence.list()).map((r) => r.id)).toEqual([id]);
    expect((await rowsOf(user.id)).filter((r) => r.recurrenceId === second.id).map((r) => r.month)).toEqual([start]);
  });

  it("outro usuário não altera nem exclui a regra", async () => {
    const owner = callerFor(await createTestUser());
    const intruder = callerFor(await createTestUser());
    const { id } = await owner.recurrence.create({ name: "Seguro", category: "outro", amountCents: 10_000, startMonth: NOW });
    await expect(intruder.recurrence.update({ id, amountCents: 1 })).rejects.toThrow(/não encontrada/);
    await expect(intruder.recurrence.delete({ id })).rejects.toThrow(/não encontrada/);
    expect(await intruder.recurrence.list()).toEqual([]);
    expect((await owner.recurrence.list())[0].amountCents).toBe(10_000);
  });
});

describeDb("planning.getDebts", () => {
  setupTestDb();

  it("restante de parcelamentos, recorrências com término e consignados; valor liberado", async () => {
    const user = await createTestUser();
    const api = callerFor(user);
    const asOf = "2026-12";
    await api.expense.create({ ...base, name: "TV", value: 449.9, month: "2026-11", paymentType: "credit", installments: { total: 4, amountMode: "total" } });
    const [nov] = await api.expense.getByMonth({ month: "2026-11" });
    await api.expense.update({ id: nov.id, paid: true });
    await api.recurrence.create({ name: "Empréstimo", category: "outro", amountCents: 50_000, startMonth: "2026-06", endMonth: "2027-03" });
    await api.recurrence.create({ name: "Netflix", category: "lazer", amountCents: 4_490, startMonth: "2026-01" }); // sem término: não é dívida
    await api.income.upsertDeduction({ description: "Consignado", nature: "consignado", amountCents: 30_000, startMonth: "2026-01", installmentTotal: 15 });

    const d = await api.planning.getDebts({ month: asOf });
    expect(d.installments).toHaveLength(1);
    expect(d.installments[0]).toMatchObject({ name: "TV", remainingCount: 3, remainingCents: 33_743, endMonth: "2027-02", freedFromMonth: "2027-03", installmentCents: 11_249 });
    expect(d.recurrences).toHaveLength(1);
    expect(d.recurrences[0]).toMatchObject({ name: "Empréstimo", remainingCount: 4, remainingCents: 200_000, freedFromMonth: "2027-04" });
    expect(d.deductions[0]).toMatchObject({ endMonth: "2027-03", remainingCount: 4, remainingCents: 120_000 });
    expect(d.totalRemainingCents).toBe(33_743 + 200_000 + 120_000);
    expect(d.freedSchedule).toEqual([
      { month: "2027-03", freedCents: 11_249, cumulativeFreedCents: 11_249 },
      { month: "2027-04", freedCents: 80_000, cumulativeFreedCents: 91_249 },
    ]);

    // Outro usuário não vê nada
    expect((await callerFor(await createTestUser()).planning.getDebts({ month: asOf })).totalRemainingCents).toBe(0);
  });
});

describeDb("backfills da Fase 3", () => {
  setupTestDb();

  it("liga bankId e agrupa parcelas antigas; duplicatas ficam sem grupo; nada é apagado", async () => {
    const db = (await getDb())!;
    const user = await createTestUser();
    const api = callerFor(user);
    const bank = await api.bank.create({ name: "Itaú" });
    const legacy = [
      ["Notebook", "2026-01", "1/3", "Itaú"],
      ["Notebook", "2026-02", "2/3", "Itaú"],
      ["Notebook", "2026-02", "2/3", "Itaú"], // duplicata
      ["Notebook", "2026-03", "3/3", "Itaú"],
      ["Avulsa", "2026-03", "2 unidades", null],
      ["Errada", "2026-03", "5/3", null],
    ] as const;
    for (const [name, month, quantity, bankName] of legacy) {
      await db.execute(sql`
        INSERT INTO expenses ("userId", name, category, value, date, month, quantity, bank)
        VALUES (${user.id}, ${name}, 'outro', '10.00', ${month + "-05"}, ${month}, ${quantity}, ${bankName})
      `);
    }
    await db.execute(sql`DELETE FROM app_migrations WHERE name IN ('2026-12-expenses-bankid', '2026-12-expenses-installments')`);
    await ensureSchema(process.env.TEST_DATABASE_URL!);

    const rows = await rowsOf(user.id);
    expect(rows).toHaveLength(6);
    const notebooks = rows.filter((r) => r.name === "Notebook");
    const grouped = notebooks.filter((r) => r.installmentGroupId != null);
    expect(grouped.map((r) => r.installmentNumber)).toEqual([1, 2, 3]);
    expect(new Set(grouped.map((r) => r.installmentGroupId)).size).toBe(1);
    expect(grouped.every((r) => r.installmentEndMonth === "2026-03" && r.installmentTotal === 3)).toBe(true);
    expect(notebooks.filter((r) => r.installmentGroupId == null)).toHaveLength(1);
    expect(rows.filter((r) => r.name !== "Notebook").every((r) => r.installmentGroupId == null)).toBe(true);
    expect(notebooks.every((r) => r.bankId === bank.id)).toBe(true);

    // O servidor chega ao mesmo grupo (fórmula determinística) para uma compra nova do app antigo
    const groupId = grouped[0].installmentGroupId;
    await api.expense.bulkCreate({ expenses: [{ name: "Notebook", category: "outro", value: 10, date: "2026-03-05", month: "2026-03", quantity: "3/3", bank: "Itaú" }] });
    expect(await rowsOf(user.id)).toHaveLength(6);

    // Rodar de novo não muda nada
    await db.execute(sql`DELETE FROM app_migrations WHERE name = '2026-12-expenses-installments'`);
    await ensureSchema(process.env.TEST_DATABASE_URL!);
    await ensureSchema(process.env.TEST_DATABASE_URL!);
    expect(await rowsOf(user.id)).toEqual(rows);
    expect((await rowsOf(user.id)).filter((r) => r.installmentGroupId === groupId)).toHaveLength(3);
  });
});
