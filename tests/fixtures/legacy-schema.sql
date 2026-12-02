-- Schema da branch `newapp` (antes da evolução), como ele existe em produção.
-- Reproduz o estado final do server/db-migrate.ts antigo: enums, tabelas,
-- colunas e índices. Usado só pelo teste de atualização do banco antigo
-- (tests/integration/legacy-upgrade.int.test.ts), num banco local separado.

CREATE TYPE role AS ENUM ('user', 'admin');
CREATE TYPE expense_category AS ENUM ('transporte', 'alimentacao', 'moradia', 'saude', 'educacao', 'lazer', 'outro');
CREATE TYPE expense_source AS ENUM ('manual', 'pluggy', 'nubank');
CREATE TYPE payment_type AS ENUM ('debit', 'credit');
CREATE TYPE expense_type AS ENUM ('fixed', 'variable');

CREATE TABLE users (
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
);

CREATE TABLE expenses (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  "clientId" varchar(128),
  name varchar(255) NOT NULL,
  category varchar(100) NOT NULL,
  value numeric(10,2) NOT NULL,
  date varchar(30) NOT NULL,
  month varchar(7) NOT NULL,
  quantity varchar(20),
  paid boolean DEFAULT false,
  source expense_source DEFAULT 'manual',
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now(),
  bank varchar(100),
  "paymentType" payment_type,
  "expenseType" expense_type,
  "debtorId" integer
);
CREATE UNIQUE INDEX expenses_user_client_idx ON expenses ("userId", "clientId");

CREATE TABLE incomes (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL UNIQUE,
  salary numeric(10,2) DEFAULT '0',
  vale numeric(10,2) DEFAULT '0',
  other numeric(10,2) DEFAULT '0',
  "updatedAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE budgets (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  month varchar(7) NOT NULL,
  "totalBudget" numeric(10,2) DEFAULT '0',
  "incomeOverride" numeric(10,2),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX budgets_user_month_idx ON budgets ("userId", month);

CREATE TABLE category_budgets (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  month varchar(7) NOT NULL,
  category varchar(100) NOT NULL,
  amount numeric(10,2) NOT NULL,
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX cat_budgets_user_month_cat_idx ON category_budgets ("userId", month, category);

CREATE TABLE uber_earnings (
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
);

CREATE TABLE banks (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  name varchar(100) NOT NULL,
  "creditLimit" numeric(10,2),
  "debitBalance" numeric(10,2),
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "isCredit" boolean NOT NULL DEFAULT false,
  position integer NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX banks_user_name_idx ON banks ("userId", name);

CREATE TABLE password_reset_tokens (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  email varchar(320) NOT NULL,
  code varchar(6) NOT NULL,
  "expiresAt" timestamp NOT NULL,
  "usedAt" timestamp,
  "createdAt" timestamp NOT NULL DEFAULT now()
);

CREATE TABLE user_categories (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  name varchar(100) NOT NULL,
  label varchar(100) NOT NULL,
  color varchar(7) NOT NULL DEFAULT '#6B7280',
  icon varchar(50) NOT NULL DEFAULT 'category',
  "isDefault" boolean DEFAULT false,
  "createdAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX user_categories_user_name_idx ON user_categories ("userId", name);

CREATE TABLE debtors (
  id integer PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  "userId" integer NOT NULL,
  name varchar(100) NOT NULL,
  "totalOwed" numeric(10,2) NOT NULL DEFAULT 0,
  "createdAt" timestamp NOT NULL DEFAULT now(),
  "updatedAt" timestamp NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX debtors_user_name_idx ON debtors ("userId", name);
