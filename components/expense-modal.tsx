import { useState, useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  ScrollView,
  Pressable,
  KeyboardAvoidingView,
  Platform,
  Dimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Expense, ExpenseDeleteScope, ExpenseFormData, ExpenseScope } from '@/types/expense';
import { trpc } from '@/lib/trpc';
import { getNextMonth } from '@/shared/expense-utils';
import { formatBRL, fromCents, parseBRL, splitInstallments, toCents, toMoneyInput } from '@/shared/money';

type MaybePromise = void | Promise<unknown>;
type Mode = 'single' | 'installments' | 'recurring';
type Confirm = 'delete' | 'move' | 'generate';

const MAX_INSTALLMENTS = 120;

function currentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}

/** "YYYY-MM" → "MM/AAAA" */
function monthLabel(month: string): string {
  const [y, m] = month.split('-');
  return `${m}/${y}`;
}

/** "MM/AAAA" (ou "M/AAAA") → "YYYY-MM"; null se inválido */
function parseMonthInput(text: string): string | null {
  const match = text.trim().match(/^(\d{1,2})\s*\/\s*(\d{4})$/);
  if (!match) return null;
  const m = parseInt(match[1], 10);
  if (m < 1 || m > 12) return null;
  return `${match[2]}-${String(m).padStart(2, '0')}`;
}

/** Prévia da divisão do valor total (resto do arredondamento na última parcela). */
function splitPreview(totalCents: number, count: number): string {
  const parts = splitInstallments(totalCents, count);
  const first = formatBRL(fromCents(parts[0]));
  const last = parts[count - 1];
  return last === parts[0] ? `${count}x de ${first}` : `${count - 1}x de ${first} + última de ${formatBRL(fromCents(last))}`;
}

interface ExpenseModalProps {
  visible: boolean;
  expense?: Expense;
  defaultBank?: string;
  defaultPaymentType?: 'debit' | 'credit';
  /** Mês corrente (YYYY-MM) ao qual a despesa pertence; usado para montar a data do dia escolhido */
  month?: string;
  allowMonthSelection?: boolean;
  hideBankField?: boolean;
  hidePaymentTypeField?: boolean;
  onClose: () => void;
  onSave: (data: ExpenseFormData) => MaybePromise;
  onDelete?: (id: string, scope: ExpenseDeleteScope) => MaybePromise;
  onMoveToNextMonth?: (id: string) => MaybePromise;
  onGenerateRemainingInstallments?: (id: string) => MaybePromise;
}

