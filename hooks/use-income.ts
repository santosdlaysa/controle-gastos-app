import { keepPreviousData } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";

/**
 * Renda detalhada (router income). Valores em centavos inteiros; o cálculo
 * do líquido, das receitas previstas x recebidas e do benefício é do servidor.
 */
export function useIncome(month: string) {
  const utils = trpc.useUtils();

  const profileQuery = trpc.income.get.useQuery();
  const summaryQuery = trpc.income.getSummary.useQuery({ month }, { placeholderData: keepPreviousData });
  const deductionsQuery = trpc.income.listDeductions.useQuery();
  const revenuesQuery = trpc.income.listRevenues.useQuery({ from: month, to: month }, { placeholderData: keepPreviousData });

  // Receitas e salário mudam as entradas pendentes do limite seguro do orçamento
  const invalidateIncome = () => Promise.all([utils.income.invalidate(), utils.budget.getStatus.invalidate(), utils.planning.invalidate()]);
  // Recebimentos podem somar ao saldo da conta
  const invalidateWithBanks = () =>
    Promise.all([invalidateIncome(), utils.bank.getAll.invalidate(), utils.bank.getById.invalidate()]);

  const updateProfile = trpc.income.updateProfile.useMutation({ onSuccess: invalidateIncome });
  const upsertDeduction = trpc.income.upsertDeduction.useMutation({ onSuccess: invalidateIncome });
  const deleteDeduction = trpc.income.deleteDeduction.useMutation({ onSuccess: invalidateIncome });
  const upsertRevenue = trpc.income.upsertRevenue.useMutation({ onSuccess: invalidateIncome });
  const deleteRevenue = trpc.income.deleteRevenue.useMutation({ onSuccess: invalidateWithBanks });
  const markReceived = trpc.income.markReceived.useMutation({ onSuccess: invalidateWithBanks });
  const unmarkReceived = trpc.income.unmarkReceived.useMutation({ onSuccess: invalidateWithBanks });

  return {
    profile: profileQuery.data ?? null,
    summary: summaryQuery.data,
    deductions: deductionsQuery.data ?? [],
    revenues: revenuesQuery.data ?? [],
    loading: profileQuery.isLoading || summaryQuery.isLoading,
    isError: profileQuery.isError || summaryQuery.isError,
    updateProfile,
    upsertDeduction,
    deleteDeduction,
    upsertRevenue,
    deleteRevenue,
    markReceived,
    unmarkReceived,
  };
}
