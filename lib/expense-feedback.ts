type ShowToast = (message: string, type?: 'success' | 'error' | 'info') => void;

/** Aviso após "Mandar para o próximo mês" (expense.copyToNextMonth). */
export function showMoveResult(show: ShowToast, created: boolean) {
  if (created) show('Copiada para o próximo mês!');
  else show('Esta despesa já existe no próximo mês.', 'info');
}

/** Aviso após "Gerar todas as próximas parcelas" (expense.generateInstallments). */
export function showInstallmentsResult(show: ShowToast, created: number) {
  if (created === 0) show('As próximas parcelas já existem.', 'info');
  else show(created === 1 ? '1 parcela gerada!' : `${created} parcelas geradas!`);
}
