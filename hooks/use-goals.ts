import { keepPreviousData } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";

/**
 * Metas financeiras (router goal). Progresso, projeção, meta do mês e a
 * alocação do saldo vêm calculados do servidor, em centavos inteiros.
 * `detailId` carrega também os aportes e a agenda de metas mensais.
 */
export function useGoals(detailId: number | null = null) {
  const utils = trpc.useUtils();

  const listQuery = trpc.goal.list.useQuery(undefined, { placeholderData: keepPreviousData });
  const detailQuery = trpc.goal.get.useQuery({ id: detailId ?? 0 }, { enabled: detailId != null });

  // Metas mudam o limite seguro (guardado e aporte do mês); aportes entre contas mudam saldos
  const invalidate = () =>
    Promise.all([
      utils.goal.invalidate(),
      utils.budget.getStatus.invalidate(),
      utils.planning.invalidate(),
      utils.bank.getAll.invalidate(),
      utils.bank.getById.invalidate(),
    ]);

  const upsert = trpc.goal.upsert.useMutation({ onSuccess: invalidate });
  const remove = trpc.goal.delete.useMutation({ onSuccess: invalidate });
  const contribute = trpc.goal.contribute.useMutation({ onSuccess: invalidate });
  const deleteContribution = trpc.goal.deleteContribution.useMutation({ onSuccess: invalidate });
  const setMonthlyTarget = trpc.goal.setMonthlyTarget.useMutation({ onSuccess: invalidate });

  return {
    list: listQuery.data,
    loading: listQuery.isLoading,
    isError: listQuery.isError,
    detail: detailQuery.data,
    detailLoading: detailQuery.isLoading && detailId != null,
    upsert,
    remove,
    contribute,
    deleteContribution,
    setMonthlyTarget,
  };
}

export type GoalList = NonNullable<ReturnType<typeof useGoals>["list"]>;
export type GoalItem = GoalList["goals"][number];
export type GoalDetail = NonNullable<ReturnType<typeof useGoals>["detail"]>;
