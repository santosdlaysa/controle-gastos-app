import { trpc } from "@/lib/trpc";

/**
 * Simulador "Posso comprar?" (router simulation). `run` só calcula no
 * servidor (nada é gravado); `confirm` grava a compra simulada, idempotente
 * pelo clientRequestId, e recarrega o que a compra muda.
 */
export function useSimulation() {
  const utils = trpc.useUtils();
  const run = trpc.simulation.run.useMutation();
  const confirm = trpc.simulation.confirmPurchase.useMutation({
    onSuccess: () =>
      Promise.all([
        utils.expense.getByMonth.invalidate(),
        utils.bank.getAll.invalidate(),
        utils.bank.getById.invalidate(),
        utils.card.invalidate(),
        utils.budget.getStatus.invalidate(),
        utils.planning.invalidate(),
        utils.goal.invalidate(),
      ]),
  });
  return { run, confirm };
}

export type SimulationResult = NonNullable<ReturnType<typeof useSimulation>["run"]["data"]>;
