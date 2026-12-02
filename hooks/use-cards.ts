import { keepPreviousData } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";

/**
 * Fatura de um cartão numa competência (mês do vencimento) e as ações sobre
 * ela. Os cálculos (total, status, limite, previsão) vêm do servidor.
 */
export function useCardInvoice(bankId: number, competence: string, enabled = true) {
  const utils = trpc.useUtils();
  const active = enabled && bankId > 0;

  const invoiceQuery = trpc.card.getInvoice.useQuery(
    { bankId, competence },
    { enabled: active, placeholderData: keepPreviousData },
  );
  const upcomingQuery = trpc.card.listInvoices.useQuery(
    { bankId, from: competence, count: 4 },
    { enabled: active, placeholderData: keepPreviousData },
  );

  // Pagamento mexe no saldo da conta escolhida e no "pago" das despesas
  const invalidate = () =>
    Promise.all([
      utils.card.invalidate(),
      utils.bank.getAll.invalidate(),
      utils.bank.getById.invalidate(),
      utils.expense.getByMonth.invalidate(),
      utils.budget.getStatus.invalidate(),
      utils.planning.invalidate(),
    ]);

  const payMut = trpc.card.payInvoice.useMutation({ onSuccess: invalidate });
  const deletePaymentMut = trpc.card.deletePayment.useMutation({ onSuccess: invalidate });
  const addCreditMut = trpc.card.addCredit.useMutation({ onSuccess: invalidate });
  const deleteCreditMut = trpc.card.deleteCredit.useMutation({ onSuccess: invalidate });
  const importPreviewMut = trpc.card.importPreview.useMutation();
  const importConfirmMut = trpc.card.importConfirm.useMutation({ onSuccess: invalidate });

  return {
    invoice: invoiceQuery.data,
    upcoming: upcomingQuery.data ?? [],
    loading: invoiceQuery.isLoading,
    error: invoiceQuery.isError,
    payInvoice: payMut.mutateAsync,
    deletePayment: deletePaymentMut.mutateAsync,
    addCredit: addCreditMut.mutateAsync,
    deleteCredit: deleteCreditMut.mutateAsync,
    importPreview: importPreviewMut.mutateAsync,
    importConfirm: importConfirmMut.mutateAsync,
    paying: payMut.isPending,
    importing: importPreviewMut.isPending || importConfirmMut.isPending,
  };
}

export type CardInvoice = NonNullable<ReturnType<typeof useCardInvoice>["invoice"]>;
export type ImportPreview = Awaited<ReturnType<ReturnType<typeof useCardInvoice>["importPreview"]>>;
