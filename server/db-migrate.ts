import postgres from "postgres";
import { pgSslOption } from "./db";

/**
 * Cria todas as tabelas e tipos do schema se não existirem.
 * Seguro rodar a cada startup — usa IF NOT EXISTS em tudo.
 *
 * Regras: mudanças só ADITIVAS e idempotentes. Backfills de dados rodam uma
 * única vez, registrados em app_migrations (ver runOnce).
 */
export async function ensureSchema(databaseUrl: string): Promise<void> {
  const sql = postgres(databaseUrl, { ssl: pgSslOption(databaseUrl), onnotice: () => {} });

  /** Executa um backfill de dados uma única vez por banco. */
  const runOnce = async (name: string, fn: (tx: postgres.TransactionSql) => Promise<unknown>) => {
    await sql.begin(async (tx) => {
      const inserted = await tx`
        INSERT INTO app_migrations (name) VALUES (${name})
        ON CONFLICT (name) DO NOTHING
        RETURNING name
      `;
      if (inserted.length > 0) await fn(tx);
    });
  };

  try {
    // Registro de backfills já executados
    await sql`
      CREATE TABLE IF NOT EXISTS app_migrations (
        name varchar(100) PRIMARY KEY,
        "appliedAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    // Enums
    await sql`
      DO $$ BEGIN
        CREATE TYPE role AS ENUM ('user', 'admin');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$
    `;

    await sql`
      DO $$ BEGIN
        CREATE TYPE expense_category AS ENUM ('transporte', 'alimentacao', 'moradia', 'saude', 'educacao', 'lazer', 'outro');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$
    `;

    await sql`
      DO $$ BEGIN
        CREATE TYPE expense_source AS ENUM ('manual', 'pluggy', 'nubank');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$
    `;

    // users
    await sql`
      CREATE TABLE IF NOT EXISTS users (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "openId" varchar(64) NOT NULL UNIQUE,
        name text,
        email varchar(320),
        "loginMethod" varchar(64),
        "passwordHash" varchar(255),
        role role NOT NULL DEFAULT 'user',
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now(),
        "lastSignedIn" timestamp NOT NULL DEFAULT now()
      )
    `;

    // Garante coluna passwordHash em tabelas pré-existentes sem ela
    await sql`
      ALTER TABLE users ADD COLUMN IF NOT EXISTS "passwordHash" varchar(255)
    `;

    // expenses
    await sql`
      CREATE TABLE IF NOT EXISTS expenses (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        "clientId" varchar(128),
        name varchar(255) NOT NULL,
        category expense_category NOT NULL,
        value numeric(10,2) NOT NULL,
        date varchar(30) NOT NULL,
        month varchar(7) NOT NULL,
        quantity varchar(20),
        paid boolean DEFAULT false,
        source expense_source DEFAULT 'manual',
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS expenses_user_client_idx
      ON expenses ("userId", "clientId")
    `;

    // incomes
    await sql`
      CREATE TABLE IF NOT EXISTS incomes (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL UNIQUE,
        salary numeric(10,2) DEFAULT '0',
        vale numeric(10,2) DEFAULT '0',
        other numeric(10,2) DEFAULT '0',
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    // budgets
    await sql`
      CREATE TABLE IF NOT EXISTS budgets (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        month varchar(7) NOT NULL,
        "totalBudget" numeric(10,2) DEFAULT '0',
        "incomeOverride" numeric(10,2),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS budgets_user_month_idx
      ON budgets ("userId", month)
    `;

    // category_budgets
    await sql`
      CREATE TABLE IF NOT EXISTS category_budgets (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        month varchar(7) NOT NULL,
        category expense_category NOT NULL,
        amount numeric(10,2) NOT NULL,
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS cat_budgets_user_month_cat_idx
      ON category_budgets ("userId", month, category)
    `;

    // uber_earnings
    await sql`
      CREATE TABLE IF NOT EXISTS uber_earnings (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        description varchar(255) NOT NULL,
        category varchar(50) NOT NULL,
        "entryType" varchar(10) DEFAULT 'ganho',
        value numeric(10,2) NOT NULL,
        date varchar(30) NOT NULL,
        month varchar(7) NOT NULL,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    // banks
    await sql`
      CREATE TABLE IF NOT EXISTS banks (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        name varchar(100) NOT NULL,
        "creditLimit" numeric(10,2),
        "debitBalance" numeric(10,2),
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    await sql`ALTER TABLE banks ADD COLUMN IF NOT EXISTS "creditLimit" numeric(10,2)`;
    await sql`ALTER TABLE banks ADD COLUMN IF NOT EXISTS "debitBalance" numeric(10,2)`;
    await sql`ALTER TABLE banks ADD COLUMN IF NOT EXISTS "createdAt" timestamp NOT NULL DEFAULT now()`;
    await sql`ALTER TABLE banks ADD COLUMN IF NOT EXISTS "isCredit" boolean NOT NULL DEFAULT false`;
    await sql`ALTER TABLE banks ADD COLUMN IF NOT EXISTS position integer NOT NULL DEFAULT 0`;

    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS banks_user_name_idx
      ON banks ("userId", name)
    `;

    // Garante colunas bank e paymentType em expenses pré-existentes
    await sql`
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS bank varchar(100)
    `;

    await sql`
      DO $$ BEGIN
        CREATE TYPE payment_type AS ENUM ('debit', 'credit');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$
    `;

    await sql`
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "paymentType" payment_type
    `;

    await sql`
      DO $$ BEGIN
        CREATE TYPE expense_type AS ENUM ('fixed', 'variable');
      EXCEPTION WHEN duplicate_object THEN NULL;
      END $$
    `;

    await sql`
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "expenseType" expense_type
    `;

    // Marca bancos que já tiveram despesa no crédito. Antes rodava a cada boot
    // (e desfazia a escolha do usuário); agora roda uma única vez.
    await runOnce("2026-12-banks-iscredit-backfill", (tx) => tx`
      UPDATE banks b SET "isCredit" = true
      WHERE EXISTS (
        SELECT 1 FROM expenses e
        WHERE e.bank = b.name AND e."userId" = b."userId" AND e."paymentType" = 'credit'
      )
    `);

    // password_reset_tokens
    await sql`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        email varchar(320) NOT NULL,
        code varchar(6) NOT NULL,
        "expiresAt" timestamp NOT NULL,
        "usedAt" timestamp,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    // Código de reset guardado como hash (HMAC) + limite de tentativas.
    // "code" deixa de ser obrigatório: tokens novos gravam só o hash.
    await sql`ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS "codeHash" varchar(64)`;
    await sql`ALTER TABLE password_reset_tokens ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0`;
    await sql`ALTER TABLE password_reset_tokens ALTER COLUMN code DROP NOT NULL`;
    await sql`
      CREATE INDEX IF NOT EXISTS password_reset_tokens_email_idx
      ON password_reset_tokens (email)
    `;

    // user_categories table
    await sql`
      CREATE TABLE IF NOT EXISTS user_categories (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        name varchar(100) NOT NULL,
        label varchar(100) NOT NULL,
        color varchar(7) NOT NULL DEFAULT '#6B7280',
        icon varchar(50) NOT NULL DEFAULT 'category',
        "isDefault" boolean DEFAULT false,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS user_categories_user_name_idx
      ON user_categories ("userId", name)
    `;

    // Migrate expenses.category from enum to varchar
    await sql`
      ALTER TABLE expenses ALTER COLUMN category TYPE varchar(100) USING category::text
    `.catch(() => {});

    // Migrate category_budgets.category from enum to varchar
    await sql`
      ALTER TABLE category_budgets ALTER COLUMN category TYPE varchar(100) USING category::text
    `.catch(() => {});

    // debtors
    await sql`
      CREATE TABLE IF NOT EXISTS debtors (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        name varchar(100) NOT NULL,
        "totalOwed" numeric(10,2) NOT NULL DEFAULT 0,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;

    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS debtors_user_name_idx
      ON debtors ("userId", name)
    `;

    // Garante coluna debtorId em expenses pré-existentes
    await sql`
      ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "debtorId" integer
    `;

    // Colunas antes garantidas por migration.applyMigrations (removida do app)
    await sql`ALTER TABLE budgets ADD COLUMN IF NOT EXISTS "incomeOverride" numeric(10,2)`;
    await sql`ALTER TABLE uber_earnings ADD COLUMN IF NOT EXISTS "entryType" varchar(10) DEFAULT 'ganho'`;

    // Saldo bancário centralizado no servidor: indica se o valor desta despesa
    // de débito já foi descontado de banks."debitBalance" (para estornar
    // exatamente o que foi aplicado ao editar/excluir).
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "balanceApplied" boolean NOT NULL DEFAULT false`;

    // ─── Fase 2: renda detalhada ───────────────────────────────────────────
    // incomes continua com 1 linha por usuário. salary = líquido que cai na
    // conta; vale = benefício restrito (fora do saldo); other = renda fixa.
    await sql`ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "grossSalary" numeric(12,2)`;
    await sql`ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "salaryMode" varchar(5) NOT NULL DEFAULT 'net'`;
    await sql`ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "netReferenceMonth" varchar(7)`;
    await sql`ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "salaryDay" smallint`;
    await sql`ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "salaryBankId" integer`;
    await sql`ALTER TABLE incomes ADD COLUMN IF NOT EXISTS "benefitDay" smallint`;
    await runOnce("2026-12-incomes-netref", (tx) => tx`
      UPDATE incomes SET "netReferenceMonth" = to_char("updatedAt", 'YYYY-MM')
      WHERE "netReferenceMonth" IS NULL
    `);

    // Descontos em folha: nunca viram despesa, só alteram o salário líquido.
    await sql`
      CREATE TABLE IF NOT EXISTS payroll_deductions (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        description varchar(100) NOT NULL,
        nature varchar(12) NOT NULL,
        amount numeric(12,2) NOT NULL,
        "startMonth" varchar(7) NOT NULL,
        "endMonth" varchar(7),
        "installmentTotal" smallint,
        status varchar(8) NOT NULL DEFAULT 'active',
        notes varchar(255),
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS payroll_deductions_user_idx ON payroll_deductions ("userId")`;

    // Receitas recorrentes, extras e extraordinárias.
    // "appliedBankId": conta em que o recebimento foi somado ao saldo (para
    // estornar exatamente o que foi aplicado, mesmo se bankId mudar depois).
    await sql`
      CREATE TABLE IF NOT EXISTS revenues (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        description varchar(120) NOT NULL,
        kind varchar(14) NOT NULL,
        amount numeric(12,2) NOT NULL,
        "isEstimate" boolean NOT NULL DEFAULT false,
        "isRestricted" boolean NOT NULL DEFAULT false,
        "bankId" integer,
        competence varchar(7),
        "expectedDate" date,
        "receivedDate" date,
        "receivedAmount" numeric(12,2),
        "appliedBankId" integer,
        "startMonth" varchar(7),
        "endMonth" varchar(7),
        "dayOfMonth" smallint,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`ALTER TABLE revenues ADD COLUMN IF NOT EXISTS "appliedBankId" integer`;
    await sql`CREATE INDEX IF NOT EXISTS revenues_user_idx ON revenues ("userId")`;

    await sql`
      CREATE TABLE IF NOT EXISTS revenue_receipts (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        "revenueId" integer NOT NULL,
        competence varchar(7) NOT NULL,
        "receivedDate" date NOT NULL,
        amount numeric(12,2) NOT NULL,
        "appliedBankId" integer,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`ALTER TABLE revenue_receipts ADD COLUMN IF NOT EXISTS "appliedBankId" integer`;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS revenue_receipts_rev_comp_idx
      ON revenue_receipts ("revenueId", competence)
    `;
    await sql`CREATE INDEX IF NOT EXISTS revenue_receipts_user_idx ON revenue_receipts ("userId")`;

    console.log("[db-migrate] Schema OK");
  } catch (err) {
    console.error("[db-migrate] Falha ao aplicar schema:", err);
    throw err;
  } finally {
    await sql.end();
  }
}
