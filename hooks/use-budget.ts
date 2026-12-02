import { keepPreviousData } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";

/**
 * Orçamento (router budget). Padrão vale para todo mês; o ajuste vale só para
 * `month`. Limite seguro, diário e semanal são calculados no servidor; valores
 * em centavos inteiros.
 */
export function useBudget(month: string, options: { status?: boolean; editor?: boolean } = {}) {
  const { status = true, editor = false } = options;
  const utils = trpc.useUtils();

  const statusQuery = trpc.budget.getStatus.useQuery({ month }, { enabled: status, placeholderData: keepPreviousData });
  const monthQuery = trpc.budget.get.useQuery({ month }, { enabled: editor, placeholderData: keepPreviousData });
  const defaultsQuery = trpc.budget.getDefaults.useQuery(undefined, { enabled: editor });

  const invalidate = () => Promise.all([utils.budget.invalidate(), utils.planning.invalidate()]);
  const updateDefaults = trpc.budget.updateDefaults.useMutation({ onSuccess: invalidate });
  const updateMonth = trpc.budget.updateMonth.useMutation({ onSuccess: invalidate });

  return {
    status: statusQuery.data,
    statusLoading: statusQuery.isLoading,
    statusError: statusQuery.isError,
    /** Linha do mês (ajustes) e orçamento resolvido. */
    monthBudget: monthQuery.data,
    defaults: defaultsQuery.data,
    editorLoading: monthQuery.isLoading || defaultsQuery.isLoading,
    editorError: monthQuery.isError || defaultsQuery.isError,
    updateDefaults,
    updateMonth,
  };
}
