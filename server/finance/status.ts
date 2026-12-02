import { purchaseDateOf } from "./card";
import type { ValueStatus } from "./types";

/** Campos de uma despesa que definem o status (docs/PLANO-EVOLUCAO.md, 0.3). */
export type StatusExpense = {
  date: string | null;
  paid: boolean;
  balanceApplied: boolean;
  /** true quando a despesa é de crédito de um cartão: conta só pela fatura. */
  onCard: boolean;
};

/**
 * Status de uma despesa, na ordem do plano (0.3):
 * 1. crédito de cartão → null (nunca é avaliada sozinha: conta pela fatura);
 * 2. balanceApplied → efetivo (o servidor já descontou do saldo);
 * 3. paga → efetivo;
 * 4. data ≤ hoje → efetivo (o saldo informado manualmente já a reflete);
 * 5. senão → confirmado. Data inválida também cai aqui (não some do cálculo).
 */
export function expenseStatus(e: StatusExpense, today: string): Extract<ValueStatus, "efetivo" | "confirmado"> | null {
  if (e.onCard) return null;
  if (e.balanceApplied || e.paid) return "efetivo";
  const day = purchaseDateOf(e.date);
  if (day != null && day <= today) return "efetivo";
  return "confirmado";
}
