import { useMemo } from "react";
import { keepPreviousData } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";
import {
  CategoryBudgets,
  Expense,
  ExpenseDeleteScope,
  ExpenseFormData,
  ExpenseScope,
  Income,
} from "@/types/expense";
import { fromCents, toCents } from "@/shared/money";

const DEFAULT_INCOME: Income = { salary: 0, vale: 0, other: 0 };

/** Convert a DB expense row to the UI Expense type */
export function toExpense(row: {
  id: number;
  name: string;
  category: string;
  value: string;
  date: string;
  month: string;
  quantity: string | null;
  paid: boolean | null;
  bank?: string | null;
  paymentType?: "debit" | "credit" | null;
  expenseType?: "fixed" | "variable" | null;
  debtorId?: number | null;
  debtorName?: string | null;
  installmentGroupId?: string | null;
  installmentNumber?: number | null;
  installmentTotal?: number | null;
  installmentEndMonth?: string | null;
  recurrenceId?: number | null;
}): Expense {
  return {
    id: row.id.toString(),
    name: row.name,
    category: row.category as Expense["category"],
    value: parseFloat(row.value),
    date: row.date,
    month: row.month,
    quantity: row.quantity ?? undefined,
    paid: row.paid ?? undefined,
    bank: row.bank ?? null,
    paymentType: row.paymentType ?? null,
    expenseType: row.expenseType ?? null,
    debtorId: row.debtorId ?? null,
    debtorName: row.debtorName ?? null,
    installmentGroupId: row.installmentGroupId ?? null,
    installmentNumber: row.installmentNumber ?? null,
    installmentTotal: row.installmentTotal ?? null,
    installmentEndMonth: row.installmentEndMonth ?? null,
    recurrenceId: row.recurrenceId ?? null,
  };
}

/** Dia do mês de uma data ISO (null se ausente). */
function dayOfDate(date: string | undefined): number | null {
  if (!date) return null;
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? null : d.getDate();
}

