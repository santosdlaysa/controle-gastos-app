import { sql } from "drizzle-orm";
import { boolean, date, index, integer, numeric, pgEnum, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";

// ─── Banks ────────────────────────────────────────────────────────────────────

export const banks = pgTable(
  "banks",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    isCredit: boolean("isCredit").default(false).notNull(),
    creditLimit: numeric("creditLimit", { precision: 10, scale: 2 }),
    debitBalance: numeric("debitBalance", { precision: 10, scale: 2 }),
    position: integer("position").default(0).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("banks_user_name_idx").on(t.userId, t.name)],
);

export type DbBank = typeof banks.$inferSelect;
export type InsertBank = typeof banks.$inferInsert;

// ─── Uber Earning categories ──────────────────────────────────────────────────

export const UBER_EARNING_CATEGORIES = [
  "corrida",
  "uber_eats",
  "bonus",
  "outro",
] as const;

export type UberEarningCategory = (typeof UBER_EARNING_CATEGORIES)[number];

export const roleEnum = pgEnum("role", ["user", "admin"]);

/**
 * Core user table backing auth flow.
 */
export const users = pgTable("users", {
  id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
  openId: varchar("openId", { length: 64 }).notNull().unique(),
  name: text("name"),
  email: varchar("email", { length: 320 }),
  loginMethod: varchar("loginMethod", { length: 64 }),
  passwordHash: varchar("passwordHash", { length: 255 }),
  role: roleEnum("role").default("user").notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  lastSignedIn: timestamp("lastSignedIn").defaultNow().notNull(),
});

export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;

// ─── Expense categories ───────────────────────────────────────────────────────

export const EXPENSE_CATEGORIES = [
  "transporte",
  "alimentacao",
  "moradia",
  "saude",
  "educacao",
  "lazer",
  "outro",
] as const;

export type ExpenseCategory = string;

export const expenseCategoryEnum = pgEnum("expense_category", EXPENSE_CATEGORIES);
export const expenseSourceEnum = pgEnum("expense_source", ["manual", "pluggy", "nubank"]);
export const expensePaymentTypeEnum = pgEnum("expense_payment_type", ["debit", "credit"]);
export const expenseTypeEnum = pgEnum("expense_type", ["fixed", "variable"]);

// ─── user_categories ──────────────────────────────────────────────────────────

export const userCategories = pgTable(
  "user_categories",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    label: varchar("label", { length: 100 }).notNull(),
    color: varchar("color", { length: 7 }).notNull().default('#6B7280'),
    icon: varchar("icon", { length: 50 }).notNull().default('category'),
    isDefault: boolean("isDefault").default(false),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("user_categories_user_name_idx").on(t.userId, t.name)],
);

export type DbUserCategory = typeof userCategories.$inferSelect;
export type InsertUserCategory = typeof userCategories.$inferInsert;

// ─── expenses ─────────────────────────────────────────────────────────────────

