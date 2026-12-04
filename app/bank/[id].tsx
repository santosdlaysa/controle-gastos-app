import { useState, useCallback, useMemo } from 'react';
import {
  View, Text, ScrollView, Pressable, ActivityIndicator,
  TouchableOpacity, FlatList, TextInput, Modal,
  KeyboardAvoidingView, Platform,
} from 'react-native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { Image } from 'expo-image';
import { ScreenContainer } from '@/components/screen-container';
import { ExpenseItem } from '@/components/expense-item';
import { ExpenseModal } from '@/components/expense-modal';
import { useColors } from '@/hooks/use-colors';
import { toExpense, useExpenses } from '@/hooks/use-expenses';
import { useCardInvoice } from '@/hooks/use-cards';
import { CardInvoicePanel } from '@/components/card-invoice';
import { useCategories } from '@/hooks/use-categories';
import { trpc } from '@/lib/trpc';
import { Expense, ExpenseFormData, CATEGORY_LABELS, CATEGORY_COLORS } from '@/types/expense';
import { Toast, useToast } from '@/components/toast';
import { showInstallmentsResult, showMoveResult } from '@/lib/expense-feedback';
import { TransferModal } from '@/components/transfer-modal';
import { formatBRL, fromCents, parseBRL, toCents } from '@/shared/money';
import { showAlert } from '@/lib/alert';

// ─── Helpers ─────────────────────────────────────────────────────────────────

