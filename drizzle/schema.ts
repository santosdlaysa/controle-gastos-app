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
    /** Cartão: dia de fechamento e de vencimento da fatura (1..31, limitado ao fim do mês). */
    closingDay: smallint("closingDay"),
    dueDay: smallint("dueDay"),
    /** Última alteração de debitBalance feita pelo servidor (server/bank-balance.ts). */
    balanceUpdatedAt: timestamp("balanceUpdatedAt"),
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
export const expenseSourceEnum = pgEnum("expense_source", ["manual", "pluggy", "nubank", "import"]);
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
    /** Fatura escolhida explicitamente para este lançamento. */
    invoiceMonthOverride: varchar("invoiceMonthOverride", { length: 7 }),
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

// ─── Cartões: faturas, pagamentos e créditos ─────────────────────────────────

export const INVOICE_STATUSES = ["open", "closed", "paid", "partial"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];
export const CARD_CREDIT_KINDS = ["refund", "credit", "adjustment"] as const;
export type CardCreditKind = (typeof CARD_CREDIT_KINDS)[number];

/**
 * Fatura de um cartão numa competência (mês do vencimento). O total é sempre
 * calculado (despesas de crédito + card_credits); a linha guarda pagamentos,
 * status e o snapshot do total quando a fatura fica paga. Criada sob demanda.
 */
export const creditCardInvoices = pgTable(
  "credit_card_invoices",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    bankId: integer("bankId").notNull(),
    competence: varchar("competence", { length: 7 }).notNull(),
    status: varchar("status", { length: 8 }).default("open").notNull(),
    totalAmount: numeric("totalAmount", { precision: 12, scale: 2 }),
    paidAmount: numeric("paidAmount", { precision: 12, scale: 2 }).default("0").notNull(),
    paymentBankId: integer("paymentBankId"),
    closingDate: date("closingDate", { mode: "string" }),
    dueDate: date("dueDate", { mode: "string" }),
    paidAt: timestamp("paidAt"),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("cc_invoices_user_bank_comp_idx").on(t.userId, t.bankId, t.competence)],
);

export type DbCreditCardInvoice = typeof creditCardInvoices.$inferSelect;