export function ExpenseModal({
  visible,
  expense,
  defaultBank,
  defaultPaymentType,
  month,
  allowMonthSelection = false,
  hideBankField,
  hidePaymentTypeField,
  onClose,
  onSave,
  onDelete,
  onMoveToNextMonth,
  onGenerateRemainingInstallments,
}: ExpenseModalProps) {
  const insets = useSafeAreaInsets();
  const [name, setName] = useState('');
  const [category, setCategory] = useState<string>('');
  const [quantity, setQuantity] = useState('');
  const [value, setValue] = useState('');
  const [day, setDay] = useState('');
  const [bank, setBank] = useState('');
  const [paymentType, setPaymentType] = useState<'debit' | 'credit' | null>(null);
  const [expenseType, setExpenseType] = useState<'fixed' | 'variable' | null>(null);
  const [debtorId, setDebtorId] = useState<number | null>(null);
  const [selectedMonth, setSelectedMonth] = useState(month ?? '');
  const [saving, setSaving] = useState(false);
  const [mode, setMode] = useState<Mode>('single');
  const [installmentCount, setInstallmentCount] = useState('2');
  const [installmentCurrent, setInstallmentCurrent] = useState('1');
  const [amountMode, setAmountMode] = useState<'perInstallment' | 'total'>('perInstallment');
  const [recurrenceEnd, setRecurrenceEnd] = useState('');
  const [scope, setScope] = useState<ExpenseScope>('this');
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);

  const isInstallment = !!expense?.installmentGroupId;
  const isRecurring = expense?.recurrenceId != null;
  /** Parcela ou recorrência: a edição pergunta "só esta" ou "esta e as próximas" */
  const hasScope = isInstallment || isRecurring;

  const { data: bankSuggestions = [] } = trpc.bank.getAll.useQuery();
  const { data: categoryList = [] } = trpc.category.getAll.useQuery();
  const { data: debtorList = [] } = trpc.debtor.getAll.useQuery();

  useEffect(() => {
    setError(null);
    setConfirm(null);
    setScope('this');
    setMode('single');
    setInstallmentCount('2');
    setInstallmentCurrent('1');
    setAmountMode('perInstallment');
    setRecurrenceEnd('');
    if (expense) {
      setName(expense.name);
      setCategory(expense.category);
      setQuantity(expense.quantity || '');
      setValue(toMoneyInput(expense.value));
      setBank(expense.bank || '');
      setPaymentType(expense.paymentType ?? null);
      setExpenseType(expense.expenseType ?? null);
      setDebtorId(expense.debtorId ?? null);
      setDay(expense.date ? String(new Date(expense.date).getDate()) : '');
    } else {
      setSelectedMonth(month ?? '');
      setName('');
      setCategory(categoryList[0]?.name ?? 'outro');
      setQuantity('');
      setValue('');
      setBank(defaultBank ?? '');
      setPaymentType(defaultPaymentType ?? null);
      setExpenseType(null);
      setDebtorId(null);
      // Pré-preenche com o dia de hoje quando o mês corrente é o mês atual
      setDay(!month || month === currentMonth() ? String(new Date().getDate()) : '');
    }
  }, [expense, visible]);

  /**
   * Executa a ação no servidor e só fecha o modal se ela der certo; em caso
   * de erro, mostra a mensagem no próprio modal. Também evita duplo toque.
   */
  const runAndClose = async (action: () => MaybePromise, errorMessage: string) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await action();
      onClose();
    } catch (err) {
      const detail = err instanceof Error && err.message ? ` ${err.message}` : '';
      setError(`${errorMessage}${detail}`);
      setConfirm(null);
    } finally {
      setSaving(false);
    }
  };

  const baseMonth = selectedMonth || month || currentMonth();
  const valueCents = toCents(parseBRL(value) ?? 0);
  const count = parseInt(installmentCount, 10);
  const installmentPreview =
    mode === 'installments' && valueCents > 0 && count >= 2 && count <= MAX_INSTALLMENTS
      ? amountMode === 'total'
        ? splitPreview(valueCents, count)
        : `Total de ${formatBRL(fromCents(valueCents * count))}`
      : null;

  const handleSave = () => {
    if (!name.trim()) {
      setError('Nome da despesa é obrigatório.');
      return;
    }

    const numValue = parseBRL(value);
    if (numValue == null || numValue <= 0) {
      setError('Valor deve ser um número positivo, como 1.500,00.');
      return;
    }

    // Monta a data a partir do dia escolhido dentro do mês corrente
    let date: string | undefined;
    if (day.trim()) {
      const dayNum = parseInt(day.trim(), 10);
      const [y, m] = baseMonth.split('-').map(Number);
      const daysInMonth = new Date(y, m, 0).getDate();
      if (isNaN(dayNum) || dayNum < 1 || dayNum > daysInMonth) {
        setError(`Dia deve ser um número entre 1 e ${daysInMonth}.`);
        return;
      }
      // Meio-dia local evita que a data "volte" um dia em fusos negativos
      date = new Date(y, m - 1, dayNum, 12, 0, 0).toISOString();
    }

    const data: ExpenseFormData = {
      name: name.trim(),
      category,
      // Texto livre "n/m" só em despesas antigas, sem grupo nem recorrência
      quantity: expense && !hasScope ? quantity.trim() || undefined : undefined,
      value: numValue,
      bank: bank.trim() || null,
      paymentType: paymentType ?? null,
      expenseType: expenseType ?? null,
      debtorId: debtorId ?? null,
      ...(!expense && selectedMonth && { targetMonth: selectedMonth }),
      ...(date && { date }),
      ...(expense && hasScope && { scope }),
    };

    if (!expense && mode === 'installments') {
      const current = parseInt(installmentCurrent, 10) || 1;
      if (!(count >= 2 && count <= MAX_INSTALLMENTS)) {
        setError(`Número de parcelas deve ser entre 2 e ${MAX_INSTALLMENTS}.`);
        return;
      }
      if (current < 1 || current > count) {
        setError(`Parcela inicial deve ser entre 1 e ${count}.`);
        return;
      }
      data.installments = { total: count, current, amountMode };
    }

    if (!expense && mode === 'recurring') {
      let endMonth: string | null = null;
      if (recurrenceEnd.trim()) {
        endMonth = parseMonthInput(recurrenceEnd);
        if (!endMonth) {
          setError('Término deve estar no formato MM/AAAA, como 12/2027.');
          return;
        }
        if (endMonth < baseMonth) {
          setError('O término não pode ser antes do primeiro mês.');
          return;
        }
      }
      let bankId: number | null = null;
      if (bank.trim()) {
        const found = bankSuggestions.find((b) => b.name === bank.trim());
        if (!found) {
          setError('Para despesa recorrente, escolha uma conta cadastrada ou "Dinheiro / Sem conta".');
          return;
        }
        bankId = found.id;
      }
      data.recurrence = { endMonth, bankId };
    }

    runAndClose(() => onSave(data), 'Não foi possível salvar a despesa.');
  };

  const confirmMessage = (): string => {
    if (confirm === 'move') return 'Copiar esta despesa (próxima parcela) para o próximo mês?';
    if (confirm === 'generate') return 'Gerar automaticamente todas as próximas parcelas deste lançamento nos próximos meses?';
    if (isInstallment) return `"${expense?.name}" faz parte de um parcelamento. O que deseja excluir?`;
    if (isRecurring) return `"${expense?.name}" é uma despesa recorrente. O que deseja excluir?`;
    return `Tem certeza que deseja excluir "${expense?.name}"?`;
  };

  const confirmActions = (): { label: string; tone: 'error' | 'primary'; run: () => void }[] => {
    if (!expense) return [];
    if (confirm === 'delete') {
      const del = (s: ExpenseDeleteScope) => () =>
        runAndClose(() => onDelete?.(expense.id, s), 'Não foi possível excluir a despesa.');
      if (!hasScope) return [{ label: 'Excluir', tone: 'error', run: del('this') }];
      return [
        { label: 'Só esta', tone: 'error', run: del('this') },
        { label: 'Esta e as próximas', tone: 'error', run: del('thisAndFuture') },
        { label: isInstallment ? 'Todas as parcelas' : 'Todas (as pagas ficam)', tone: 'error', run: del('all') },
      ];
    }
    if (confirm === 'move' && onMoveToNextMonth) {
      return [{
        label: 'Copiar',
        tone: 'primary',
        run: () => runAndClose(() => onMoveToNextMonth(expense.id), 'Não foi possível copiar para o próximo mês.'),
      }];
    }
    if (confirm === 'generate' && onGenerateRemainingInstallments) {
      return [{
        label: 'Gerar',
        tone: 'primary',
        run: () => runAndClose(() => onGenerateRemainingInstallments(expense.id), 'Não foi possível gerar as parcelas.'),
      }];
    }
    return [];
  };

  return (
    <Modal
      visible={visible}
      animationType="slide"
      transparent={true}
      onRequestClose={onClose}
    >
      {/* paddingTop mantém o modal abaixo da barra de status (hora/bateria);
          flexShrink deixa o conteúdo encolher e rolar quando o teclado abre */}
      <View style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.5)', paddingTop: insets.top + 12 }}>
      <Pressable style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }} onPress={onClose} />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'padding'}
        style={{ width: '100%', flexShrink: 1 }}
      >
        <View className="bg-background rounded-t-3xl p-6 pb-8" style={{ maxHeight: Dimensions.get('window').height * 0.85, flexShrink: 1 }}>
          <ScrollView showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {/* Header */}
            <View className="flex-row justify-between items-center mb-6">
              <Text className="text-2xl font-bold text-foreground">
                {expense ? 'Editar Despesa' : 'Adicionar Despesa'}
              </Text>
              <Pressable onPress={onClose}>
                <Text className="text-2xl text-muted">✕</Text>
              </Pressable>
            </View>

            {/* Name field */}
            <View className="mb-4">
              <Text className="text-sm font-semibold text-foreground mb-2">
                Nome da Despesa
              </Text>
              <TextInput
                className="bg-surface border border-border rounded-lg p-3 text-foreground"
                placeholder="Ex: Transporte"
                placeholderTextColor="#9BA1A6"
                value={name}
                onChangeText={setName}
              />
            </View>

            {/* Category field */}
            <View className="mb-4">
              <Text className="text-sm font-semibold text-foreground mb-2">
                Categoria
              </Text>
              <View className="flex-row flex-wrap gap-2">
                {categoryList.map((cat) => (
                  <Pressable
                    key={cat.name}
                    onPress={() => setCategory(cat.name)}
                    style={({ pressed }) => [
                      {
                        opacity: pressed ? 0.7 : 1,
                      },
                    ]}
                  >
                    <View
                      style={{
                        paddingHorizontal: 16,
                        paddingVertical: 8,
                        borderRadius: 999,
                        borderWidth: 2,
                        backgroundColor: category === cat.name ? cat.color : 'transparent',
                        borderColor: cat.color,
                      }}
                    >
                      <Text
                        style={{
                          fontSize: 14,
                          fontWeight: '500',
                          color: category === cat.name ? '#fff' : cat.color,
                        }}
                      >
                        {cat.label}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            </View>

            {/* Tipo de lançamento (nova despesa) */}
            {!expense && (
              <View className="mb-4">
                <Text className="text-sm font-semibold text-foreground mb-2">Tipo</Text>
                <View className="flex-row gap-2">
                  {choice(mode === 'single', 'Única', () => setMode('single'))}
                  {choice(mode === 'installments', 'Parcelada', () => setMode('installments'))}
                  {choice(mode === 'recurring', 'Recorrente', () => setMode('recurring'))}
                </View>
              </View>
            )}

            {!expense && mode === 'installments' && (
              <View className="mb-4">
                <View className="flex-row gap-3">
                  <View style={{ flex: 1 }}>
                    <Text className="text-sm font-semibold text-foreground mb-2">Nº de parcelas</Text>
                    <TextInput
                      className={inputClass}
                      placeholder="Ex: 10"
                      placeholderTextColor="#9BA1A6"
                      value={installmentCount}
                      onChangeText={(t) => setInstallmentCount(t.replace(/[^0-9]/g, '').slice(0, 3))}
                      keyboardType="number-pad"
                      maxLength={3}
                    />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text className="text-sm font-semibold text-foreground mb-2">Parcela atual</Text>
                    <TextInput
                      className={inputClass}
                      placeholder="1"
                      placeholderTextColor="#9BA1A6"
                      value={installmentCurrent}
                      onChangeText={(t) => setInstallmentCurrent(t.replace(/[^0-9]/g, '').slice(0, 3))}
                      keyboardType="number-pad"
                      maxLength={3}
                    />
                  </View>
                </View>
                <Text className="text-xs text-muted mt-2">
                  As parcelas seguintes são lançadas nos próximos meses automaticamente.
                </Text>
              </View>
            )}

            {!expense && mode === 'recurring' && (
              <View className="mb-4">
                <Text className="text-sm font-semibold text-foreground mb-2">Término (opcional)</Text>
                <TextInput
                  className={inputClass}
                  placeholder="MM/AAAA — vazio = sem término"
                  placeholderTextColor="#9BA1A6"
                  value={recurrenceEnd}
                  onChangeText={(t) => setRecurrenceEnd(t.replace(/[^0-9/]/g, '').slice(0, 7))}
                  keyboardType="numbers-and-punctuation"
                  maxLength={7}
                />
                <Text className="text-xs text-muted mt-2">
                  Lançada todo mês a partir do mês escolhido, no dia informado.
                </Text>
              </View>
            )}

            {/* Parcela ou recorrência existente: alcance da edição */}
            {expense && hasScope && (
              <View className="mb-4">
                <Text className="text-xs text-muted mb-2">
                  {isInstallment
                    ? `Parcela ${expense.installmentNumber} de ${expense.installmentTotal}` +
                      (expense.installmentEndMonth ? ` · última em ${monthLabel(expense.installmentEndMonth)}` : '')
                    : 'Despesa recorrente mensal'}
                </Text>
                <Text className="text-sm font-semibold text-foreground mb-2">Aplicar alterações em</Text>
                <View className="flex-row gap-2">
                  {choice(scope === 'this', 'Só esta', () => setScope('this'))}
                  {choice(scope === 'thisAndFuture', 'Esta e as próximas', () => setScope('thisAndFuture'))}
                </View>
              </View>
            )}

            {/* Texto livre legado (despesas antigas sem grupo) */}
            {expense && !hasScope && (
              <View className="mb-4">
                <Text className="text-sm font-semibold text-foreground mb-2">
                  Quantidade/Parcelas (opcional)
                </Text>
                <TextInput
                  className={inputClass}
                  placeholder="Ex: 5/10"
                  placeholderTextColor="#9BA1A6"
                  value={quantity}
                  onChangeText={setQuantity}
                />
              </View>
            )}

            {/* Day field */}
            {!expense && allowMonthSelection && month && (
              <View className="mb-4">
                <Text className="text-sm font-semibold text-foreground mb-2">Mês do lançamento</Text>
                <View className="flex-row gap-2">
                  {[month, getNextMonth(month)].map((option) => (
                    <Pressable key={option} onPress={() => setSelectedMonth(option)} style={{ flex: 1 }}>
                      <View className={cn(
                        'rounded-lg border-2 px-3 py-3 items-center',
                        selectedMonth === option ? 'bg-primary border-primary' : 'bg-surface border-border',
                      )}>
                        <Text className={cn('text-sm font-semibold', selectedMonth === option ? 'text-background' : 'text-foreground')}>
                          {option === month ? 'Este mês' : 'Próximo mês'}
                        </Text>
                        <Text className={cn('text-xs mt-1', selectedMonth === option ? 'text-background' : 'text-muted')}>
                          {option}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}

            <View className="mb-4">
              <Text className="text-sm font-semibold text-foreground mb-2">
                {!expense && mode === 'recurring' ? 'Dia do vencimento (opcional)' : 'Dia do mês (opcional)'}
              </Text>
              <TextInput
                className="bg-surface border border-border rounded-lg p-3 text-foreground"
                placeholder="Ex: 15"
                placeholderTextColor="#9BA1A6"
                value={day}
                onChangeText={(t) => setDay(t.replace(/[^0-9]/g, '').slice(0, 2))}
                keyboardType="number-pad"
                maxLength={2}
              />
            </View>

            {/* Bank field */}
            {!hideBankField && <View className="mb-4">
              <Text className="text-sm font-semibold text-foreground mb-2">
                Banco/Cartão (opcional)
              </Text>
              <TextInput
                className="bg-surface border border-border rounded-lg p-3 text-foreground"
                placeholder="Ex: Nubank, Bradesco"
                placeholderTextColor="#9BA1A6"
                value={bank}
                onChangeText={setBank}
              />
              <View className="flex-row flex-wrap gap-2 mt-2">
                {/* Opção: sem conta / dinheiro */}
                <Pressable
                  onPress={() => setBank('')}
                  style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                >
                  <View
                    className={cn(
                      'px-3 py-1 rounded-full border',
                      bank.trim() === ''
                        ? 'bg-primary border-primary'
                        : 'bg-surface border-border'
                    )}
                  >
                    <Text
                      className={cn(
                        'text-xs font-medium',
                        bank.trim() === '' ? 'text-background' : 'text-foreground'
                      )}
                    >
                      💵 Dinheiro / Sem conta
                    </Text>
                  </View>
                </Pressable>
                {bankSuggestions.map((suggestion) => (
                  <Pressable
                    key={suggestion.id}
                    onPress={() => setBank(suggestion.name)}
                    style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                  >
                    <View
                      className={cn(
                        'px-3 py-1 rounded-full border',
                        bank === suggestion.name
                          ? 'bg-primary border-primary'
                          : 'bg-surface border-border'
                      )}
                    >
                      <Text
                        className={cn(
                          'text-xs font-medium',
                          bank === suggestion.name ? 'text-background' : 'text-foreground'
                        )}
                      >
                        {suggestion.name}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            </View>}

            {/* Payment type field */}
            {!hidePaymentTypeField && <View className="mb-4">
              <Text className="text-sm font-semibold text-foreground mb-2">
                Tipo de Pagamento (opcional)
              </Text>
              <View className="flex-row gap-2">
                {(['debit', 'credit'] as const).map((type) => (
                  <Pressable
                    key={type}
                    onPress={() => setPaymentType(paymentType === type ? null : type)}
                    style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, flex: 1 }]}
                  >
                    <View
                      className={cn(
                        'py-3 rounded-lg border-2 items-center',
                        paymentType === type
                          ? 'bg-primary border-primary'
                          : 'bg-surface border-border'
                      )}
                    >
                      <Text className={cn(
                        'text-sm font-semibold',
                        paymentType === type ? 'text-background' : 'text-foreground'
                      )}>
                        {type === 'debit' ? 'Débito' : 'Crédito'}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            </View>}

            {/* Expense type field */}
            <View className="mb-4">
              <Text className="text-sm font-semibold text-foreground mb-2">
                Natureza
              </Text>
              <View className="flex-row gap-2">
                {(['fixed', 'variable'] as const).map((type) => (
                  <Pressable
                    key={type}
                    onPress={() => setExpenseType(expenseType === type ? null : type)}
                    style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, flex: 1 }]}
                  >
                    <View
                      className={cn(
                        'py-3 rounded-lg border-2 items-center',
                        expenseType === type
                          ? 'bg-primary border-primary'
                          : 'bg-surface border-border'
                      )}
                    >
                      <Text className={cn(
                        'text-sm font-semibold',
                        expenseType === type ? 'text-background' : 'text-foreground'
                      )}>
                        {type === 'fixed' ? 'Fixo' : 'Variável'}
                      </Text>
                    </View>
                  </Pressable>
                ))}
              </View>
            </View>

            {/* Debtor field */}
            {debtorList.length > 0 && (
              <View className="mb-4">
                <Text className="text-sm font-semibold text-foreground mb-2">
                  Devedor (opcional)
                </Text>
                <View className="flex-row flex-wrap gap-2">
                  <Pressable
                    onPress={() => setDebtorId(null)}
                    style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                  >
                    <View
                      className={cn(
                        'px-3 py-2 rounded-full border',
                        debtorId === null
                          ? 'bg-primary border-primary'
                          : 'bg-surface border-border'
                      )}
                    >
                      <Text className={cn(
                        'text-xs font-medium',
                        debtorId === null ? 'text-background' : 'text-foreground'
                      )}>
                        Nenhum
                      </Text>
                    </View>
                  </Pressable>
                  {debtorList.map((d) => (
                    <Pressable
                      key={d.id}
                      onPress={() => setDebtorId(debtorId === d.id ? null : d.id)}
                      style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
                    >
                      <View
                        className={cn(
                          'px-3 py-2 rounded-full border',
                          debtorId === d.id
                            ? 'bg-primary border-primary'
                            : 'bg-surface border-border'
                        )}
                      >
                        <Text className={cn(
                          'text-xs font-medium',
                          debtorId === d.id ? 'text-background' : 'text-foreground'
                        )}>
                          {d.name}
                        </Text>
                      </View>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}

            {/* Value field */}
            <View className="mb-6">
              {!expense && mode === 'installments' && (
                <View className="flex-row gap-2 mb-3">
                  {choice(amountMode === 'perInstallment', 'Valor da parcela', () => setAmountMode('perInstallment'))}
                  {choice(amountMode === 'total', 'Valor total', () => setAmountMode('total'))}
                </View>
              )}
              <Text className="text-sm font-semibold text-foreground mb-2">
                {!expense && mode === 'installments'
                  ? amountMode === 'total' ? 'Valor total (R$)' : 'Valor da parcela (R$)'
                  : !expense && mode === 'recurring' ? 'Valor mensal (R$)' : 'Valor (R$)'}
              </Text>
              <TextInput
                className="bg-surface border border-border rounded-lg p-3 text-foreground"
                placeholder="0,00"
                placeholderTextColor="#9BA1A6"
                value={value}
                onChangeText={setValue}
                keyboardType="decimal-pad"
              />
              {!!installmentPreview && <Text className="text-xs text-muted mt-2">{installmentPreview}</Text>}
            </View>

            {!!error && (
              <View className="mb-4 rounded-lg border border-error p-3">
                <Text className="text-sm text-error">{error}</Text>
              </View>
            )}

            {/* Buttons */}
            {confirm ? (
              <View className="gap-3">
                <Text className="text-base font-semibold text-foreground">{confirmMessage()}</Text>
                {confirmActions().map((action) => (
                  <Pressable
                    key={action.label}
                    onPress={action.run}
                    disabled={saving}
                    style={({ pressed }) => [{ opacity: saving ? 0.6 : pressed ? 0.9 : 1 }]}
                  >
                    <View className={cn('rounded-lg p-4 items-center', action.tone === 'error' ? 'bg-error' : 'bg-primary')}>
                      <Text className="text-background font-semibold text-base">{action.label}</Text>
                    </View>
                  </Pressable>
                ))}
                <Pressable onPress={() => setConfirm(null)} style={({ pressed }) => [{ opacity: pressed ? 0.9 : 1 }]}>
                  <View className="bg-surface border border-border rounded-lg p-4 items-center">
                    <Text className="text-foreground font-semibold text-base">Voltar</Text>
                  </View>
                </Pressable>
              </View>
            ) : (
            <View className="gap-3">
              <Pressable
                onPress={handleSave}
                disabled={saving}
                style={({ pressed }) => [
                  {
                    opacity: saving ? 0.6 : pressed ? 0.9 : 1,
                  },
                ]}
              >
                <View className="bg-primary rounded-lg p-4 items-center">
                  <Text className="text-background font-semibold text-base">
                    {saving ? 'Salvando...' : expense ? 'Atualizar' : 'Adicionar'}
                  </Text>
                </View>
              </Pressable>

              {expense && expense.quantity && (
                <>
                  {onMoveToNextMonth && (
                    <Pressable
                      onPress={() => setConfirm('move')}
                      style={({ pressed }) => [
                        {
                          opacity: pressed ? 0.9 : 1,
                        },
                      ]}
                    >
                      <View className="bg-success rounded-lg p-4 items-center">
                        <Text className="text-background font-semibold text-base">
                          Mandar próxima parcela para próximo mês
                        </Text>
                      </View>
                    </Pressable>
                  )}

                  {onGenerateRemainingInstallments && (
                    <Pressable
                      onPress={() => setConfirm('generate')}
                      style={({ pressed }) => [
                        {
                          opacity: pressed ? 0.9 : 1,
                        },
                      ]}
                    >
                      <View className="bg-primary rounded-lg p-4 items-center">
                        <Text className="text-background font-semibold text-base">
                          Gerar todas as próximas parcelas
                        </Text>
                      </View>
                    </Pressable>
                  )}
                </>
              )}

              {expense && onDelete && (
                <Pressable
                  onPress={() => setConfirm('delete')}
                  style={({ pressed }) => [
                    {
                      opacity: pressed ? 0.9 : 1,
                    },
                  ]}
                >
                  <View className="bg-error rounded-lg p-4 items-center">
                    <Text className="text-background font-semibold text-base">
                      Deletar
                    </Text>
                  </View>
                </Pressable>
              )}

              <Pressable
                onPress={onClose}
                style={({ pressed }) => [
                  {
                    opacity: pressed ? 0.9 : 1,
                  },
                ]}
              >
                <View className="bg-surface border border-border rounded-lg p-4 items-center">
                  <Text className="text-foreground font-semibold text-base">
                    Cancelar
                  </Text>
                </View>
              </Pressable>
            </View>
            )}
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const inputClass = 'bg-surface border border-border rounded-lg p-3 text-foreground';

/** Botão de opção (segmentado), no mesmo estilo de Débito/Crédito. */
function choice(selected: boolean, label: string, onPress: () => void) {
  return (
    <Pressable key={label} onPress={onPress} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, flex: 1 }]}>
      <View className={cn('py-3 px-2 rounded-lg border-2 items-center', selected ? 'bg-primary border-primary' : 'bg-surface border-border')}>
        <Text className={cn('text-sm font-semibold text-center', selected ? 'text-background' : 'text-foreground')}>{label}</Text>
      </View>
    </Pressable>
  );
}

function cn(...classes: (string | boolean | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}