export function useExpenses(month: string) {
  const utils = trpc.useUtils();

  // ─── Queries ────────────────────────────────────────────────────────────────
  // keepPreviousData: ao trocar de mês, mantém o mês anterior na tela enquanto
  // o novo carrega, em vez de esvaziar a lista e mostrar o spinner.
  const expensesQuery = trpc.expense.getByMonth.useQuery({ month }, { placeholderData: keepPreviousData });
  const incomeQuery = trpc.income.get.useQuery();
  const budgetQuery = trpc.budget.get.useQuery({ month }, { placeholderData: keepPreviousData });

  const loading =
    expensesQuery.isLoading || incomeQuery.isLoading || budgetQuery.isLoading;

  const expenses: Expense[] = useMemo(
    () => (expensesQuery.data ?? []).map(toExpense).sort((a, b) => parseInt(b.id) - parseInt(a.id)),
    [expensesQuery.data],
  );

  const income: Income = useMemo(() => {
    const d = incomeQuery.data;
    if (!d) return DEFAULT_INCOME;
    return {
      salary: parseFloat(d.salary ?? "0"),
      vale: parseFloat(d.vale ?? "0"),
      other: parseFloat(d.other ?? "0"),
    };
  }, [incomeQuery.data]);

  const budget: number = useMemo(
    () => parseFloat(budgetQuery.data?.budget?.totalBudget ?? "0"),
    [budgetQuery.data],
  );

  const incomeOverride: number | null = useMemo(() => {
    const raw = budgetQuery.data?.budget?.incomeOverride;
    return raw != null ? parseFloat(raw) : null;
  }, [budgetQuery.data]);

  const categoryBudgets: CategoryBudgets = useMemo(() => {
    const rows = budgetQuery.data?.categoryBudgets ?? [];
    const result: CategoryBudgets = {};
    for (const row of rows) {
      result[row.category as keyof CategoryBudgets] = parseFloat(row.amount);
    }
    return result;
  }, [budgetQuery.data]);

  // ─── Mutations ──────────────────────────────────────────────────────────────
  // O servidor ajusta o saldo da conta ao criar/editar/excluir despesas de
  // débito e as compras no crédito mudam as faturas: bancos e cartões
  // recarregam junto.
  const invalidateBanks = () =>
    Promise.all([utils.bank.getAll.invalidate(), utils.bank.getById.invalidate(), utils.card.invalidate()]);
  const invalidateExpenses = () =>
    Promise.all([utils.expense.getByMonth.invalidate({ month }), invalidateBanks()]);
  const invalidateBudget = () => utils.budget.get.invalidate({ month });

  // Parcelas, recorrências e edições "esta e as próximas" mexem em vários
  // meses: invalida todos (e a tela de dívidas)
  const invalidateAllMonths = () =>
    Promise.all([
      utils.expense.getByMonth.invalidate(),
      utils.planning.getDebts.invalidate(),
      utils.recurrence.list.invalidate(),
      invalidateBanks(),
    ]);

  const createMut = trpc.expense.create.useMutation({ onSuccess: invalidateExpenses });
  const createRecurrenceMut = trpc.recurrence.create.useMutation({ onSuccess: invalidateAllMonths });
  const updateMut = trpc.expense.update.useMutation({
    onMutate: async (variables) => {
      await utils.expense.getByMonth.cancel({ month });
      const previous = utils.expense.getByMonth.getData({ month });
      utils.expense.getByMonth.setData({ month }, (old) =>
        old?.map((exp) =>
          exp.id === variables.id
            ? {
                ...exp,
                ...(variables.paid !== undefined && { paid: variables.paid }),
                ...(variables.name !== undefined && { name: variables.name }),
                ...(variables.value !== undefined && { value: String(variables.value) }),
                ...(variables.category !== undefined && { category: variables.category }),
              }
            : exp
        ) ?? old
      );
      return { previous };
    },
    onError: (_err, _vars, context) => {
      if (context?.previous) utils.expense.getByMonth.setData({ month }, context.previous);
    },
    onSettled: invalidateExpenses,
  });
  const deleteMut = trpc.expense.delete.useMutation({ onSuccess: invalidateExpenses });
  const generateInstallmentsMut = trpc.expense.generateInstallments.useMutation({ onSuccess: invalidateAllMonths });
  const copyToNextMonthMut = trpc.expense.copyToNextMonth.useMutation({ onSuccess: invalidateAllMonths });
  const budgetTotalMut = trpc.budget.updateTotal.useMutation({ onSuccess: invalidateBudget });
  const budgetCatMut = trpc.budget.updateCategories.useMutation({ onSuccess: invalidateBudget });
  const incomeOverrideMut = trpc.budget.updateIncomeOverride.useMutation();

  // ─── Actions ─────────────────────────────────────────────────────────────────

  const addExpense = async (expense: ExpenseFormData) => {
    const targetMonth = expense.targetMonth ?? month;
    if (expense.recurrence) {
      await createRecurrenceMut.mutateAsync({
        name: expense.name,
        category: expense.category,
        amountCents: toCents(expense.value),
        dayOfMonth: dayOfDate(expense.date),
        startMonth: targetMonth,
        endMonth: expense.recurrence.endMonth,
        paymentType: expense.paymentType ?? null,
        bankId: expense.recurrence.bankId,
        expenseType: expense.expenseType ?? "fixed",
      });
      return;
    }
    await createMut.mutateAsync({
      name: expense.name,
      category: expense.category,
      value: expense.value,
      date: expense.date ?? new Date().toISOString(),
      month: targetMonth,
      quantity: expense.quantity,
      paid: expense.paid,
      source: "manual",
      bank: expense.bank ?? undefined,
      paymentType: expense.paymentType ?? undefined,
      expenseType: expense.expenseType ?? undefined,
      debtorId: expense.debtorId ?? undefined,
      installments: expense.installments,
    });
    if (expense.installments) await invalidateAllMonths();
    else if (targetMonth !== month) await utils.expense.getByMonth.invalidate({ month: targetMonth });
  };

  const updateExpense = async (
    id: string,
    updates: Partial<Omit<Expense, "id" | "month">> & { scope?: ExpenseScope },
  ) => {
    await updateMut.mutateAsync({
      ...(updates.scope && { scope: updates.scope }),
      id: parseInt(id, 10),
      ...(updates.name !== undefined && { name: updates.name }),
      ...(updates.category !== undefined && { category: updates.category }),
      ...(updates.value !== undefined && { value: updates.value }),
      ...(updates.date !== undefined && { date: updates.date }),
      ...(updates.quantity !== undefined && { quantity: updates.quantity ?? null }),
      ...(updates.paid !== undefined && { paid: updates.paid }),
      ...("bank" in updates && { bank: updates.bank ?? null }),
      ...("paymentType" in updates && { paymentType: updates.paymentType ?? null }),
      ...("expenseType" in updates && { expenseType: updates.expenseType ?? null }),
      ...("debtorId" in updates && { debtorId: updates.debtorId ?? null }),
    });
    if (updates.scope === "thisAndFuture") await invalidateAllMonths();
  };

  const deleteExpense = async (id: string, scope?: ExpenseDeleteScope) => {
    await deleteMut.mutateAsync({ id: parseInt(id, 10), ...(scope && { scope }) });
    if (scope && scope !== "this") await invalidateAllMonths();
  };

  /**
   * Copia a despesa (próxima parcela) para o mês seguinte.
   * Retorna false quando ela já existia lá (nada foi criado).
   */
  const moveExpenseToNextMonth = async (id: string): Promise<boolean> => {
    const { created } = await copyToNextMonthMut.mutateAsync({ id: parseInt(id, 10) });
    return created;
  };

  /** Gera as parcelas restantes no servidor (idempotente). Retorna quantas foram criadas. */
  const generateRemainingInstallments = async (id: string): Promise<number> => {
    const { created } = await generateInstallmentsMut.mutateAsync({ id: parseInt(id, 10) });
    return created;
  };

  const updateBudget = async (newBudget: number) => {
    await budgetTotalMut.mutateAsync({ month, totalBudget: newBudget });
  };

  const updateIncomeOverride = async (value: number | null) => {
    const targetMonth = month; // captura o mês atual antes de qualquer re-render
    await incomeOverrideMut.mutateAsync({ month: targetMonth, incomeOverride: value });
    await Promise.all([
      utils.budget.get.invalidate({ month: targetMonth }),
      utils.history.getSummaries.invalidate(),
      utils.income.getSummary.invalidate({ month: targetMonth }),
    ]);
  };

  const updateCategoryBudgets = async (newCategoryBudgets: CategoryBudgets) => {
    const entries = Object.entries(newCategoryBudgets)
      .filter(([, amount]) => amount != null && amount > 0)
      .map(([category, amount]) => ({
        category: category as Expense["category"],
        amount: amount as number,
      }));
    await budgetCatMut.mutateAsync({ month, budgets: entries });
  };

  const reload = () => {
    invalidateExpenses();
    utils.income.get.invalidate();
    utils.budget.get.invalidate({ month });
  };

  // ─── Derived values ──────────────────────────────────────────────────────────
  const baseIncome = fromCents(toCents(income.salary) + toCents(income.vale) + toCents(income.other));
  const totalIncome = incomeOverride !== null ? incomeOverride : baseIncome;
  const totalExpenses = fromCents(expenses.reduce((sum, exp) => sum + toCents(exp.value), 0));
  const balance = fromCents(toCents(totalIncome) - toCents(totalExpenses));

  return {
    expenses,
    income,
    loading,
    budget,
    categoryBudgets,
    incomeOverride,
    totalIncome,
    totalExpenses,
    balance,
    addExpense,
    updateExpense,
    deleteExpense,
    moveExpenseToNextMonth,
    generateRemainingInstallments,
    updateBudget,
    updateCategoryBudgets,
    updateIncomeOverride,
    reload,
  };
}
