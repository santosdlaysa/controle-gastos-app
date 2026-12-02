import { router, protectedProcedure } from "./_core/trpc";
import { getMonthlyHistory } from "./expense-db";

export const historyRouter = router({
  /**
   * Resumo por mês: total de despesas, renda considerada (override do mês ou
   * renda base) e saldo, calculados no servidor em centavos.
   */
  getSummaries: protectedProcedure.query(async ({ ctx }) => {
    const { baseIncome, months } = await getMonthlyHistory(ctx.user.id);
    return { baseIncome, monthlyData: months };
  }),
});
