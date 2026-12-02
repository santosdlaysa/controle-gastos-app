import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { User } from "../../drizzle/schema";
import { closeDb } from "../../server/db";
import { ensureSchema } from "../../server/db-migrate";
import { callerFor, describeDb } from "../helpers/test-db";

/**
 * Atualização de um banco no formato ANTIGO (branch `newapp`, como está em
 * produção) para o schema novo. Roda num banco local separado
 * (`orgenyx_legacy`, no mesmo container de testes): cria o schema antigo
 * (tests/fixtures/legacy-schema.sql), grava dados no formato antigo e aplica o
 * ensureSchema novo duas vezes.
 */

const LEGACY_DB = "orgenyx_legacy";
const BACKFILLS = [
  "2026-12-banks-iscredit-backfill",
  "2026-12-incomes-netref",
  "2026-12-expenses-bankid",
  "2026-12-expenses-installments",
  "2026-12-expenses-bankid-relink",
  "2026-12-budget-defaults",
];

/** Colunas que já existiam no schema antigo: não podem mudar com a migração. */
const LEGACY_COLUMNS: Record<string, string> = {
  users: `id, "openId", name, email, "loginMethod", "passwordHash", role`,
  expenses: `id, "userId", "clientId", name, category, value, date, month, quantity, paid, source, bank, "paymentType", "expenseType", "debtorId"`,
  incomes: `id, "userId", salary, vale, other`,
  budgets: `id, "userId", month, "totalBudget", "incomeOverride"`,
  category_budgets: `id, "userId", month, category, amount`,
  uber_earnings: `id, "userId", description, category, "entryType", value, date, month`,
  banks: `id, "userId", name, "creditLimit", "debitBalance", position`,
  password_reset_tokens: `id, email, code, "expiresAt", "usedAt"`,
  user_categories: `id, "userId", name, label, color, icon, "isDefault"`,
  debtors: `id, "userId", name, "totalOwed"`,
};

function legacyUrl(): string {
  const url = new URL(process.env.TEST_DATABASE_URL!);
  if (!["localhost", "127.0.0.1", "::1"].includes(url.hostname)) {
    throw new Error("TEST_DATABASE_URL deve apontar para um Postgres local");
  }
  url.pathname = `/${LEGACY_DB}`;
  return url.toString();
}

const FRESH_DB = "orgenyx_fresh";

/** Tabelas, colunas (tipo, nulo, padrão), índices e enums: o que importa para comparar dois schemas. */
async function describeSchema(sql: postgres.Sql) {
  const columns = await sql`
    SELECT table_name, column_name, data_type, udt_name, is_nullable, column_default, character_maximum_length, numeric_precision, numeric_scale
    FROM information_schema.columns WHERE table_schema = 'public'
    ORDER BY table_name, column_name`;
  const indexes = await sql`SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY tablename, indexname`;
  const enums = await sql`
    SELECT t.typname, array_agg(e.enumlabel ORDER BY e.enumlabel) AS labels
    FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid GROUP BY t.typname ORDER BY t.typname`;
  return { columns: [...columns], indexes: [...indexes], enums: [...enums] };
}

async function snapshotLegacy(sql: postgres.Sql): Promise<Record<string, unknown[]>> {
  const out: Record<string, unknown[]> = {};
  for (const [table, cols] of Object.entries(LEGACY_COLUMNS)) {
    out[table] = await sql.unsafe(`SELECT ${cols} FROM "${table}" ORDER BY id`);
  }
  return out;
}