export const expenses = pgTable(
  "expenses",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    clientId: varchar("clientId", { length: 128 }),
    name: varchar("name", { length: 255 }).notNull(),
    category: varchar("category", { length: 100 }).notNull(),
    value: numeric("value", { precision: 10, scale: 2 }).notNull(),
    date: varchar("date", { length: 30 }).notNull(),
    month: varchar("month", { length: 7 }).notNull(),
    quantity: varchar("quantity", { length: 20 }),
    paid: boolean("paid").default(false),
    source: expenseSourceEnum("source").default("manual"),
    bank: varchar("bank", { length: 100 }),
    paymentType: expensePaymentTypeEnum("paymentType"),
    expenseType: expenseTypeEnum("expenseType"),
    debtorId: integer("debtorId"),
    /** true quando o valor já foi descontado de banks.debitBalance (ver server/bank-balance.ts) */
    balanceApplied: boolean("balanceApplied").default(false).notNull(),
    /** Conta da despesa (banks.id); `bank` (texto) continua gravado para apps antigos. */
    bankId: integer("bankId"),
    /** Parcelamento: id estável do grupo (uuid), nº da parcela, total e competência da última. */
    installmentGroupId: varchar("installmentGroupId", { length: 36 }),
    installmentNumber: smallint("installmentNumber"),
    installmentTotal: smallint("installmentTotal"),
    installmentEndMonth: varchar("installmentEndMonth", { length: 7 }),
    /** Ocorrência materializada de expense_recurrences. */
    recurrenceId: integer("recurrenceId"),
    paidWithBenefit: boolean("paidWithBenefit").default(false).notNull(),
    /** Competência da fatura do cartão (Fase 4). */
    invoiceMonth: varchar("invoiceMonth", { length: 7 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("expenses_user_client_idx").on(t.userId, t.clientId),
    uniqueIndex("expenses_installment_idx")
      .on(t.installmentGroupId, t.installmentNumber)
      .where(sql`"installmentGroupId" IS NOT NULL`),
    uniqueIndex("expenses_recurrence_month_idx").on(t.recurrenceId, t.month).where(sql`"recurrenceId" IS NOT NULL`),
    index("expenses_user_month_idx").on(t.userId, t.month),
    index("expenses_user_bank_idx").on(t.userId, t.bankId),
  ],
);

export type DbExpense = typeof expenses.$inferSelect;
export type InsertExpense = typeof expenses.$inferInsert;

// ─── expense_recurrences ──────────────────────────────────────────────────────

/**
 * Regra de despesa recorrente mensal. Materializada em `expenses` sob demanda
 * (só até o mês seguinte ao atual), nunca infinitamente.
 */
export const expenseRecurrences = pgTable(
  "expense_recurrences",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    name: varchar("name", { length: 255 }).notNull(),
    category: varchar("category", { length: 100 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    amountIsEstimate: boolean("amountIsEstimate").default(false).notNull(),
    /** 1..31 (limitado ao fim do mês); NULL = dia 1. */
    dayOfMonth: smallint("dayOfMonth"),
    startMonth: varchar("startMonth", { length: 7 }).notNull(),
    /** NULL = sem término. */
    endMonth: varchar("endMonth", { length: 7 }),
    paymentType: expensePaymentTypeEnum("paymentType"),
    paidWithBenefit: boolean("paidWithBenefit").default(false).notNull(),
    bankId: integer("bankId"),
    expenseType: expenseTypeEnum("expenseType").default("fixed").notNull(),
    active: boolean("active").default(true).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [index("expense_recurrences_user_idx").on(t.userId)],
);

export type DbExpenseRecurrence = typeof expenseRecurrences.$inferSelect;

/** "Excluir só esta" ocorrência: o mês não é materializado de novo. */
export const expenseRecurrenceSkips = pgTable(
  "expense_recurrence_skips",
  {
    recurrenceId: integer("recurrenceId").notNull(),
    month: varchar("month", { length: 7 }).notNull(),
  },
  (t) => [primaryKey({ columns: [t.recurrenceId, t.month] })],
);

// ─── incomes ──────────────────────────────────────────────────────────────────

export const incomes = pgTable("incomes", {
  id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
  userId: integer("userId").notNull().unique(),
  salary: numeric("salary", { precision: 10, scale: 2 }).default("0"),
  vale: numeric("vale", { precision: 10, scale: 2 }).default("0"),
  other: numeric("other", { precision: 10, scale: 2 }).default("0"),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  /** Salário bruto (usado quando salaryMode = 'gross'). */
  grossSalary: numeric("grossSalary", { precision: 12, scale: 2 }),
  /** 'net': o usuário informa o líquido; 'gross': líquido = bruto − descontos em folha. */
  salaryMode: varchar("salaryMode", { length: 5 }).default("net").notNull(),
  /** Competência em que o líquido (salary) foi informado. */
  netReferenceMonth: varchar("netReferenceMonth", { length: 7 }),
  salaryDay: smallint("salaryDay"),
  salaryBankId: integer("salaryBankId"),
  benefitDay: smallint("benefitDay"),
});

export type DbIncome = typeof incomes.$inferSelect;
export type InsertIncome = typeof incomes.$inferInsert;

// ─── payroll_deductions ───────────────────────────────────────────────────────

export const DEDUCTION_NATURES = ["consignado", "inss", "ir", "plano", "outro"] as const;
export const DEDUCTION_STATUSES = ["active", "paused", "ended"] as const;

/** Descontos em folha: só alteram o salário líquido, nunca viram despesa. */
export const payrollDeductions = pgTable(
  "payroll_deductions",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    description: varchar("description", { length: 100 }).notNull(),
    nature: varchar("nature", { length: 12 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    startMonth: varchar("startMonth", { length: 7 }).notNull(),
    /** NULL = sem término (consignado: "término pendente"). */
    endMonth: varchar("endMonth", { length: 7 }),
    installmentTotal: smallint("installmentTotal"),
    status: varchar("status", { length: 8 }).default("active").notNull(),
    notes: varchar("notes", { length: 255 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [index("payroll_deductions_user_idx").on(t.userId)],
);

export type DbPayrollDeduction = typeof payrollDeductions.$inferSelect;

// ─── revenues / revenue_receipts ──────────────────────────────────────────────

export const REVENUE_KINDS = ["recurring", "extra", "extraordinary"] as const;

export const revenues = pgTable(
  "revenues",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    description: varchar("description", { length: 120 }).notNull(),
    kind: varchar("kind", { length: 14 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    isEstimate: boolean("isEstimate").default(false).notNull(),
    /** Benefício restrito: não entra no saldo bancário. */
    isRestricted: boolean("isRestricted").default(false).notNull(),
    bankId: integer("bankId"),
    /** extra/extraordinary: competência; recurring: NULL. */
    competence: varchar("competence", { length: 7 }),
    expectedDate: date("expectedDate", { mode: "string" }),
    /** extra/extraordinary: preenchido = recebida (efetivo). */
    receivedDate: date("receivedDate", { mode: "string" }),
    receivedAmount: numeric("receivedAmount", { precision: 12, scale: 2 }),
    /** Conta em que o recebimento foi somado ao saldo (NULL = não aplicado). */
    appliedBankId: integer("appliedBankId"),
    startMonth: varchar("startMonth", { length: 7 }),
    endMonth: varchar("endMonth", { length: 7 }),
    dayOfMonth: smallint("dayOfMonth"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [index("revenues_user_idx").on(t.userId)],
);

export type DbRevenue = typeof revenues.$inferSelect;

/** Recebimento de uma ocorrência (competência) de receita recorrente. */
export const revenueReceipts = pgTable(
  "revenue_receipts",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    revenueId: integer("revenueId").notNull(),
    competence: varchar("competence", { length: 7 }).notNull(),
    receivedDate: date("receivedDate", { mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    appliedBankId: integer("appliedBankId"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("revenue_receipts_rev_comp_idx").on(t.revenueId, t.competence),
    index("revenue_receipts_user_idx").on(t.userId),
  ],
);

export type DbRevenueReceipt = typeof revenueReceipts.$inferSelect;

// ─── budgets ──────────────────────────────────────────────────────────────────

export const budgets = pgTable(
  "budgets",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    month: varchar("month", { length: 7 }).notNull(),
    totalBudget: numeric("totalBudget", { precision: 10, scale: 2 }).default("0"),
    incomeOverride: numeric("incomeOverride", { precision: 10, scale: 2 }),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("budgets_user_month_idx").on(t.userId, t.month)],
);

export type DbBudget = typeof budgets.$inferSelect;
export type InsertBudget = typeof budgets.$inferInsert;

// ─── category_budgets ─────────────────────────────────────────────────────────

export const categoryBudgets = pgTable(
  "category_budgets",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    month: varchar("month", { length: 7 }).notNull(),
    category: varchar("category", { length: 100 }).notNull(),
    amount: numeric("amount", { precision: 10, scale: 2 }).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("cat_budgets_user_month_cat_idx").on(t.userId, t.month, t.category)],
);

export type DbCategoryBudget = typeof categoryBudgets.$inferSelect;
export type InsertCategoryBudget = typeof categoryBudgets.$inferInsert;

// ─── uber_earnings ─────────────────────────────────────────────────────────────

export const uberEarnings = pgTable("uber_earnings", {
  id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
  userId: integer("userId").notNull(),
  description: varchar("description", { length: 255 }).notNull(),
  category: varchar("category", { length: 50 }).notNull(),
  entryType: varchar("entryType", { length: 10 }).default("ganho"),
  value: numeric("value", { precision: 10, scale: 2 }).notNull(),
  date: varchar("date", { length: 30 }).notNull(),
  month: varchar("month", { length: 7 }).notNull(),
  createdAt: timestamp("createdAt").defaultNow().notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});

export type DbUberEarning = typeof uberEarnings.$inferSelect;
export type InsertUberEarning = typeof uberEarnings.$inferInsert;

// ─── debtors ──────────────────────────────────────────────────────────────────

export const debtors = pgTable(
  "debtors",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    name: varchar("name", { length: 100 }).notNull(),
    totalOwed: numeric("totalOwed", { precision: 10, scale: 2 }).notNull().default("0"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("debtors_user_name_idx").on(t.userId, t.name)],
);

export type DbDebtor = typeof debtors.$inferSelect;
export type InsertDebtor = typeof debtors.$inferInsert;

// ─── password_reset_tokens ─────────────────────────────────────────────────────

export const passwordResetTokens = pgTable(
  "password_reset_tokens",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    email: varchar("email", { length: 320 }).notNull(),
    /** Legado: código em texto puro (tokens antigos). Tokens novos usam codeHash. */
    code: varchar("code", { length: 6 }),
    codeHash: varchar("codeHash", { length: 64 }),
    attempts: integer("attempts").default(0).notNull(),
    expiresAt: timestamp("expiresAt").notNull(),
    usedAt: timestamp("usedAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => [index("password_reset_tokens_email_idx").on(t.email)],
);

// ─── app_migrations ────────────────────────────────────────────────────────────

/** Backfills de dados já executados por server/db-migrate.ts (runOnce). */
export const appMigrations = pgTable("app_migrations", {
  name: varchar("name", { length: 100 }).primaryKey(),
  appliedAt: timestamp("appliedAt").defaultNow().notNull(),
});
