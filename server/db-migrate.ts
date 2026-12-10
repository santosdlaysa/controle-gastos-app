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

    // ─── Fase 3: recorrência e parcelas ────────────────────────────────────
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "bankId" integer`;
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "installmentGroupId" varchar(36)`;
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "installmentNumber" smallint`;
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "installmentTotal" smallint`;
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "installmentEndMonth" varchar(7)`;
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "recurrenceId" integer`;
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "paidWithBenefit" boolean NOT NULL DEFAULT false`;
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "invoiceMonth" varchar(7)`;
    await sql`ALTER TABLE expenses ADD COLUMN IF NOT EXISTS "invoiceMonthOverride" varchar(7)`;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS expenses_installment_idx
      ON expenses ("installmentGroupId", "installmentNumber") WHERE "installmentGroupId" IS NOT NULL
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS expenses_recurrence_month_idx
      ON expenses ("recurrenceId", month) WHERE "recurrenceId" IS NOT NULL
    `;
    await sql`CREATE INDEX IF NOT EXISTS expenses_user_month_idx ON expenses ("userId", month)`;
    await sql`CREATE INDEX IF NOT EXISTS expenses_user_bank_idx ON expenses ("userId", "bankId")`;

    await sql`
      CREATE TABLE IF NOT EXISTS expense_recurrences (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        name varchar(255) NOT NULL,
        category varchar(100) NOT NULL,
        amount numeric(12,2) NOT NULL,
        "amountIsEstimate" boolean NOT NULL DEFAULT false,
        "dayOfMonth" smallint,
        "startMonth" varchar(7) NOT NULL,
        "endMonth" varchar(7),
        "paymentType" payment_type,
        "paidWithBenefit" boolean NOT NULL DEFAULT false,
        "bankId" integer,
        "expenseType" expense_type NOT NULL DEFAULT 'fixed',
        active boolean NOT NULL DEFAULT true,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`CREATE INDEX IF NOT EXISTS expense_recurrences_user_idx ON expense_recurrences ("userId")`;
    // "Excluir só esta" ocorrência: o mês não volta a ser materializado
    await sql`
      CREATE TABLE IF NOT EXISTS expense_recurrence_skips (
        "recurrenceId" integer NOT NULL,
        month varchar(7) NOT NULL,
        PRIMARY KEY ("recurrenceId", month)
      )
    `;

    // Liga as despesas à conta pelo id (o texto "bank" continua gravado)
    await runOnce("2026-12-expenses-bankid", (tx) => tx`
      UPDATE expenses e SET "bankId" = b.id
      FROM banks b
      WHERE e."bankId" IS NULL AND e.bank IS NOT NULL AND b."userId" = e."userId" AND b.name = e.bank
    `);

    // Parcelas antigas ("n/m" em quantity) ganham grupo estável. O id do grupo
    // é determinístico (mesma fórmula de expense-db.ts#resolveInstallmentGroup).
    // Duplicatas (mesmo grupo e mesmo n): só a de menor id recebe os campos;
    // as demais ficam sem grupo. Nada é apagado.
    await runOnce("2026-12-expenses-installments", (tx) => tx`
      WITH parsed AS (
        SELECT id, "userId", name, bank, month,
          (regexp_match(quantity, '^\\s*(\\d{1,3})\\s*/\\s*(\\d{1,3})\\s*$'))[1]::int AS n,
          (regexp_match(quantity, '^\\s*(\\d{1,3})\\s*/\\s*(\\d{1,3})\\s*$'))[2]::int AS m
        FROM expenses
        WHERE "installmentGroupId" IS NULL
          AND quantity ~ '^\\s*\\d{1,3}\\s*/\\s*\\d{1,3}\\s*$'
          AND month ~ '^\\d{4}-(0[1-9]|1[0-2])$'
      ),
      valid AS (
        SELECT *, to_char(to_date(month || '-01', 'YYYY-MM-DD') - make_interval(months => n - 1), 'YYYY-MM') AS start_month
        FROM parsed WHERE n >= 1 AND n <= m
      ),
      keyed AS (
        SELECT *, md5("userId"::text || '|' || lower(trim(name)) || '|' || m::text || '|' || start_month || '|' || coalesce(bank, '')) AS h
        FROM valid
      ),
      grouped AS (
        SELECT *,
          substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-' || substr(h, 13, 4) || '-' || substr(h, 17, 4) || '-' || substr(h, 21, 12) AS gid,
          ROW_NUMBER() OVER (PARTITION BY h, n ORDER BY id) AS rn
        FROM keyed
      )
      UPDATE expenses e SET
        "installmentGroupId" = g.gid,
        "installmentNumber" = g.n,
        "installmentTotal" = g.m,
        "installmentEndMonth" = to_char(to_date(g.start_month || '-01', 'YYYY-MM-DD') + make_interval(months => g.m - 1), 'YYYY-MM')
      FROM grouped g
      WHERE e.id = g.id AND g.rn = 1
        AND NOT EXISTS (
          SELECT 1 FROM expenses x WHERE x."installmentGroupId" = g.gid AND x."installmentNumber" = g.n
        )
    `);

    // ─── Fase 4: cartões e faturas ─────────────────────────────────────────
    await sql`ALTER TABLE banks ADD COLUMN IF NOT EXISTS "closingDay" smallint`;
    await sql`ALTER TABLE banks ADD COLUMN IF NOT EXISTS "dueDay" smallint`;
    await sql`ALTER TABLE banks ADD COLUMN IF NOT EXISTS "balanceUpdatedAt" timestamp`;
    // Fora de transação (autocommit): ADD VALUE não pode ser usado no mesmo bloco
    await sql`ALTER TYPE expense_source ADD VALUE IF NOT EXISTS 'import'`;

    await sql`
      CREATE TABLE IF NOT EXISTS credit_card_invoices (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        "bankId" integer NOT NULL,
        competence varchar(7) NOT NULL,
        status varchar(8) NOT NULL DEFAULT 'open',
        "totalAmount" numeric(12,2),
        "paidAmount" numeric(12,2) NOT NULL DEFAULT 0,
        "paymentBankId" integer,
        "closingDate" date,
        "dueDate" date,
        "paidAt" timestamp,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS cc_invoices_user_bank_comp_idx
      ON credit_card_invoices ("userId", "bankId", competence)
    `;

    await sql`
      CREATE TABLE IF NOT EXISTS credit_card_payments (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        "invoiceId" integer NOT NULL,
        amount numeric(12,2) NOT NULL,
        "paymentBankId" integer,
        "balanceApplied" boolean NOT NULL DEFAULT false,
        "paidAt" date NOT NULL,
        "clientRequestId" varchar(64) NOT NULL,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`ALTER TABLE credit_card_payments ADD COLUMN IF NOT EXISTS "balanceApplied" boolean NOT NULL DEFAULT false`;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS cc_payments_user_req_idx
      ON credit_card_payments ("userId", "clientRequestId")
    `;
    await sql`CREATE INDEX IF NOT EXISTS cc_payments_invoice_idx ON credit_card_payments ("invoiceId")`;

    await sql`
      CREATE TABLE IF NOT EXISTS card_credits (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        "bankId" integer NOT NULL,
        competence varchar(7) NOT NULL,
        kind varchar(10) NOT NULL,
        amount numeric(12,2) NOT NULL,
        description varchar(255) NOT NULL,
        "relatedExpenseId" integer,
        "clientId" varchar(128),
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`ALTER TABLE card_credits ADD COLUMN IF NOT EXISTS "clientId" varchar(128)`;
    await sql`
      CREATE INDEX IF NOT EXISTS card_credits_user_bank_comp_idx
      ON card_credits ("userId", "bankId", competence)
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS card_credits_user_client_idx
      ON card_credits ("userId", "clientId") WHERE "clientId" IS NOT NULL
    `;

    // Religa pelo nome as despesas que ficaram sem bankId (conta excluída e
    // recriada com o mesmo nome depois do backfill da Fase 3). Só preenche nulos.
    await runOnce("2026-12-expenses-bankid-relink", (tx) => tx`
      UPDATE expenses e SET "bankId" = b.id
      FROM banks b
      WHERE e."bankId" IS NULL AND e.bank IS NOT NULL AND b."userId" = e."userId" AND b.name = e.bank
    `);

    // ─── Fase 6: orçamento padrão (todo mês) + ajuste do mês ─────────────────
    await sql`
      CREATE TABLE IF NOT EXISTS budget_defaults (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL UNIQUE,
        "totalBudget" numeric(12,2),
        "variableBudget" numeric(12,2),
        "safetyMargin" numeric(12,2) NOT NULL DEFAULT 0,
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`
      CREATE TABLE IF NOT EXISTS category_budget_defaults (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        category varchar(100) NOT NULL,
        amount numeric(12,2) NOT NULL,
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS cat_budget_defaults_user_cat_idx
      ON category_budget_defaults ("userId", category)
    `;
    // NULL = usa o padrão
    await sql`ALTER TABLE budgets ADD COLUMN IF NOT EXISTS "variableBudget" numeric(12,2)`;

    // O orçamento era só por mês e "sumia" ao virar o mês: o último limite
    // total (> 0) e os últimos limites por categoria viram o padrão. Só para
    // quem ainda não tem padrão; não apaga nem altera os meses.
    await runOnce("2026-12-budget-defaults", async (tx) => {
      await tx`
        INSERT INTO budget_defaults ("userId", "totalBudget")
        SELECT DISTINCT ON (b."userId") b."userId", b."totalBudget"
        FROM budgets b
        WHERE b."totalBudget" > 0
          AND NOT EXISTS (SELECT 1 FROM budget_defaults d WHERE d."userId" = b."userId")
        ORDER BY b."userId", b.month DESC
        ON CONFLICT ("userId") DO NOTHING
      `;
      await tx`
        INSERT INTO category_budget_defaults ("userId", category, amount)
        SELECT c."userId", c.category, c.amount
        FROM category_budgets c
        JOIN (
          SELECT "userId", max(month) AS month FROM category_budgets WHERE amount > 0 GROUP BY "userId"
        ) last ON last."userId" = c."userId" AND last.month = c.month
        WHERE c.amount > 0
          AND NOT EXISTS (SELECT 1 FROM category_budget_defaults d WHERE d."userId" = c."userId")
        ON CONFLICT ("userId", category) DO NOTHING
      `;
    });

    // ─── Fase 7: metas financeiras ───────────────────────────────────────────
    await sql`
      CREATE TABLE IF NOT EXISTS financial_goals (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        name varchar(120) NOT NULL,
        "targetAmount" numeric(12,2) NOT NULL,
        "targetMonth" varchar(7),
        "bankId" integer,
        priority smallint NOT NULL DEFAULT 0,
        status varchar(10) NOT NULL DEFAULT 'active',
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "updatedAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`ALTER TABLE financial_goals ADD COLUMN IF NOT EXISTS kind varchar(20) NOT NULL DEFAULT 'other'`;
    await sql`ALTER TABLE financial_goals ADD COLUMN IF NOT EXISTS icon varchar(40)`;
    await sql`ALTER TABLE financial_goals ADD COLUMN IF NOT EXISTS "initialAmount" numeric(12,2) NOT NULL DEFAULT 0`;
    await sql`ALTER TABLE financial_goals ADD COLUMN IF NOT EXISTS "plannedMonthly" numeric(12,2)`;
    await sql`CREATE INDEX IF NOT EXISTS financial_goals_user_idx ON financial_goals ("userId")`;

    await sql`
      CREATE TABLE IF NOT EXISTS goal_contributions (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        "goalId" integer NOT NULL,
        amount numeric(12,2) NOT NULL,
        competence varchar(7) NOT NULL,
        date date NOT NULL,
        "fromBankId" integer,
        "toBankId" integer,
        note varchar(255),
        "clientRequestId" varchar(64) NOT NULL,
        "createdAt" timestamp NOT NULL DEFAULT now()
      )
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS goal_contrib_user_req_idx
      ON goal_contributions ("userId", "clientRequestId")
    `;
    await sql`CREATE INDEX IF NOT EXISTS goal_contrib_goal_idx ON goal_contributions ("goalId")`;

    await sql`
      CREATE TABLE IF NOT EXISTS goal_monthly_targets (
        id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
        "userId" integer NOT NULL,
        "goalId" integer NOT NULL,
        competence varchar(7) NOT NULL,
        amount numeric(12,2) NOT NULL
      )
    `;
    await sql`
      CREATE UNIQUE INDEX IF NOT EXISTS goal_targets_goal_comp_idx
      ON goal_monthly_targets ("goalId", competence)
    `;

    console.log("[db-migrate] Schema OK");
  } catch (err) {
    console.error("[db-migrate] Falha ao aplicar schema:", err);
    throw err;
  } finally {
    await sql.end();
  }
}