async function seedLegacyData(sql: postgres.Sql) {
  const [a] = await sql`INSERT INTO users ("openId", name, email, "loginMethod", "passwordHash") VALUES ('email:a@legado.dev', 'Ana', 'a@legado.dev', 'email', 'hash-a') RETURNING id`;
  const [b] = await sql`INSERT INTO users ("openId", name, email, "loginMethod") VALUES ('email:b@legado.dev', 'Bia', 'b@legado.dev', 'email') RETURNING id`;

  const [nuA] = await sql`INSERT INTO banks ("userId", name, "creditLimit", position) VALUES (${a.id}, 'Nubank', 5000, 0) RETURNING id`;
  const [itau] = await sql`INSERT INTO banks ("userId", name, "debitBalance", position) VALUES (${a.id}, 'Itaú', 1500.75, 1) RETURNING id`;
  const [nuB] = await sql`INSERT INTO banks ("userId", name) VALUES (${b.id}, 'Nubank') RETURNING id`;

  const [debtor] = await sql`INSERT INTO debtors ("userId", name, "totalOwed") VALUES (${a.id}, 'João', 150) RETURNING id`;

  const exp = async (userId: number, row: Record<string, unknown>) => {
    const [r] = await sql`
      INSERT INTO expenses ("userId", name, category, value, date, month, quantity, paid, bank, "paymentType", "expenseType", "debtorId", "clientId")
      VALUES (${userId}, ${row.name as string}, ${(row.category as string) ?? "outro"}, ${row.value as number}, ${row.date as string},
        ${row.month as string}, ${(row.quantity as string) ?? null}, ${(row.paid as boolean) ?? false}, ${(row.bank as string) ?? null},
        ${(row.paymentType as string) ?? null}, ${(row.expenseType as string) ?? null}, ${(row.debtorId as number) ?? null},
        ${(row.clientId as string) ?? null})
      RETURNING id`;
    return r.id as number;
  };

  const ids = {
    note3: await exp(a.id, { name: "Notebook", value: 250, date: "2026-10-05T12:00:00.000Z", month: "2026-10", quantity: "3/10", bank: "Nubank", paymentType: "credit", clientId: "c-note3" }),
    note4: await exp(a.id, { name: "Notebook", value: 250, date: "2026-11-05T12:00:00.000Z", month: "2026-11", quantity: "4/10", bank: "Nubank", paymentType: "credit" }),
    // Duplicata criada por toque duplo no app antigo (mesma compra, mesma parcela)
    note4dup: await exp(a.id, { name: "Notebook", value: 250, date: "2026-11-05T12:00:00.000Z", month: "2026-11", quantity: "4/10", bank: "Nubank", paymentType: "credit" }),
    mercado: await exp(a.id, { name: "Mercado", category: "alimentacao", value: 123.45, date: "2026-11-10T12:00:00.000Z", month: "2026-11", bank: "Itaú", paymentType: "debit", expenseType: "variable", paid: true }),
    // Empréstimo sem conta (dinheiro): banco é opcional
    emprestimo: await exp(a.id, { name: "Empréstimo tio", value: 500, date: "2026-11-15T12:00:00.000Z", month: "2026-11", quantity: "2/12", expenseType: "fixed" }),
    academia: await exp(a.id, { name: "Academia", category: "saude", value: 99.9, date: "2026-11-01T12:00:00.000Z", month: "2026-11", quantity: "2", bank: "Inter" }),
    invalida: await exp(a.id, { name: "Inválida", value: 10, date: "2026-11-02T12:00:00.000Z", month: "2026-11", quantity: "5/3" }),
    uber: await exp(a.id, { name: "Corrida", category: "transporte", value: 32.1, date: "2026-11-03T12:00:00.000Z", month: "2026-11", debtorId: debtor.id }),
    noteB: await exp(b.id, { name: "Notebook", value: 250, date: "2026-10-05T12:00:00.000Z", month: "2026-10", quantity: "3/10", bank: "Nubank", paymentType: "credit" }),
  };

  await sql`INSERT INTO incomes ("userId", salary, vale, other, "updatedAt") VALUES (${a.id}, 5000, 800, 200, '2026-09-15 10:00:00')`;
  await sql`INSERT INTO budgets ("userId", month, "totalBudget") VALUES (${a.id}, '2026-10', 3000)`;
  await sql`INSERT INTO budgets ("userId", month, "totalBudget", "incomeOverride") VALUES (${a.id}, '2026-11', 3500, 6000)`;
  await sql`INSERT INTO budgets ("userId", month, "totalBudget") VALUES (${b.id}, '2026-11', 0)`;
  await sql`INSERT INTO category_budgets ("userId", month, category, amount) VALUES
    (${a.id}, '2026-10', 'alimentacao', 700), (${a.id}, '2026-11', 'alimentacao', 800), (${a.id}, '2026-11', 'lazer', 200)`;
  await sql`INSERT INTO uber_earnings ("userId", description, category, "entryType", value, date, month) VALUES
    (${a.id}, 'Corridas', 'corrida', 'ganho', 410.5, '2026-11-04', '2026-11')`;
  await sql`INSERT INTO user_categories ("userId", name, label, color, icon, "isDefault") VALUES
    (${a.id}, 'alimentacao', 'Alimentação', '#F59E0B', 'restaurant', true)`;
  await sql`INSERT INTO password_reset_tokens (email, code, "expiresAt") VALUES ('a@legado.dev', '123456', '2026-11-01 10:00:00')`;

  return { userA: a.id as number, userB: b.id as number, nuA: nuA.id as number, itau: itau.id as number, nuB: nuB.id as number, ids };
}

