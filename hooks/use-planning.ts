import { keepPreviousData } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";

/**
 * Planejamento (router planning). Projeção mês a mês, alertas e resumo vêm
 * calculados do servidor, em centavos inteiros; a tela só exibe.
 * Mutações de despesa, renda, conta, fatura, meta e orçamento invalidam
 * `planning` inteiro.
 */
export function useProjection(months: number) {
  const query = trpc.planning.getProjection.useQuery({ months }, { placeholderData: keepPreviousData });
  return {
    projection: query.data,
    loading: query.isLoading,
    fetching: query.isFetching,
    isError: query.isError,
    refetch: query.refetch,
  };
}

export type Projection = NonNullable<ReturnType<typeof useProjection>["projection"]>;
export type ProjectionMonth = Projection["months"][number];
export type ProjectionAlert = Projection["alerts"][number];
