import { and, eq, isNotNull, sql } from "drizzle-orm";
import { banks } from "../drizzle/schema";
import { centsToDecimal } from "../shared/money";
import type { DbTx } from "./db";

/**
 * Saldo bancário (banks."debitBalance") — regra única, aplicada no servidor
 * para qualquer tela de origem (Home, FAB, tela do banco):
 *
 * 1. Uma despesa CRIADA por expense.create com paymentType = "debit" e um
 *    banco cujo saldo está definido (debitBalance não nulo) desconta o valor
 *    do saldo, na mesma transação, e fica marcada com balanceApplied = true.
 *    O mês da despesa não importa: o desconto acontece no lançamento.
 * 2. Editar uma despesa estorna o que foi aplicado (se balanceApplied) e
 *    reaplica com os dados novos. Uma despesa ainda não aplicada só passa a
 *    descontar quando a edição muda o banco ou o tipo de pagamento para
 *    débito (ex.: classificar uma despesa "sem débito/crédito").
 * 3. Excluir uma despesa com balanceApplied = true devolve o valor ao saldo.
 * 4. Marcar como paga NÃO altera saldo. Despesas geradas automaticamente
 *    (parcelas, "mandar para o próximo mês", importação, Pluggy) também não.
 * 5. Banco sem saldo definido (null) nunca é alterado; o estorno também não
 *    acontece se o saldo tiver sido apagado depois.
 *
 * Despesas anteriores a esta regra têm balanceApplied = false e por isso
 * não estornam ao serem excluídas.
 */

/**
 * Soma `deltaCents` ao saldo de débito do banco (negativo = desconto), de
 * forma atômica. Retorna true se o banco existe e tem saldo definido.
 */
export async function adjustDebitBalance(
  tx: DbTx,
  userId: number,
  bankName: string,
  deltaCents: number,
): Promise<boolean> {
  const rows = await tx
    .update(banks)
    .set({ debitBalance: sql`${banks.debitBalance} + ${centsToDecimal(deltaCents)}::numeric`, balanceUpdatedAt: new Date() })
    .where(and(eq(banks.userId, userId), eq(banks.name, bankName), isNotNull(banks.debitBalance)))
    .returning({ id: banks.id });
  return rows.length > 0;
}

/**
 * Mesmo ajuste atômico de adjustDebitBalance, pela chave da conta. Usado
 * pelos recebimentos de receita (income.markReceived / unmarkReceived) e
 * pelos pagamentos de fatura (card.payInvoice / deletePayment).
 * Retorna true se a conta existe, é do usuário e tem saldo definido.
 */
export async function adjustDebitBalanceById(
  tx: DbTx,
  userId: number,
  bankId: number,
  deltaCents: number,
): Promise<boolean> {
  const rows = await tx
    .update(banks)
    .set({ debitBalance: sql`${banks.debitBalance} + ${centsToDecimal(deltaCents)}::numeric`, balanceUpdatedAt: new Date() })
    .where(and(eq(banks.userId, userId), eq(banks.id, bankId), isNotNull(banks.debitBalance)))
    .returning({ id: banks.id });
  return rows.length > 0;
}

export function isDebitWithBank(e: { paymentType?: string | null; bank?: string | null }): e is {
  paymentType: "debit";
  bank: string;
} {
  return e.paymentType === "debit" && !!e.bank;
}
