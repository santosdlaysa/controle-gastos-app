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
