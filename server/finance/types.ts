import type { Competence } from "../../shared/competence";

/** Valores monetários em centavos inteiros. */
export type Cents = number;

/** Status de um valor (docs/PLANO-EVOLUCAO.md, seção 0.3). */
export type ValueStatus = "efetivo" | "confirmado" | "previsto" | "estimado";

export type SalaryMode = "net" | "gross";
export type DeductionNature = "consignado" | "inss" | "ir" | "plano" | "outro";
export type DeductionStatus = "active" | "paused" | "ended";
export type RevenueKind = "recurring" | "extra" | "extraordinary";

/** Perfil de renda (tabela incomes, 1 linha por usuário). */
export type IncomeProfile = {
  /** Salário líquido informado (modo 'net') ou o último líquido calculado (modo 'gross'). */
  salaryCents: Cents;
  /** Benefício restrito (VA/VR/VT): fora do saldo bancário. */
  valeCents: Cents;
  /** Outras rendas mensais fixas (receita recorrente virtual). */
  otherCents: Cents;
  grossSalaryCents: Cents | null;
  salaryMode: SalaryMode;
  netReferenceMonth: Competence | null;
  salaryDay: number | null;
  salaryBankId: number | null;
  benefitDay: number | null;
};

/** Desconto em folha. Nunca vira despesa: só altera o salário líquido. */
export type Deduction = {
  id: number;
  description: string;
  nature: DeductionNature;
  amountCents: Cents;
  startMonth: Competence;
  endMonth: Competence | null;
  installmentTotal: number | null;
  status: DeductionStatus;
  notes: string | null;
};

export type Revenue = {
  id: number;
  description: string;
  kind: RevenueKind;
  amountCents: Cents;
  isEstimate: boolean;
  isRestricted: boolean;
  bankId: number | null;
  competence: Competence | null;
  expectedDate: string | null;
  receivedDate: string | null;
  receivedAmountCents: Cents | null;
  balanceApplied: boolean;
  startMonth: Competence | null;
  endMonth: Competence | null;
  dayOfMonth: number | null;
};

export type RevenueReceipt = {
  id: number;
  revenueId: number;
  competence: Competence;
  receivedDate: string;
  amountCents: Cents;
  balanceApplied: boolean;
};

export type PaymentType = "debit" | "credit";
export type ExpenseType = "fixed" | "variable";

/** Regra de despesa recorrente mensal (tabela expense_recurrences). */
export type Recurrence = {
  id: number;
  name: string;
  category: string;
  amountCents: Cents;
  amountIsEstimate: boolean;
  dayOfMonth: number | null;
  startMonth: Competence;
  endMonth: Competence | null;
  paymentType: PaymentType | null;
  paidWithBenefit: boolean;
  bankId: number | null;
  expenseType: ExpenseType;
  active: boolean;
};

/** Linha de despesa que pertence a um parcelamento. */
export type InstallmentRow = {
  id: number;
  name: string;
  month: Competence;
  valueCents: Cents;
  paid: boolean;
  installmentGroupId: string;
  installmentNumber: number;
  installmentTotal: number;
  installmentEndMonth: Competence;
  bank: string | null;
  paymentType: PaymentType | null;
};

// ─── Orçamento (Fase 6) ───────────────────────────────────────────────────────

/** De onde veio um valor de orçamento: ajuste do mês ou padrão (todo mês). */
export type BudgetSource = "month" | "default";

/** Orçamento da competência já resolvido (ajuste do mês sobre o padrão). */
export type ResolvedBudget = {
  month: Competence;
  totalBudgetCents: Cents | null;
  totalSource: BudgetSource | null;
  variableBudgetCents: Cents | null;
  variableSource: BudgetSource | null;
  safetyMarginCents: Cents;
  categories: { category: string; budgetCents: Cents; source: BudgetSource }[];
};