describeDb("atualização de banco no formato antigo (newapp → schema novo)", () => {
  let admin: postgres.Sql;
  let sql: postgres.Sql;
  let seed: Awaited<ReturnType<typeof seedLegacyData>>;
  let before: Record<string, unknown[]>;
  const originalUrl = process.env.DATABASE_URL;

  beforeAll(async () => {
    const url = legacyUrl();
    const adminUrl = new URL(url);
    adminUrl.pathname = "/postgres";
    admin = postgres(adminUrl.toString(), { onnotice: () => {} });
    await admin.unsafe(`DROP DATABASE IF EXISTS ${LEGACY_DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${LEGACY_DB}`);

    sql = postgres(url, { onnotice: () => {} });
    await sql.unsafe(readFileSync(path.join(__dirname, "../fixtures/legacy-schema.sql"), "utf8"));
    seed = await seedLegacyData(sql);
    before = await snapshotLegacy(sql);

    // Boot do servidor novo duas vezes seguidas sobre o banco antigo
    await ensureSchema(url);
    await ensureSchema(url);

    // As procedures passam a ler o banco migrado
    await closeDb();
    process.env.DATABASE_URL = url;
  });

  afterAll(async () => {
    await closeDb();
    process.env.DATABASE_URL = originalUrl;
    await sql?.end();
    await admin?.unsafe(`DROP DATABASE IF EXISTS ${LEGACY_DB} WITH (FORCE)`);
    await admin?.end();
  });

  it("preserva todas as linhas e colunas antigas (nada apagado nem alterado)", async () => {
    expect(await snapshotLegacy(sql)).toEqual(before);
    expect(before.expenses).toHaveLength(9);
  });

  it("o schema migrado é igual ao de um banco criado do zero (duas vezes seguidas)", async () => {
    const freshUrl = new URL(legacyUrl());
    freshUrl.pathname = `/${FRESH_DB}`;
    await admin.unsafe(`DROP DATABASE IF EXISTS ${FRESH_DB} WITH (FORCE)`);
    await admin.unsafe(`CREATE DATABASE ${FRESH_DB}`);
    await ensureSchema(freshUrl.toString());
    await ensureSchema(freshUrl.toString());
    const fresh = postgres(freshUrl.toString(), { onnotice: () => {} });
    try {
      expect(await describeSchema(sql)).toEqual(await describeSchema(fresh));
    } finally {
      await fresh.end();
      await admin.unsafe(`DROP DATABASE IF EXISTS ${FRESH_DB} WITH (FORCE)`);
    }
  });

  it("registra cada backfill uma única vez", async () => {
    const rows = await sql`SELECT name FROM app_migrations ORDER BY name`;
    expect(rows.map((r) => r.name)).toEqual(expect.arrayContaining(BACKFILLS));
    expect(new Set(rows.map((r) => r.name)).size).toBe(rows.length);
  });

  it("marca como cartão o banco que já teve despesa no crédito", async () => {
    const rows = await sql`SELECT id, "isCredit" FROM banks ORDER BY id`;
    expect(rows.map((r) => [r.id, r.isCredit])).toEqual([
      [seed.nuA, true],
      [seed.itau, false],
      [seed.nuB, true],
    ]);
  });

  it("liga as despesas à conta pelo nome, do próprio usuário; sem conta continua sem conta", async () => {
    const rows = await sql`SELECT id, "bankId" FROM expenses ORDER BY id`;
    const bankOf = Object.fromEntries(rows.map((r) => [r.id, r.bankId]));
    const { ids } = seed;
    expect(bankOf[ids.note3]).toBe(seed.nuA);
    expect(bankOf[ids.note4]).toBe(seed.nuA);
    expect(bankOf[ids.mercado]).toBe(seed.itau);
    expect(bankOf[ids.emprestimo]).toBeNull();
    expect(bankOf[ids.academia]).toBeNull(); // "Inter" nunca foi cadastrado
    expect(bankOf[ids.noteB]).toBe(seed.nuB);
  });

  it("agrupa parcelas antigas (n/m) sem duplicar: duplicata e textos inválidos ficam sem grupo", async () => {
    const rows = await sql`
      SELECT id, "installmentGroupId" AS gid, "installmentNumber" AS n, "installmentTotal" AS m, "installmentEndMonth" AS "end"
      FROM expenses ORDER BY id`;
    const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
    const { ids } = seed;

    expect(byId[ids.note3]).toMatchObject({ n: 3, m: 10, end: "2027-05" });
    expect(byId[ids.note4]).toMatchObject({ gid: byId[ids.note3].gid, n: 4, m: 10, end: "2027-05" });
    expect(byId[ids.note4dup].gid).toBeNull();
    expect(byId[ids.emprestimo]).toMatchObject({ n: 2, m: 12, end: "2027-09" });
    expect(byId[ids.academia].gid).toBeNull();
    expect(byId[ids.invalida].gid).toBeNull();
    // Mesma compra de outro usuário é outro grupo
    expect(byId[ids.noteB].gid).not.toBe(byId[ids.note3].gid);

    // O índice único das parcelas continua válido
    const dup = await sql`
      SELECT "installmentGroupId", "installmentNumber", count(*) FROM expenses
      WHERE "installmentGroupId" IS NOT NULL GROUP BY 1, 2 HAVING count(*) > 1`;
    expect(dup).toHaveLength(0);
  });

  it("renda antiga vira perfil no modo líquido com o mês de referência; orçamento vira padrão", async () => {
    const [inc] = await sql`SELECT salary, "salaryMode", "netReferenceMonth" FROM incomes WHERE "userId" = ${seed.userA}`;
    expect(inc).toEqual({ salary: "5000.00", salaryMode: "net", netReferenceMonth: "2026-09" });

    const defaults = await sql`SELECT "userId", "totalBudget" FROM budget_defaults ORDER BY "userId"`;
    expect(defaults.map((d) => [d.userId, d.totalBudget])).toEqual([[seed.userA, "3500.00"]]);
    const cats = await sql`SELECT category, amount FROM category_budget_defaults WHERE "userId" = ${seed.userA} ORDER BY category`;
    expect(cats.map((c) => [c.category, c.amount])).toEqual([
      ["alimentacao", "800.00"],
      ["lazer", "200.00"],
    ]);
  });

  it("um novo boot não muda nada (backfills não rodam de novo)", async () => {
    // O usuário corrige a conta depois da migração; o boot seguinte respeita
    await sql`UPDATE banks SET "isCredit" = false WHERE id = ${seed.nuA}`;
    await sql`UPDATE expenses SET "bankId" = NULL WHERE id = ${seed.ids.mercado}`;
    const snap = async () => ({
      expenses: await sql`SELECT * FROM expenses ORDER BY id`,
      banks: await sql`SELECT * FROM banks ORDER BY id`,
      incomes: await sql`SELECT * FROM incomes ORDER BY id`,
      budget_defaults: await sql`SELECT * FROM budget_defaults ORDER BY id`,
      category_budget_defaults: await sql`SELECT * FROM category_budget_defaults ORDER BY id`,
    });
    const s1 = await snap();
    await ensureSchema(legacyUrl());
    expect(await snap()).toEqual(s1);
    await sql`UPDATE banks SET "isCredit" = true WHERE id = ${seed.nuA}`;
    await sql`UPDATE expenses SET "bankId" = ${seed.itau} WHERE id = ${seed.ids.mercado}`;
  });

  it("as telas novas leem os dados antigos pelas procedures", async () => {
    const [userA] = (await sql`SELECT * FROM users WHERE id = ${seed.userA}`) as unknown as User[];
    const api = callerFor(userA);

    const nov = await api.expense.getByMonth({ month: "2026-11" });
    expect(nov.map((e) => e.name).sort()).toEqual(["Academia", "Corrida", "Empréstimo tio", "Inválida", "Mercado", "Notebook", "Notebook"]);
    expect(nov.find((e) => e.name === "Mercado")).toMatchObject({ value: "123.45", bank: "Itaú", paid: true });

    // Orçamento do mês antigo continua; o último vira padrão para os meses sem ajuste
    expect((await api.budget.get({ month: "2026-11" })).resolved).toMatchObject({ totalBudgetCents: 350_000 });
    expect((await api.budget.get({ month: "2027-02" })).resolved).toMatchObject({ totalBudgetCents: 350_000 });

    // Renda antiga: salário = líquido, outros = renda fixa, valor específico do mês vence
    expect(await api.income.getSummary({ month: "2026-11" })).toMatchObject({
      netSalaryCents: 500_000,
      otherCents: 20_000,
      overrideCents: 600_000,
      baseCents: 600_000,
    });

    const projection = await api.planning.getProjection({ months: 3 });
    expect(projection.realBalanceCents).toBe(150_075);

    // Parcelas antigas aparecem como dívida (inclusive a sem conta)
    const debts = await api.planning.getDebts();
    expect(debts.installments.map((g) => g.name).sort()).toEqual(["Empréstimo tio", "Notebook"]);

    // Usuário B continua isolado
    const [userB] = (await sql`SELECT * FROM users WHERE id = ${seed.userB}`) as unknown as User[];
    const nB = await callerFor(userB).expense.getByMonth({ month: "2026-11" });
    expect(nB).toEqual([]);
  });
});
