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

// ─── Planejamento (Fase 5) ───────────────────────────────────────────────────

/** Status de uma linha da projeção: efetivos já estão no saldo e nunca entram. */
export type ProjectionStatus = Exclude<ValueStatus, "efetivo">;

export type ProjectionSource =
  | "salary"
  | "other_income"
  | "revenue"
  | "expense"
  | "recurrence"
  | "invoice"
  | "variable_budget"
  | "goal";

export type ProjectionLine = {
  source: ProjectionSource;
  refId: number | string | null;
  description: string;
  direction: "in" | "out";
  amountCents: Cents;
  status: ProjectionStatus;
  date: string | null;
  simulated?: boolean;
};

/** Conta (ou cartão) do usuário como o serviço financeiro enxerga. */
export type SnapshotBank = {
  id: number;
  name: string;
  /** Cartão: marcado como crédito ou com limite informado (mesma regra de card.getSummaries). */
  isCard: boolean;
  isCredit: boolean;
  /** Saldo informado; null = sem saldo. */
  balanceCents: Cents | null;
  balanceUpdatedAt: string | null;
  creditLimitCents: Cents | null;
  /** Limite disponível do cartão (card-db); null sem limite. */
  availableLimitCents: Cents | null;
  /** Ciclo do cartão (null = legado: a fatura é o próprio mês da compra). */
  closingDay: number | null;
  dueDay: number | null;
};

export type SnapshotExpense = {
  id: number;
  name: string;
  category: string;
  month: Competence;
  date: string;
  valueCents: Cents;
  paid: boolean;
  balanceApplied: boolean;
  paidWithBenefit: boolean;
  paymentType: PaymentType | null;
  expenseType: ExpenseType | null;
  bankId: number | null;
  recurrenceId: number | null;
  installmentNumber: number | null;
  installmentTotal: number | null;
  /** Crédito de um cartão do usuário: conta só pela fatura (R1). */
  onCard: boolean;
  /** Compra do simulador (Fase 8): entra como confirmada, salvo o débito que o simulador já descontou da conta (balanceApplied). */
  simulated?: boolean;
};

/** Fatura de um cartão numa competência (mês do vencimento). */
export type SnapshotInvoice = {
  bankId: number;
  competence: Competence;
  totalCents: Cents;
  paidCents: Cents;
  /** total − pago (nunca negativo). */
  remainingCents: Cents;
  /** Recorrências no crédito ainda não lançadas que cairão nesta fatura. */
  forecastCents: Cents;
  dueDate: string | null;
  /** Parcelas de compras simuladas (Fase 8) que cairiam nesta fatura. */
  simulatedCents?: Cents;
};

/** Ocorrência de recorrência já lançada em expenses. */
export type RecurrenceOccurrence = { recurrenceId: number; month: Competence; valueCents: Cents; paid: boolean };

/**
 * Tudo o que o serviço financeiro precisa, lido de uma vez (planning-db.loadSnapshot).
 * As funções de projeção e alertas são puras sobre este objeto.
 */
export type FinanceSnapshot = {
  today: string;
  /** Primeira competência carregada (mês de hoje) e quantas vêm a partir dela. */
  fromMonth: Competence;
  months: number;
  banks: SnapshotBank[];
  income: IncomeProfile | null;
  deductions: Deduction[];
  revenues: Revenue[];
  revenueReceipts: RevenueReceipt[];
  /** budgets.incomeOverride por competência. */
  incomeOverrides: Record<Competence, Cents>;
  /** Despesas de fromMonth − 2 em diante (as de crédito podem vencer até 2 meses depois). */
  expenses: SnapshotExpense[];
  recurrences: Recurrence[];
  /** "recurrenceId|mês" pulados. */
  recurrenceSkips: ReadonlySet<string>;
  /**
   * Parcelas dos parcelamentos que terminam em fromMonth − 1 ou depois (todas as
   * competências): o que terminou no mês anterior aparece no valor liberado do mês atual.
   */
  installments: InstallmentRow[];
  invoices: SnapshotInvoice[];
  /** Orçamento resolvido de cada competência projetada. */
  budgets: ResolvedBudget[];
  goals: Goal[];
  contributions: Contribution[];
  goalTargets: GoalTarget[];
};

export type StatusTotals = Record<ProjectionStatus, { inCents: Cents; outCents: Cents }>;

export type FreedEvent = {
  kind: "installment" | "recurrence" | "deduction";
  refId: number | string;
  description: string;
  /** Valor mensal que deixa de sair (ou volta ao salário) a partir deste mês. */
  amountCents: Cents;
};

export type ProjectionMonth = {
  month: Competence;
  openingCents: Cents;
  /** Entradas e saídas ainda não efetivas (aportes em metas não entram: R6). */
  inCents: Cents;
  outCents: Cents;
  /** Entradas − saídas ainda por acontecer (o que move o saldo projetado). */
  netCents: Cents;
  /**
   * Resultado do mês inteiro: no mês atual inclui também o que já aconteceu
   * (effective); nos futuros é igual a netCents. Negativo = mês deficitário.
   */
  resultCents: Cents;
  closingCents: Cents;
  /** Aportes previstos em metas no mês (não reduzem o saldo, só o livre). */
  goalContributionsCents: Cents;
  /** Guardado em metas ao fim do mês (atual + aportes previstos até aqui). */
  reservedForGoalsCents: Cents;
  /** Saldo final − guardado em metas. */
  freeCents: Cents;
  /** Benefício restrito do mês (vale e receitas restritas): fora do fluxo bancário. */
  restrictedBenefitCents: Cents;
  /** Valor mensal liberado a partir deste mês (dívidas que terminaram no mês anterior). */
  freedCents: Cents;
  freed: FreedEvent[];
  /** Saldo devedor conhecido ao fim do mês (parcelamentos, empréstimos e consignados). */
  debtRemainingCents: Cents;
  byStatus: StatusTotals;
  /** Só no mês atual: o que já aconteceu e está no saldo informado (informativo). */
  effective: { inCents: Cents; outCents: Cents };
  deficit: boolean;
  negative: boolean;
  lines: ProjectionLine[];
};

export type AlertSeverity = "info" | "warning" | "danger";

export type AlertCode =
  | "negative_balance"
  | "deficit_months"
  | "low_free_balance"
  | "invoice_due_soon"
  | "card_limit_high"
  | "variable_budget_exceeded"
  | "category_budget_exceeded"
  | "deduction_end_pending"
  | "installment_ending"
  | "debt_ending"
  | "goal_behind"
  | "goal_overallocated"
  | "balance_stale"
  | "possible_duplicate_installments"
  // Simulador (Fase 8)
  | "purchase_over_budget"
  | "card_limit_insufficient"
  | "goal_delayed";

export type Alert = {
  code: AlertCode;
  severity: AlertSeverity;
  month?: Competence;
  refId?: number | string;
  message: string;
  amountCents?: Cents;
};