/** Dinheiro do mês usado no limite seguro (todos os campos em centavos). */
export type CashPosition = {
  /** Σ saldo das contas não-cartão com saldo informado; null se nenhuma tem saldo. */
  realBalanceCents: Cents | null;
  /** Receitas confirmadas/previstas do mês ainda não recebidas (fora benefício restrito). */
  pendingInCents: Cents;
  /** Obrigações do mês ainda não pagas: despesas, faturas e recorrências (sem o orçamento variável). */
  pendingOutCents: Cents;
  /** Aportes de meta que ainda faltam no mês (meta mensal − aportado). */
  plannedGoalsCents: Cents;
  /** Dinheiro já guardado em metas ativas/pausadas: está no saldo, mas não é para gastar. */
  reservedGoalsCents: Cents;
};

/** Como o limite seguro foi calculado. */
export type SafeBasis = "cash_and_budget" | "cash" | "budget" | "none" | "closed";

export type BudgetStatus = {
  month: Competence;
  totalBudgetCents: Cents | null;
  totalSource: BudgetSource | null;
  totalSpentCents: Cents;
  /** Total − gasto (pode ser negativo); null sem orçamento total. */
  totalRemainingCents: Cents | null;
  /** Gastos que não são variáveis (compromissos fixos e sem tipo). */
  fixedSpentCents: Cents;
  variableBudgetCents: Cents | null;
  variableSource: BudgetSource | null;
  variableSpentCents: Cents;
  variableRemainingCents: Cents;
  safetyMarginCents: Cents;
  /** Caixa disponível do mês (saldo + entradas − saídas − metas − margem); null quando não calculado. */
  cashAvailableCents: Cents | null;
  cash: CashPosition | null;
  safeBasis: SafeBasis;
  safeToSpendCents: Cents;
  dailyLimitCents: Cents;
  weeklyLimitCents: Cents;
  daysRemaining: number;
  exceeded: boolean;
  categories: {
    category: string;
    budgetCents: Cents | null;
    spentCents: Cents;
    remainingCents: Cents | null;
    source: BudgetSource | null;
    exceeded: boolean;
  }[];
};

// ─── Metas (Fase 7) ──────────────────────────────────────────────────────────

export type GoalKind = "car" | "travel" | "emergency" | "other";
export type GoalStatus = "active" | "paused" | "done" | "cancelled";

export type Goal = {
  id: number;
  name: string;
  kind: GoalKind;
  icon: string | null;
  targetCents: Cents;
  /** Já guardado quando a meta foi criada (conta como guardado e reserva saldo). */
  initialCents: Cents;
  plannedMonthlyCents: Cents | null;
  /** Data limite (competência). */
  targetMonth: Competence | null;
  bankId: number | null;
  priority: number;
  status: GoalStatus;
};

/** Aporte (> 0) ou resgate (< 0). Transferência, nunca consumo. */
export type Contribution = {
  id: number;
  goalId: number;
  amountCents: Cents;
  competence: Competence;
  date: string;
  fromBankId: number | null;
  toBankId: number | null;
  note: string | null;
};

export type GoalTarget = { goalId: number; competence: Competence; amountCents: Cents };

/** De onde vem a meta mensal: definida no mês, aporte planejado ou calculada pela data limite. */
export type MonthTargetSource = "month" | "planned" | "auto";

/** Ritmo usado na projeção: aporte planejado ou média dos últimos 3 meses. */
export type ProjectionBasis = "planned" | "average" | "none";

export type GoalProgress = {
  savedCents: Cents;
  remainingCents: Cents;
  /** Progresso real (guardado ÷ alvo), 0..100, inteiro. */
  percent: number;
  completed: boolean;
  month: Competence;
  monthTargetCents: Cents | null;
  monthTargetSource: MonthTargetSource | null;
  monthContributedCents: Cents;
  /** Quanto falta aportar no mês para cumprir a meta mensal. */
  monthPendingCents: Cents;
  /** null quando não há data limite ou a meta não está ativa. */
  onTrack: boolean | null;
  projection: {
    basis: ProjectionBasis;
    paceCents: Cents;
    /** Competência prevista de conclusão; null sem ritmo. */
    projectedMonth: Competence | null;
    /** Conclui até a data limite? null sem data limite. */
    meetsDeadline: boolean | null;
    /** Aporte mensal necessário para concluir até a data limite. */
    requiredMonthlyCents: Cents | null;
  };
};
