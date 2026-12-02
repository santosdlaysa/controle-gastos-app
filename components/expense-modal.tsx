import { useState, useEffect } from 'react';
import {
  Modal,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  ScrollView,
  Pressable,
  Alert,
  KeyboardAvoidingView,
  Platform,
  Dimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Expense, ExpenseCategory } from '@/types/expense';
import { trpc } from '@/lib/trpc';
import { getNextMonth } from '@/shared/expense-utils';
import { parseBRL, toMoneyInput } from '@/shared/money';

type MaybePromise = void | Promise<unknown>;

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
  onSave: (data: Omit<Expense, 'id' | 'date' | 'month'> & { date?: string; targetMonth?: string }) => MaybePromise;
  onDelete?: (id: string) => MaybePromise;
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

  const { data: bankSuggestions = [] } = trpc.bank.getAll.useQuery();
  const { data: categoryList = [] } = trpc.category.getAll.useQuery();
  const { data: debtorList = [] } = trpc.debtor.getAll.useQuery();

  useEffect(() => {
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
      const now = new Date();
      const currentMonthStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
      setDay(!month || month === currentMonthStr ? String(now.getDate()) : '');
    }
  }, [expense, visible]);

  /**
   * Executa a ação no servidor e só fecha o modal se ela der certo; em caso
   * de erro, avisa e mantém o modal aberto. Também evita duplo toque.
   */
  const runAndClose = async (action: () => MaybePromise, errorMessage: string) => {
    if (saving) return;
    setSaving(true);
    try {
      await action();
      onClose();
    } catch (err) {
      const detail = err instanceof Error && err.message ? `\n\n${err.message}` : '';
      Alert.alert('Erro', `${errorMessage}${detail}`);
    } finally {
      setSaving(false);
    }
  };

  const handleSave = () => {
    if (!name.trim()) {
      Alert.alert('Erro', 'Nome da despesa é obrigatório');
      return;
    }

    const numValue = parseBRL(value);
    if (numValue == null || numValue <= 0) {
      Alert.alert('Erro', 'Valor deve ser um número positivo, como 1.500,00');
      return;
    }

    // Monta a data a partir do dia escolhido dentro do mês corrente
    let date: string | undefined;
    if (day.trim()) {
      const dayNum = parseInt(day.trim(), 10);
      const [y, m] = (selectedMonth || month || `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`)
        .split('-')
        .map(Number);
      const daysInMonth = new Date(y, m, 0).getDate();
      if (isNaN(dayNum) || dayNum < 1 || dayNum > daysInMonth) {
        Alert.alert('Erro', `Dia deve ser um número entre 1 e ${daysInMonth}`);
        return;
      }
      // Meio-dia local evita que a data "volte" um dia em fusos negativos
      date = new Date(y, m - 1, dayNum, 12, 0, 0).toISOString();
    }

    const data = {
      name: name.trim(),
      category,
      quantity: quantity.trim() || undefined,
      value: numValue,
      bank: bank.trim() || null,
      paymentType: paymentType ?? null,
      expenseType: expenseType ?? null,
      debtorId: debtorId ?? null,
      ...(!expense && selectedMonth && { targetMonth: selectedMonth }),
      ...(date && { date }),
    };
    runAndClose(() => onSave(data), 'Não foi possível salvar a despesa.');
  };

  const handleDelete = () => {
    if (!expense) return;

    Alert.alert(
      'Confirmar exclusão',
      `Tem certeza que deseja deletar "${expense.name}"?`,
      [
        { text: 'Cancelar', onPress: () => {} },
        {
          text: 'Deletar',
          onPress: () => {
            runAndClose(() => onDelete?.(expense.id), 'Não foi possível excluir a despesa.');
          },
          style: 'destructive',
        },
      ]
    );
  };

  const handleMoveToNextMonth = () => {
    if (!expense || !onMoveToNextMonth) return;

    Alert.alert(
      'Mover para próximo mês',
      'Deseja mover esta despesa (próxima parcela) para o próximo mês?',
      [
        { text: 'Cancelar', onPress: () => {} },
        {
          text: 'Mover',
          onPress: () => {
            runAndClose(() => onMoveToNextMonth(expense.id), 'Não foi possível copiar para o próximo mês.');
          },
        },
      ]
    );
  };

  const handleGenerateInstallments = () => {
    if (!expense || !onGenerateRemainingInstallments || !expense.quantity) return;

    Alert.alert(
      'Gerar próximas parcelas',
      'Deseja gerar automaticamente todas as próximas parcelas deste lançamento nos próximos meses?',
      [
        { text: 'Cancelar', onPress: () => {} },
        {
          text: 'Gerar',
          onPress: () => {
            runAndClose(() => onGenerateRemainingInstallments(expense.id), 'Não foi possível gerar as parcelas.');
          },
        },
      ]
    );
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

            {/* Quantity field */}
            <View className="mb-4">
              <Text className="text-sm font-semibold text-foreground mb-2">
                Quantidade/Parcelas (opcional)
              </Text>
              <TextInput
                className="bg-surface border border-border rounded-lg p-3 text-foreground"
                placeholder="Ex: 5/10"
                placeholderTextColor="#9BA1A6"
                value={quantity}
                onChangeText={setQuantity}
              />
            </View>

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
                Dia do mês (opcional)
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
              <Text className="text-sm font-semibold text-foreground mb-2">
                Valor (R$)
              </Text>
              <TextInput
                className="bg-surface border border-border rounded-lg p-3 text-foreground"
                placeholder="0,00"
                placeholderTextColor="#9BA1A6"
                value={value}
                onChangeText={setValue}
                keyboardType="decimal-pad"
              />
            </View>

            {/* Buttons */}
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
                      onPress={handleMoveToNextMonth}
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
                      onPress={handleGenerateInstallments}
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

              {expense && (
                <Pressable
                  onPress={handleDelete}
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
          </ScrollView>
        </View>
      </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

function cn(...classes: (string | boolean | undefined)[]) {
  return classes.filter(Boolean).join(' ');
}