/** Pagamento (total ou parcial) de uma fatura. Nunca cria linha em expenses. */
export const creditCardPayments = pgTable(
  "credit_card_payments",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    invoiceId: integer("invoiceId").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    /** NULL = pago por fora (não mexe em saldo). */
    paymentBankId: integer("paymentBankId"),
    /** true quando o valor foi descontado do saldo de paymentBankId (estorno exato). */
    balanceApplied: boolean("balanceApplied").default(false).notNull(),
    paidAt: date("paidAt", { mode: "string" }).notNull(),
    clientRequestId: varchar("clientRequestId", { length: 64 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("cc_payments_user_req_idx").on(t.userId, t.clientRequestId),
    index("cc_payments_invoice_idx").on(t.invoiceId),
  ],
);

/** Estornos, créditos e ajustes de fatura. amount COM SINAL (refund/credit < 0). */
export const cardCredits = pgTable(
  "card_credits",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    bankId: integer("bankId").notNull(),
    competence: varchar("competence", { length: 7 }).notNull(),
    kind: varchar("kind", { length: 10 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    description: varchar("description", { length: 255 }).notNull(),
    relatedExpenseId: integer("relatedExpenseId"),
    /** Importação de PDF: chave de deduplicação (mesma regra de expenses.clientId). */
    clientId: varchar("clientId", { length: 128 }),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => [
    index("card_credits_user_bank_comp_idx").on(t.userId, t.bankId, t.competence),
    uniqueIndex("card_credits_user_client_idx").on(t.userId, t.clientId).where(sql`"clientId" IS NOT NULL`),
  ],
);

export type DbCardCredit = typeof cardCredits.$inferSelect;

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
    /** Ajuste do mês do orçamento de gastos variáveis; NULL = usa o padrão (budget_defaults). */
    variableBudget: numeric("variableBudget", { precision: 12, scale: 2 }),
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

// ─── budget_defaults / category_budget_defaults ──────────────────────────────

/**
 * Orçamento padrão (vale para todo mês). budgets/category_budgets guardam só
 * os ajustes de um mês específico (docs/PLANO-EVOLUCAO.md, Fase 6).
 */
export const budgetDefaults = pgTable("budget_defaults", {
  id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
  userId: integer("userId").notNull().unique(),
  totalBudget: numeric("totalBudget", { precision: 12, scale: 2 }),
  /** Orçamento só para despesas variáveis (fora dos compromissos fixos). */
  variableBudget: numeric("variableBudget", { precision: 12, scale: 2 }),
  /** Margem de segurança descontada do limite seguro de consumo. */
  safetyMargin: numeric("safetyMargin", { precision: 12, scale: 2 }).default("0").notNull(),
  updatedAt: timestamp("updatedAt").defaultNow().notNull(),
});

export type DbBudgetDefaults = typeof budgetDefaults.$inferSelect;

export const categoryBudgetDefaults = pgTable(
  "category_budget_defaults",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    category: varchar("category", { length: 100 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [uniqueIndex("cat_budget_defaults_user_cat_idx").on(t.userId, t.category)],
);

export type DbCategoryBudgetDefault = typeof categoryBudgetDefaults.$inferSelect;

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

// ─── financial_goals / goal_contributions / goal_monthly_targets ──────────────

export const GOAL_KINDS = ["car", "travel", "emergency", "other"] as const;
export const GOAL_STATUSES = ["active", "paused", "done", "cancelled"] as const;

/**
 * Meta financeira (docs/PLANO-EVOLUCAO.md, Fase 7). O valor guardado é
 * initialAmount + Σ goal_contributions.amount. Metas 'active'/'paused'
 * reservam esse valor do saldo das contas (alocação exclusiva, validada no
 * servidor); 'done'/'cancelled' não reservam.
 */
export const financialGoals = pgTable(
  "financial_goals",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    name: varchar("name", { length: 120 }).notNull(),
    /** car | travel | emergency | other */
    kind: varchar("kind", { length: 20 }).default("other").notNull(),
    /** Nome do ícone (MaterialIcons) escolhido no app. */
    icon: varchar("icon", { length: 40 }),
    targetAmount: numeric("targetAmount", { precision: 12, scale: 2 }).notNull(),
    /** Valor que já estava guardado quando a meta foi criada. */
    initialAmount: numeric("initialAmount", { precision: 12, scale: 2 }).default("0").notNull(),
    /** Aporte mensal planejado (opcional). */
    plannedMonthly: numeric("plannedMonthly", { precision: 12, scale: 2 }),
    /** Data limite (competência "YYYY-MM"). */
    targetMonth: varchar("targetMonth", { length: 7 }),
    /** Conta onde o dinheiro da meta fica (opcional). */
    bankId: integer("bankId"),
    priority: smallint("priority").default(0).notNull(),
    status: varchar("status", { length: 10 }).default("active").notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
    updatedAt: timestamp("updatedAt").defaultNow().notNull(),
  },
  (t) => [index("financial_goals_user_idx").on(t.userId)],
);

export type DbFinancialGoal = typeof financialGoals.$inferSelect;

/** Aporte (> 0) ou resgate (< 0) de uma meta. Não é despesa de consumo. */
export const goalContributions = pgTable(
  "goal_contributions",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    goalId: integer("goalId").notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
    competence: varchar("competence", { length: 7 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    /** Preenchidos só quando o aporte moveu saldo entre contas (origem → destino). */
    fromBankId: integer("fromBankId"),
    toBankId: integer("toBankId"),
    note: varchar("note", { length: 255 }),
    clientRequestId: varchar("clientRequestId", { length: 64 }).notNull(),
    createdAt: timestamp("createdAt").defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex("goal_contrib_user_req_idx").on(t.userId, t.clientRequestId),
    index("goal_contrib_goal_idx").on(t.goalId),
  ],
);

export type DbGoalContribution = typeof goalContributions.$inferSelect;

/** Meta mensal definida à mão para uma competência (senão vale a automática). */
export const goalMonthlyTargets = pgTable(
  "goal_monthly_targets",
  {
    id: integer("id").generatedAlwaysAsIdentity().primaryKey(),
    userId: integer("userId").notNull(),
    goalId: integer("goalId").notNull(),
    competence: varchar("competence", { length: 7 }).notNull(),
    amount: numeric("amount", { precision: 12, scale: 2 }).notNull(),
  },
  (t) => [uniqueIndex("goal_targets_goal_comp_idx").on(t.goalId, t.competence)],
);