function fmt(value: number) {
  return value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

const getCurrentMonth = () => {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
};

const getMonthName = (monthStr: string) => {
  const [year, month] = monthStr.split('-');
  const date = new Date(parseInt(year), parseInt(month) - 1);
  return date.toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
};

const addMonths = (monthStr: string, months: number) => {
  const [year, month] = monthStr.split('-');
  const date = new Date(parseInt(year), parseInt(month) - 1 + months);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
};

const BANK_PALETTE = ['#6366F1','#EC4899','#F59E0B','#10B981','#3B82F6','#EF4444','#8B5CF6','#14B8A6','#F97316','#06B6D4'];
function bankColor(name: string) {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
  return BANK_PALETTE[Math.abs(h) % BANK_PALETTE.length];
}

const BANK_DOMAINS: Record<string, string> = {
  'nubank': 'nubank.com.br', 'itaú': 'itau.com.br', 'itau': 'itau.com.br',
  'bradesco': 'bradesco.com.br', 'santander': 'santander.com.br',
  'banco do brasil': 'bb.com.br', 'bb': 'bb.com.br',
  'caixa': 'caixa.gov.br', 'inter': 'inter.co',
  'c6': 'c6bank.com.br', 'c6bank': 'c6bank.com.br',
  'next': 'next.me', 'picpay': 'picpay.com',
  'sicoob': 'sicoob.com.br', 'sicredi': 'sicredi.com.br',
  'xp': 'xpi.com.br', 'btg': 'btgpactual.com',
  'neon': 'neon.com.br', 'mercado pago': 'mercadopago.com.br',
  'pagbank': 'pagbank.com.br', 'wise': 'wise.com',
};

function getBankDomain(name: string): string | null {
  const key = name.toLowerCase().trim();
  if (BANK_DOMAINS[key]) return BANK_DOMAINS[key];
  for (const k of Object.keys(BANK_DOMAINS)) {
    if (key.includes(k) || k.includes(key)) return BANK_DOMAINS[k];
  }
  return null;
}

function BankLogo({ name, size = 36 }: { name: string; size?: number }) {
  const domain = getBankDomain(name);
  const bc = bankColor(name);
  const initials = name.trim().split(/\s+/).slice(0, 2).map(w => w[0].toUpperCase()).join('');
  const radius = size * 0.28;
  if (domain) {
    return (
      <Image
        source={{ uri: `https://www.google.com/s2/favicons?sz=64&domain=${domain}` }}
        style={{ width: size, height: size, borderRadius: radius }}
        contentFit="contain"
        placeholder={{ color: bc + '25' }}
      />
    );
  }
  return (
    <View style={{ width: size, height: size, borderRadius: radius, backgroundColor: bc + '25', alignItems: 'center', justifyContent: 'center' }}>
      <Text style={{ fontSize: size * 0.35, fontWeight: '800', color: bc }}>{initials}</Text>
    </View>
  );
}

// ─── Screen ───────────────────────────────────────────────────────────────────

export default function BankDetailScreen() {
  const insets = useSafeAreaInsets();
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const colors = useColors();
  const bankId = parseInt(id ?? '0', 10);

  const [currentMonth, setCurrentMonth] = useState(getCurrentMonth());
  /** Aba escolhida pelo usuário; null = padrão pelo tipo da conta */
  const [paymentTypeChoice, setPaymentTypeFilter] = useState<'debit' | 'credit' | null>(null);
  const [selectedCategory, setSelectedCategory] = useState<string | 'all'>('all');
  const [showOnlyUnpaid, setShowOnlyUnpaid] = useState(false);
  const [showOnlyInstallments, setShowOnlyInstallments] = useState(false);
  const [modalVisible, setModalVisible] = useState(false);
  const [selectedExpense, setSelectedExpense] = useState<Expense | undefined>();
  const [bankBalanceEditVisible, setBankBalanceEditVisible] = useState(false);
  const [bankBalanceInput, setBankBalanceInput] = useState('');
  const [bankReceivedInput, setBankReceivedInput] = useState('');
  const [closingDayInput, setClosingDayInput] = useState('');
  const [dueDayInput, setDueDayInput] = useState('');
  const [fabMenuVisible, setFabMenuVisible] = useState(false);
  const [transferVisible, setTransferVisible] = useState(false);
  const { toast, show: showToast } = useToast();

  const { data: bank } = trpc.bank.getById.useQuery({ id: bankId }, { enabled: bankId > 0 });
  const { data: allBanks } = trpc.bank.getAll.useQuery();
  const bankUtils = trpc.useUtils();
  const updateBankLimits = trpc.bank.updateLimits.useMutation();
  // Cartão de crédito abre direto na fatura (aba Crédito); conta comum, no débito
  const paymentTypeFilter: 'debit' | 'credit' = paymentTypeChoice ?? (bank?.isCredit ? 'credit' : 'debit');
  const isCreditView = paymentTypeFilter === 'credit';
  // No crédito, o mês navegado é a competência da fatura (mês do vencimento)
  const card = useCardInvoice(bankId, currentMonth, isCreditView);
  const invoiceExpenses = useMemo(() => (card.invoice?.items ?? []).map(toExpense), [card.invoice?.items]);

  const {
    expenses,
    loading,
    addExpense,
    updateExpense,
    deleteExpense,
    moveExpenseToNextMonth,
    generateRemainingInstallments,
  } = useExpenses(currentMonth);

  const { colorMap, labelMap, iconMap } = useCategories();

  // Filter expenses for this bank + payment type + other filters
  const { filteredExpenses, filteredTotal, categoryTotals } = useMemo(() => {
    // Crédito: compras da fatura (servidor); débito: despesas do mês nesta conta
    const bankExpenses = isCreditView
      ? invoiceExpenses
      : expenses.filter(e => e.bank === bank?.name && e.paymentType === paymentTypeFilter);
    const totals: Record<string, number> = {};
    for (const e of bankExpenses) {
      totals[e.category] = (totals[e.category] || 0) + e.value;
    }
    const filtered = bankExpenses.filter(e => {
      if (selectedCategory !== 'all' && e.category !== selectedCategory) return false;
      if (showOnlyUnpaid && e.paid) return false;
      if (showOnlyInstallments && !e.quantity) return false;
      return true;
    });
    return {
      filteredExpenses: filtered,
      filteredTotal: filtered.reduce((s, e) => s + e.value, 0),
      categoryTotals: totals,
    };
  }, [expenses, invoiceExpenses, isCreditView, bank?.name, paymentTypeFilter, selectedCategory, showOnlyUnpaid, showOnlyInstallments]);

  // Despesas deste banco sem paymentType
  const uncategorizedPayment = useMemo(
    () => expenses.filter(e => e.bank === bank?.name && !e.paymentType),
    [expenses, bank?.name]
  );
  const [uncategorizedModalVisible, setUncategorizedModalVisible] = useState(false);

  // Balance info
  const debitBalance = bank?.debitBalance != null ? parseFloat(String(bank.debitBalance)) : null;
  const creditLimit = bank?.creditLimit != null ? parseFloat(String(bank.creditLimit)) : null;
  const availableLimitCents = card.invoice?.card.availableLimitCents ?? null;

  const openBalanceEdit = () => {
    setBankBalanceInput(paymentTypeFilter === 'debit'
      ? (debitBalance != null ? formatBRL(debitBalance, { symbol: false }) : '')
      : (creditLimit != null ? formatBRL(creditLimit, { symbol: false }) : ''));
    setBankReceivedInput('');
    setClosingDayInput(bank?.closingDay != null ? String(bank.closingDay) : '');
    setDueDayInput(bank?.dueDay != null ? String(bank.dueDay) : '');
    setBankBalanceEditVisible(true);
  };

  const bc = bank ? bankColor(bank.name) : '#0a7ea4';

  // Active categories (only those with expenses)
  const activeCategories = useMemo(() => {
    return Object.keys(categoryTotals).filter(c => categoryTotals[c] > 0);
  }, [categoryTotals]);

  const handleAddExpense = useCallback(() => {
    setSelectedExpense(undefined);
    setModalVisible(true);
  }, []);

  // O saldo da conta é ajustado pelo servidor (ver server/bank-balance.ts)
  const handleSaveExpense = useCallback(async (data: ExpenseFormData) => {
    if (selectedExpense) {
      await updateExpense(selectedExpense.id, data);
      showToast('Despesa atualizada!');
    } else {
      await addExpense(data);
      showToast('Despesa adicionada!');
    }
  }, [selectedExpense, addExpense, updateExpense, showToast]);

  return (
    <ScreenContainer className="p-0">
      <ScrollView showsVerticalScrollIndicator={false} style={{ backgroundColor: colors.background }}>

        {/* ─── HERO ─────────────────────────────────────── */}
        <View style={{ backgroundColor: '#0c3a5e' }}>

          {/* Linha 1: voltar + logo + nome + mês */}
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 16, paddingBottom: 8, gap: 10 }}>
            <Pressable onPress={() => router.back()} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 4 }]}>
              <MaterialIcons name="arrow-back" size={24} color="rgba(255,255,255,0.9)" />
            </Pressable>
            {bank && <BankLogo name={bank.name} size={28} />}
            <Text style={{ flex: 1, fontSize: 16, fontWeight: '700', color: '#fff' }} numberOfLines={1}>
              {bank?.name ?? '...'}
            </Text>
            <Pressable onPress={() => setCurrentMonth(addMonths(currentMonth, -1))} style={({ pressed }) => [{ opacity: pressed ? 0.5 : 1, padding: 4 }]}>
              <MaterialIcons name="chevron-left" size={24} color="rgba(255,255,255,0.6)" />
            </Pressable>
            <Text style={{ color: 'rgba(255,255,255,0.9)', fontSize: 13, fontWeight: '600', textTransform: 'capitalize' }}>
              {getMonthName(currentMonth)}
            </Text>
            <Pressable onPress={() => setCurrentMonth(addMonths(currentMonth, 1))} style={({ pressed }) => [{ opacity: pressed ? 0.5 : 1, padding: 4 }]}>
              <MaterialIcons name="chevron-right" size={24} color="rgba(255,255,255,0.6)" />
            </Pressable>
          </View>

          {/* Linha 2: Toggle Déb/Créd + saldo */}
          <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingBottom: 10, gap: 10 }}>
            <View style={{ flex: 1, flexDirection: 'row', backgroundColor: 'rgba(255,255,255,0.12)', borderRadius: 12, padding: 3 }}>
              {(['debit', 'credit'] as const).map(type => (
                <Pressable key={type} onPress={() => { setPaymentTypeFilter(type); if (type === 'debit') setShowOnlyUnpaid(false); }} style={{ flex: 1 }}>
                  <View style={{ paddingVertical: 6, borderRadius: 10, alignItems: 'center', backgroundColor: paymentTypeFilter === type ? 'rgba(255,255,255,0.22)' : 'transparent' }}>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: paymentTypeFilter === type ? '#fff' : 'rgba(255,255,255,0.5)' }}>
                      {type === 'debit' ? 'Débito' : 'Crédito'}
                    </Text>
                  </View>
                </Pressable>
              ))}
            </View>
            {/* Saldo/limite chip */}
            <Pressable onPress={openBalanceEdit} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1.5, borderColor: 'rgba(255,255,255,0.3)', backgroundColor: 'rgba(255,255,255,0.1)' }}>
                <MaterialIcons name="edit" size={11} color="rgba(255,255,255,0.6)" />
                <Text style={{ fontSize: 11, fontWeight: '600', color: 'rgba(255,255,255,0.7)' }}>
                  {paymentTypeFilter === 'debit'
                    ? (debitBalance != null ? `R$ ${fmt(debitBalance)}` : 'Saldo')
                    : (creditLimit != null ? `R$ ${fmt(creditLimit)} limite` : 'Limite')}
                </Text>
              </View>
            </Pressable>
          </View>

          {/* Linha 3: métricas Renda/Despesas */}
          <View style={{ flexDirection: 'row', paddingHorizontal: 16, paddingBottom: 24, paddingTop: 4 }}>
            <View style={{ flex: 1, alignItems: 'center' }}>
              <Text style={{ color: 'rgba(255,255,255,0.45)', fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>
                {paymentTypeFilter === 'debit' ? 'Saldo' : 'Limite disponível'}
              </Text>
              <Text style={{ color: '#93C5FD', fontSize: 18, fontWeight: '800', letterSpacing: -0.5 }}>
                {paymentTypeFilter === 'debit'
                  ? (debitBalance != null ? `R$ ${fmt(debitBalance)}` : '—')
                  : (availableLimitCents != null ? formatBRL(fromCents(availableLimitCents)) : '—')}
              </Text>
            </View>
            <View style={{ width: 1, backgroundColor: 'rgba(255,255,255,0.12)', marginVertical: 4 }} />
            <View style={{ flex: 1, alignItems: 'center' }}>
              <Text style={{ color: 'rgba(255,255,255,0.45)', fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 2 }}>
                {isCreditView ? 'Fatura' : 'Despesas'}
              </Text>
              <Text style={{ color: '#FCA5A5', fontSize: 18, fontWeight: '800', letterSpacing: -0.5 }}>
                {isCreditView ? formatBRL(fromCents(card.invoice?.totalCents ?? 0)) : `R$ ${fmt(filteredTotal)}`}
              </Text>
            </View>
          </View>
        </View>

        {/* ─── CONTENT ──────────────────────────────────── */}
        <View className="bg-background" style={{ borderTopLeftRadius: 24, borderTopRightRadius: 24, marginTop: -20 }}>

          {isCreditView && (
            <CardInvoicePanel
              bankId={bankId}
              competence={currentMonth}
              card={card}
              accounts={allBanks ?? []}
              showToast={showToast}
              onConfigureCycle={openBalanceEdit}
            />
          )}

          {/* Chips: filtros + categorias */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingTop: 14, paddingBottom: 4 }}
          >
            {paymentTypeFilter === 'credit' && (
              <Pressable onPress={() => setShowOnlyUnpaid(v => !v)} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1.5, backgroundColor: showOnlyUnpaid ? colors.success + '20' : 'transparent', borderColor: showOnlyUnpaid ? colors.success : colors.border }}>
                  {showOnlyUnpaid && <MaterialIcons name="check" size={11} color={colors.success} />}
                  <Text style={{ fontSize: 11, fontWeight: '600', color: showOnlyUnpaid ? colors.success : colors.foreground }}>Não pagas</Text>
                </View>
              </Pressable>
            )}
            <Pressable onPress={() => setShowOnlyInstallments(v => !v)} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1.5, backgroundColor: showOnlyInstallments ? colors.primary + '20' : 'transparent', borderColor: showOnlyInstallments ? colors.primary : colors.border }}>
                {showOnlyInstallments && <MaterialIcons name="check" size={11} color={colors.primary} />}
                <Text style={{ fontSize: 11, fontWeight: '600', color: showOnlyInstallments ? colors.primary : colors.foreground }}>Parcelas</Text>
              </View>
            </Pressable>
            {activeCategories.length > 0 && (
              <View style={{ width: 1, backgroundColor: colors.border, marginVertical: 6 }} />
            )}
            <Pressable onPress={() => setSelectedCategory('all')} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, backgroundColor: selectedCategory === 'all' ? colors.primary : 'transparent', borderWidth: 1.5, borderColor: selectedCategory === 'all' ? colors.primary : colors.border }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: selectedCategory === 'all' ? '#fff' : '#888' }} />
                <Text style={{ fontSize: 11, fontWeight: '600', color: selectedCategory === 'all' ? '#fff' : colors.foreground }}>Todas</Text>
              </View>
            </Pressable>
            {activeCategories.map(cat => {
              const isSelected = selectedCategory === cat;
              const color = colorMap[cat] ?? CATEGORY_COLORS[cat] ?? '#6B7280';
              return (
                <Pressable key={cat} onPress={() => setSelectedCategory(prev => prev === cat ? 'all' : cat)} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: isSelected ? 2 : 1.5, borderColor: isSelected ? color : colors.border, backgroundColor: isSelected ? color + '15' : 'transparent' }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
                    <Text style={{ fontSize: 11, fontWeight: '600', color: isSelected ? color : colors.foreground }}>{labelMap[cat] ?? CATEGORY_LABELS[cat] ?? cat}</Text>
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* Banner: despesas sem débito/crédito */}
          {uncategorizedPayment.length > 0 && (
            <Pressable onPress={() => setUncategorizedModalVisible(true)} style={({ pressed }) => [{ opacity: pressed ? 0.85 : 1, marginHorizontal: 16, marginTop: 8, marginBottom: 4 }]}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: '#F59E0B', borderRadius: 14, paddingHorizontal: 14, paddingVertical: 10 }}>
                <MaterialIcons name="warning" size={18} color="#fff" />
                <Text style={{ flex: 1, fontSize: 13, fontWeight: '600', color: '#fff' }}>
                  {uncategorizedPayment.length} {uncategorizedPayment.length === 1 ? 'despesa sem débito/crédito' : 'despesas sem débito/crédito'}
                </Text>
                <MaterialIcons name="chevron-right" size={18} color="#fff" />
              </View>
            </Pressable>
          )}

          {/* Cabeçalho da lista */}
          <View style={{ paddingHorizontal: 16, paddingTop: 10, paddingBottom: 4 }}>
            <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>{isCreditView ? 'Compras da fatura' : 'Despesas'}</Text>
          </View>

          {/* Lista */}
          <View style={{ paddingHorizontal: 16, paddingBottom: 100 }}>
            {(isCreditView ? card.loading : loading) ? (
              <View style={{ alignItems: 'center', paddingVertical: 40 }}>
                <ActivityIndicator size="large" color="#0a7ea4" />
              </View>
            ) : filteredExpenses.length === 0 ? (
              <View style={{ borderRadius: 20, padding: 32, alignItems: 'center', backgroundColor: colors.surface }}>
                <View style={{ width: 56, height: 56, borderRadius: 28, backgroundColor: '#0a7ea415', alignItems: 'center', justifyContent: 'center', marginBottom: 12 }}>
                  <MaterialIcons name={paymentTypeFilter === 'debit' ? 'account-balance-wallet' : 'credit-card'} size={28} color="#0a7ea4" />
                </View>
                <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }}>Nenhuma despesa</Text>
                <Text style={{ fontSize: 12, color: colors.muted, marginTop: 4, textAlign: 'center' }}>
                  {isCreditView ? 'Sem compras nesta fatura' : 'Sem despesas de débito neste mês'}
                </Text>
              </View>
            ) : (
              <FlatList
                data={filteredExpenses}
                keyExtractor={item => item.id}
                renderItem={({ item }) => (
                  <ExpenseItem
                    expense={item}
                    onPress={(exp) => { setSelectedExpense(exp); setModalVisible(true); }}
                    onTogglePaid={async (exp) => { await updateExpense(exp.id, { paid: !exp.paid }); }}
                    colorMap={colorMap}
                    labelMap={labelMap}
                    iconMap={iconMap}
                    hideBankLabel
                  />
                )}
                scrollEnabled={false}
              />
            )}
          </View>
        </View>
      </ScrollView>

      {/* FAB menu overlay */}
      {fabMenuVisible && (
        <Pressable style={{ position: 'absolute', top: -200, left: 0, right: 0, bottom: -100, backgroundColor: 'rgba(0,0,0,0.45)' }} onPress={() => setFabMenuVisible(false)} />
      )}
      {fabMenuVisible && (
        <View style={{ position: 'absolute', bottom: insets.bottom + 68, right: 20, gap: 10, alignItems: 'flex-end' }}>
          {/* Opção: Atualizar saldo/limite */}
          <Pressable
            onPress={() => {
              setFabMenuVisible(false);
              openBalanceEdit();
            }}
            style={({ pressed }) => [{ opacity: pressed ? 0.8 : 1, flexDirection: 'row', alignItems: 'center', gap: 10 }]}
          >
            <Text style={{ fontSize: 14, fontWeight: '700', color: '#fff', textShadowColor: 'rgba(0,0,0,0.4)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 }}>
              {paymentTypeFilter === 'debit' ? 'Atualizar saldo' : 'Limite e datas'}
            </Text>
            <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#10B981', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 4, elevation: 4 }}>
              <MaterialIcons name="account-balance-wallet" size={20} color="#fff" />
            </View>
          </Pressable>

          {/* Opção: Transferência */}
          {paymentTypeFilter === 'debit' && (
            <Pressable
              onPress={() => { setFabMenuVisible(false); setTransferVisible(true); }}
              style={({ pressed }) => [{ opacity: pressed ? 0.8 : 1, flexDirection: 'row', alignItems: 'center', gap: 10 }]}
            >
              <Text style={{ fontSize: 14, fontWeight: '700', color: '#fff', textShadowColor: 'rgba(0,0,0,0.4)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 }}>Transferir</Text>
              <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#8B5CF6', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 4, elevation: 4 }}>
                <MaterialIcons name="swap-horiz" size={22} color="#fff" />
              </View>
            </Pressable>
          )}

          {/* Opção: Nova despesa */}
          <Pressable
            onPress={() => { setFabMenuVisible(false); handleAddExpense(); }}
            style={({ pressed }) => [{ opacity: pressed ? 0.8 : 1, flexDirection: 'row', alignItems: 'center', gap: 10 }]}
          >
            <Text style={{ fontSize: 14, fontWeight: '700', color: '#fff', textShadowColor: 'rgba(0,0,0,0.4)', textShadowOffset: { width: 0, height: 1 }, textShadowRadius: 3 }}>Nova despesa</Text>
            <View style={{ width: 44, height: 44, borderRadius: 22, backgroundColor: '#EF4444', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.2, shadowRadius: 4, elevation: 4 }}>
              <MaterialIcons name="add" size={22} color="#fff" />
            </View>
          </Pressable>
        </View>
      )}

      {/* FAB */}
      <TouchableOpacity
        onPress={() => setFabMenuVisible(v => !v)}
        activeOpacity={0.8}
        style={{ position: 'absolute', bottom: insets.bottom + 16, right: 20, width: 56, height: 56, borderRadius: 28, backgroundColor: '#0a7ea4', alignItems: 'center', justifyContent: 'center', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.3, shadowRadius: 8, elevation: 8 }}
      >
        <MaterialIcons name={fabMenuVisible ? 'close' : 'add'} size={26} color="#fff" />
      </TouchableOpacity>

      {/* Modal editar saldo/limite */}
      <Modal visible={bankBalanceEditVisible} transparent animationType="fade" onRequestClose={() => { setBankBalanceEditVisible(false); setBankReceivedInput(''); }}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 24 }} onPress={() => { setBankBalanceEditVisible(false); setBankReceivedInput(''); }}>
          <Pressable onPress={() => {}} style={{ backgroundColor: colors.background, borderRadius: 20, padding: 24, gap: 14 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              {bank && <BankLogo name={bank.name} size={28} />}
              <Text style={{ fontSize: 17, fontWeight: '700', color: colors.text, flexShrink: 1 }} numberOfLines={2}>
                {paymentTypeFilter === 'debit' ? 'Saldo da conta' : 'Cartão'} — {bank?.name}
              </Text>
            </View>
            <View>
              <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>
                {paymentTypeFilter === 'debit' ? 'Saldo base (R$)' : 'Limite total (R$)'}
              </Text>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, backgroundColor: colors.surface }}>
                <Text style={{ fontSize: 15, fontWeight: '700', color: colors.success }}>R$</Text>
                <TextInput
                  value={bankBalanceInput}
                  onChangeText={setBankBalanceInput}
                  keyboardType="decimal-pad"
                  style={{ flex: 1, fontSize: 17, fontWeight: '700', color: colors.success, paddingVertical: 11 }}
                  placeholder="0,00"
                  placeholderTextColor={colors.muted}
                  autoFocus
                />
              </View>
            </View>
            {paymentTypeFilter === 'credit' && (
              <View style={{ flexDirection: 'row', gap: 10 }}>
                {([
                  ['Dia do fechamento', closingDayInput, setClosingDayInput],
                  ['Dia do vencimento', dueDayInput, setDueDayInput],
                ] as const).map(([label, value, setValue]) => (
                  <View key={label} style={{ flex: 1 }}>
                    <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>{label}</Text>
                    <TextInput
                      value={value}
                      onChangeText={(t) => setValue(t.replace(/\D/g, '').slice(0, 2))}
                      keyboardType="number-pad"
                      placeholder="1 a 31"
                      placeholderTextColor={colors.muted}
                      style={{ borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, fontSize: 16, fontWeight: '700', color: colors.foreground, backgroundColor: colors.surface }}
                    />
                  </View>
                ))}
              </View>
            )}
            {paymentTypeFilter === 'credit' && (
              <Text style={{ fontSize: 11, color: colors.muted, marginTop: -6 }}>
                Compras feitas a partir do dia do fechamento entram na fatura seguinte.
              </Text>
            )}
            {paymentTypeFilter === 'debit' && (
              <View>
                <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>Adicionar valor recebido (opcional)</Text>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, backgroundColor: colors.surface }}>
                  <MaterialIcons name="add-circle-outline" size={18} color={colors.tint} />
                  <TextInput
                    value={bankReceivedInput}
                    onChangeText={setBankReceivedInput}
                    keyboardType="decimal-pad"
                    style={{ flex: 1, fontSize: 17, fontWeight: '700', color: colors.tint, paddingVertical: 11 }}
                    placeholder="0,00"
                    placeholderTextColor={colors.muted}
                  />
                </View>
              </View>
            )}
            {(bankBalanceInput || bankReceivedInput) && (() => {
              const base = parseBRL(bankBalanceInput) ?? 0;
              const received = parseBRL(bankReceivedInput) ?? 0;
              const total = fromCents(toCents(base) + toCents(received));
              return received > 0 ? (
                <View style={{ backgroundColor: colors.tint + '15', borderRadius: 12, padding: 12, flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 13, color: colors.muted, flexShrink: 1, marginRight: 8 }}>R$ {fmt(base)} + R$ {fmt(received)}</Text>
                  <Text style={{ fontSize: 15, fontWeight: '700', color: colors.tint }}>= R$ {fmt(total)}</Text>
                </View>
              ) : null;
            })()}
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Pressable onPress={() => { setBankBalanceEditVisible(false); setBankReceivedInput(''); }} style={({ pressed }) => [{ flex: 1, opacity: pressed ? 0.7 : 1, backgroundColor: colors.surface, borderRadius: 12, padding: 14, alignItems: 'center', borderWidth: 1, borderColor: colors.border }]}>
                <Text style={{ fontSize: 15, fontWeight: '600', color: colors.muted }}>Cancelar</Text>
              </Pressable>
              <Pressable
                onPress={async () => {
                  if (!bank) return;
                  const base = parseBRL(bankBalanceInput);
                  const received = bankReceivedInput.trim() ? parseBRL(bankReceivedInput) : 0;
                  // Saldo de conta pode ser negativo (cheque especial); limite de cartão não
                  if (base == null || received == null || (paymentTypeFilter === 'credit' && base < 0)) {
                    showAlert('Valor inválido', 'Digite um valor válido, como 1.500,00.');
                    return;
                  }
                  // Fechamento e vencimento: os dois (1 a 31, dias diferentes) ou nenhum
                  const closingDay = closingDayInput ? parseInt(closingDayInput, 10) : null;
                  const dueDay = dueDayInput ? parseInt(dueDayInput, 10) : null;
                  const validDay = (d: number | null) => d == null || (d >= 1 && d <= 31);
                  if (paymentTypeFilter === 'credit' && (
                    (closingDay == null) !== (dueDay == null) || !validDay(closingDay) || !validDay(dueDay) || (closingDay != null && closingDay === dueDay)
                  )) {
                    showAlert('Datas inválidas', 'Informe o dia do fechamento e o do vencimento (de 1 a 31, em dias diferentes), ou deixe os dois em branco.');
                    return;
                  }
                  const cycleChanged = closingDay !== (bank.closingDay ?? null) || dueDay !== (bank.dueDay ?? null);
                  const total = fromCents(toCents(base) + toCents(received));
                  try {
                    await updateBankLimits.mutateAsync({
                      id: bank.id!,
                      debitBalance: paymentTypeFilter === 'debit' ? total : undefined,
                      creditLimit: paymentTypeFilter === 'credit' ? total : undefined,
                      ...(paymentTypeFilter === 'credit' && cycleChanged && { closingDay, dueDay }),
                    });
                  } catch {
                    showAlert('Erro', 'Não foi possível salvar. Tente novamente.');
                    return;
                  }
                  await Promise.all([
                    bankUtils.bank.getAll.invalidate(),
                    bankUtils.bank.getById.invalidate({ id: bank.id! }),
                    bankUtils.card.invalidate(),
                    bankUtils.budget.getStatus.invalidate(),
                    bankUtils.planning.invalidate(),
                    ...(cycleChanged ? [bankUtils.expense.getByMonth.invalidate()] : []),
                  ]);
                  setBankReceivedInput('');
                  setBankBalanceEditVisible(false);
                  showToast(paymentTypeFilter === 'debit' ? 'Saldo atualizado!' : 'Cartão atualizado!');
                }}
                style={({ pressed }) => [{ flex: 1, opacity: pressed ? 0.6 : 1, backgroundColor: colors.tint, borderRadius: 12, padding: 14, alignItems: 'center' }]}
              >
                <Text style={{ fontSize: 15, fontWeight: '700', color: '#fff' }}>Salvar</Text>
              </Pressable>
            </View>
          </Pressable>
        </Pressable>
        </KeyboardAvoidingView>
      </Modal>

      {/* Modal: despesas sem débito/crédito */}
      <Modal visible={uncategorizedModalVisible} transparent animationType="slide" onRequestClose={() => setUncategorizedModalVisible(false)}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }} onPress={() => setUncategorizedModalVisible(false)}>
          <Pressable onPress={() => {}} style={{ backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 32, maxHeight: '75%' }}>
            <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: 'center', marginTop: 12, marginBottom: 16 }} />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 20, marginBottom: 4 }}>
              <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: '#F59E0B20', alignItems: 'center', justifyContent: 'center' }}>
                <MaterialIcons name="warning" size={18} color="#F59E0B" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 16, fontWeight: '700', color: colors.foreground }}>Sem débito/crédito</Text>
                <Text style={{ fontSize: 12, color: colors.muted }}>{uncategorizedPayment.length} {uncategorizedPayment.length === 1 ? 'despesa' : 'despesas'} sem tipo definido</Text>
              </View>
            </View>
            <ScrollView style={{ paddingHorizontal: 16, marginTop: 8 }} showsVerticalScrollIndicator={false}>
              {uncategorizedPayment.map(exp => (
                <Pressable key={exp.id} onPress={() => { setUncategorizedModalVisible(false); setSelectedExpense(exp); setModalVisible(true); }} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 12 }}>
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }} numberOfLines={1}>{exp.name}</Text>
                      <Text style={{ fontSize: 11, color: colors.muted, marginTop: 2 }}>{exp.category} · {exp.date ? new Date(exp.date).toLocaleDateString('pt-BR') : '—'}</Text>
                    </View>
                    <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>R$ {fmt(exp.value)}</Text>
                    <MaterialIcons name="edit" size={16} color={colors.muted} />
                  </View>
                </Pressable>
              ))}
            </ScrollView>
          </Pressable>
        </Pressable>
      </Modal>

      {/* ExpenseModal */}
      <ExpenseModal
        visible={modalVisible}
        expense={selectedExpense}
        month={currentMonth}
        defaultBank={bank?.name}
        defaultPaymentType={paymentTypeFilter}
        hideBankField={!selectedExpense}
        hidePaymentTypeField={!selectedExpense}
        onClose={() => setModalVisible(false)}
        onSave={handleSaveExpense}
        onDelete={async (id, scope) => {
          await deleteExpense(id, scope);
          showToast('Despesa removida', 'info');
        }}
        onMoveToNextMonth={async (id) => showMoveResult(showToast, await moveExpenseToNextMonth(id))}
        onGenerateRemainingInstallments={async (id) => showInstallmentsResult(showToast, await generateRemainingInstallments(id))}
      />
      {bank && (
        <TransferModal
          visible={transferVisible}
          fromBank={{ id: bank.id!, name: bank.name, debitBalance: bank.debitBalance ?? null }}
          onClose={() => setTransferVisible(false)}
          onSuccess={() => {
            bankUtils.bank.getAll.invalidate();
            bankUtils.bank.getById.invalidate({ id: bank.id! });
            showToast('Transferência realizada!');
          }}
        />
      )}
      <Toast {...toast} />
    </ScreenContainer>
  );
}
