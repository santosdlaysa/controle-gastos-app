import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, Pressable, RefreshControl, ScrollView, Text, TextInput, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { TRPCClientError } from '@trpc/client';
import { ScreenContainer } from '@/components/screen-container';
import { errorMessage, localToday } from '@/components/ui/sheet-form';
import { useAssistant, type SuggestedAction } from '@/hooks/use-assistant';
import { useColors } from '@/hooks/use-colors';
import { useExpenses } from '@/hooks/use-expenses';
import { addMonths, competenceLabel } from '@/shared/competence';
import { formatBRL, fromCents } from '@/shared/money';

/**
 * Assistente financeiro: conversa com a IA do servidor (assistant.chat), que
 * consulta os dados do usuário por ferramentas e nunca grava nada. Quando o
 * usuário pede para lançar uma despesa, a resposta traz um rascunho e só o
 * botão de confirmar grava, pela mesma procedure do formulário (expense.create).
 * O histórico vive só nesta tela.
 */

type ActionState = 'idle' | 'saving' | 'done' | 'dismissed';

type ChatItem = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  /** Falha ao responder: aparece na conversa, mas não volta para o servidor. */
  error?: boolean;
  action?: SuggestedAction | null;
  actionState?: ActionState;
  actionError?: string | null;
};

/** Mesmos limites do servidor (assistant-router). */
const MAX_HISTORY = 20;
const MAX_CHARS = 8000;
const ACCENT = '#A78BFA';

const SUGGESTIONS = [
  'Quanto posso gastar hoje?',
  'Como está meu mês?',
  'Quais faturas vêm aí?',
  'Posso comprar algo de R$ 2.000 em 10x?',
  'Quais parcelas terminam logo?',
  'Onde estou gastando mais este mês?',
];

const brl = (cents: number) => formatBRL(fromCents(cents));
let seq = 0;
const nextId = () => `${Date.now().toString(36)}-${(seq += 1)}`;
/** O prompt pede texto simples; remove negrito em Markdown se o modelo usar mesmo assim. */
const plain = (text: string) => text.replace(/\*\*(.+?)\*\*/g, '$1');

function dateBR(iso: string) {
  const [y, m, d] = iso.slice(0, 10).split('-');
  return `${d}/${m}/${y}`;
}

type DraftActions = { onConfirm: (month: string) => void; onDismiss: () => void };

function DraftCard({ item, onConfirm, onDismiss }: { item: ChatItem } & DraftActions) {
  const colors = useColors();
  const d = item.action!.draft;
  const [targetMonth, setTargetMonth] = useState(d.month);
  const state = item.actionState ?? 'idle';
  const n = d.installments?.total ?? 1;
  const value = n > 1
    ? d.installments!.amountMode === 'total' ? `${brl(d.valueCents)} em ${n}x` : `${n}x de ${brl(d.valueCents)}`
    : brl(d.valueCents);
  const payment = d.bank == null ? 'Sem conta (dinheiro, empréstimo...)' : `${d.bank} · ${d.paymentType === 'credit' ? 'crédito' : 'débito'}`;
  const rows: [string, string][] = [
    ['Valor', value],
    ['Categoria', d.categoryLabel],
    ['Data da compra', dateBR(d.date)],
    ['Pagamento', payment],
  ];
  const showMonthOptions = d.monthSelectable && state === 'idle';
  if (!showMonthOptions) rows.push(['Mês do lançamento', competenceLabel(targetMonth)]);
  if (d.invoice) {
    rows.push([n > 1 ? 'Primeira fatura' : 'Fatura', competenceLabel(d.invoice.month)]);
  }

  return (
    <View style={{ marginTop: 8, borderRadius: 14, borderWidth: 1, borderColor: ACCENT + '55', backgroundColor: ACCENT + '12', padding: 14, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <MaterialIcons name="receipt-long" size={18} color={ACCENT} />
        <Text style={{ flex: 1, fontSize: 14, fontWeight: '700', color: colors.foreground }} numberOfLines={2}>{d.name}</Text>
      </View>
      {rows.map(([label, text]) => (
        <View key={label} style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}>
          <Text style={{ fontSize: 13, color: colors.muted }}>{label}</Text>
          <Text style={{ flexShrink: 1, textAlign: 'right', fontSize: 13, fontWeight: '600', color: colors.foreground }}>{text}</Text>
        </View>
      ))}
      {showMonthOptions && (
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 13, color: colors.muted }}>Mês do lançamento</Text>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            {[d.month, addMonths(d.month, 1)].map((month, index) => (
              <Pressable
                key={month}
                onPress={() => setTargetMonth(month)}
                accessibilityRole="radio"
                accessibilityState={{ checked: month === targetMonth }}
                style={{ flex: 1, alignItems: 'center', padding: 8, borderRadius: 10, borderWidth: 1, borderColor: month === targetMonth ? colors.tint : colors.border }}
              >
                <Text style={{ textAlign: 'center', fontSize: 13, fontWeight: '600', color: colors.foreground }}>{index === 0 ? 'Este mês' : 'Próximo mês'}</Text>
                <Text style={{ fontSize: 12, color: colors.muted }}>{competenceLabel(month)}</Text>
              </Pressable>
            ))}
          </View>
        </View>
      )}

      {state === 'done' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 }}>
          <MaterialIcons name="check-circle" size={18} color={colors.success} />
          <Text style={{ fontSize: 13, fontWeight: '700', color: colors.success }}>Despesa lançada</Text>
        </View>
      ) : state === 'dismissed' ? (
        <Text style={{ fontSize: 13, color: colors.muted, marginTop: 4 }}>Sugestão descartada. Nada foi lançado.</Text>
      ) : (
        <>
          {!!item.actionError && <Text style={{ fontSize: 13, fontWeight: '600', color: colors.error }}>{item.actionError}</Text>}
          <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
            <Pressable
              onPress={() => onConfirm(targetMonth)}
              disabled={state === 'saving'}
              accessibilityRole="button"
              style={({ pressed }) => ({ flex: 1, alignItems: 'center', justifyContent: 'center', borderRadius: 10, paddingVertical: 11, backgroundColor: colors.tint, opacity: pressed ? 0.7 : 1 })}
            >
              {state === 'saving' ? <ActivityIndicator color="#fff" /> : <Text style={{ fontSize: 14, fontWeight: '700', color: '#fff' }}>Lançar despesa</Text>}
            </Pressable>
            <Pressable
              onPress={onDismiss}
              disabled={state === 'saving'}
              accessibilityRole="button"
              style={({ pressed }) => ({ alignItems: 'center', justifyContent: 'center', borderRadius: 10, paddingVertical: 11, paddingHorizontal: 16, borderWidth: 1, borderColor: colors.border, opacity: pressed ? 0.6 : 1 })}
            >
              <Text style={{ fontSize: 14, fontWeight: '600', color: colors.muted }}>Descartar</Text>
            </Pressable>
          </View>
        </>
      )}
    </View>
  );
}

function Bubble({ item, onConfirm, onDismiss }: { item: ChatItem } & DraftActions) {
  const colors = useColors();
  const mine = item.role === 'user';
  return (
    <View style={{ alignItems: mine ? 'flex-end' : 'flex-start' }}>
      <View
        style={{
          maxWidth: '88%',
          borderRadius: 16,
          borderBottomRightRadius: mine ? 4 : 16,
          borderBottomLeftRadius: mine ? 16 : 4,
          paddingHorizontal: 14,
          paddingVertical: 10,
          backgroundColor: mine ? colors.tint : item.error ? colors.error + '14' : colors.surface,
          borderWidth: mine ? 0 : 1,
          borderColor: item.error ? colors.error + '55' : colors.border,
        }}
      >
        <Text selectable style={{ fontSize: 14, lineHeight: 20, color: mine ? '#fff' : item.error ? colors.error : colors.foreground }}>
          {mine ? item.content : plain(item.content)}
        </Text>
        {item.action && <DraftCard item={item} onConfirm={onConfirm} onDismiss={onDismiss} />}
      </View>
    </View>
  );
}

export default function AssistantScreen() {
  const insets = useSafeAreaInsets();
  const colors = useColors();
  const { status, chat } = useAssistant();
  // Indisponível: confere de novo ao voltar para a aba (a chave pode ter sido configurada no servidor)
  const statusAvailable = status.data?.available;
  const refetchStatus = status.refetch;
  useFocusEffect(
    useCallback(() => {
      if (statusAvailable !== true) void refetchStatus();
    }, [statusAvailable, refetchStatus]),
  );
  // Despesa sugerida: mesmo caminho do formulário (expense.create), que recarrega o que ela muda
  const { addExpense } = useExpenses(localToday().slice(0, 7));
  const [items, setItems] = useState<ChatItem[]>([]);
  const [text, setText] = useState('');
  const scrollRef = useRef<ScrollView>(null);

  const patch = (id: string, changes: Partial<ChatItem>) =>
    setItems((list) => list.map((it) => (it.id === id ? { ...it, ...changes } : it)));

  const send = async (raw: string) => {
    const content = raw.trim();
    if (!content || chat.isPending) return;
    const userItem: ChatItem = { id: nextId(), role: 'user', content };
    const history = [...items.filter((it) => !it.error), userItem]
      .slice(-MAX_HISTORY)
      .map(({ role, content: c }) => ({ role, content: c }));
    setItems((list) => [...list, userItem]);
    setText('');
    try {
      const reply = await chat.mutateAsync({ messages: history, month: localToday().slice(0, 7), supportsInvoiceDraft: true });
      setItems((list) => [...list, { id: nextId(), role: 'assistant', content: reply.message, action: reply.suggestedAction, actionState: 'idle' }]);
    } catch (e) {
      if (e instanceof TRPCClientError && e.data?.code === 'PRECONDITION_FAILED') void status.refetch();
      setItems((list) => [...list, { id: nextId(), role: 'assistant', content: errorMessage(e, 'Não foi possível falar com o assistente agora.'), error: true }]);
    }
  };

  const confirm = async (item: ChatItem, targetMonth: string) => {
    const d = item.action?.draft;
    if (!d || item.actionState === 'saving' || item.actionState === 'done') return;
    patch(item.id, { actionState: 'saving', actionError: null });
    try {
      await addExpense({
        name: d.name,
        category: d.category,
        value: fromCents(d.valueCents),
        date: d.date,
        targetMonth,
        paid: false,
        bank: d.bank,
        paymentType: d.paymentType,
        invoice: d.invoice && { cardId: d.invoice.cardId, month: d.invoice.month },
        clientId: d.invoice ? `assistant:${d.invoice.requestId}` : undefined,
        installments: d.installments ? { total: d.installments.total, current: 1, amountMode: d.installments.amountMode } : undefined,
      });
      patch(item.id, { actionState: 'done' });
    } catch (e) {
      patch(item.id, { actionState: 'idle', actionError: errorMessage(e, 'Não foi possível lançar a despesa.') });
    }
  };

  const available = status.data?.available;
  const empty = items.length === 0;

  return (
    <ScreenContainer className="p-0">
      {/* Cabeçalho */}
      <View style={{ backgroundColor: '#1e1b4b', paddingTop: 16, paddingBottom: 16, paddingHorizontal: 20, flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: 'rgba(167,139,250,0.15)', alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: 'rgba(167,139,250,0.25)' }}>
          <MaterialIcons name="auto-awesome" size={22} color={ACCENT} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ color: '#fff', fontSize: 18, fontWeight: '800', letterSpacing: -0.3 }}>Assistente Financeiro</Text>
          <Text style={{ color: 'rgba(255,255,255,0.55)', fontSize: 12, marginTop: 2 }}>Pergunte sobre saldo, gastos, faturas, metas e compras</Text>
        </View>
        {!empty && (
          <Pressable
            onPress={() => setItems([])}
            disabled={chat.isPending}
            accessibilityRole="button"
            accessibilityLabel="Nova conversa"
            style={({ pressed }) => ({ padding: 8, opacity: pressed ? 0.6 : 1 })}
          >
            <MaterialIcons name="refresh" size={22} color="rgba(255,255,255,0.8)" />
          </Pressable>
        )}
      </View>

      {status.isLoading ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
          <ActivityIndicator color={ACCENT} />
        </View>
      ) : !available ? (
        <ScrollView
          contentContainerStyle={{ padding: 24, flexGrow: 1 }}
          refreshControl={<RefreshControl refreshing={status.isRefetching} onRefresh={() => void status.refetch()} tintColor={ACCENT} />}
        >
          <View style={{ borderRadius: 14, padding: 16, backgroundColor: ACCENT + '10', borderWidth: 1, borderColor: ACCENT + '30', flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
            <MaterialIcons name="info-outline" size={20} color={ACCENT} style={{ marginTop: 1 }} />
            <View style={{ flex: 1, gap: 6 }}>
              <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>
                {status.isError ? 'Não foi possível verificar o assistente' : 'Assistente indisponível no momento'}
              </Text>
              <Text style={{ fontSize: 13, color: colors.muted, lineHeight: 19 }}>
                {status.isError
                  ? 'Verifique sua conexão e tente de novo.'
                  : 'A inteligência artificial ainda não foi configurada no servidor. Seus dados continuam disponíveis nas outras telas do app.'}
              </Text>
              <Pressable onPress={() => void status.refetch()} accessibilityRole="button" style={({ pressed }) => ({ alignSelf: 'flex-start', marginTop: 4, opacity: pressed ? 0.6 : 1 })}>
                <Text style={{ fontSize: 13, fontWeight: '700', color: colors.tint }}>Tentar de novo</Text>
              </Pressable>
            </View>
          </View>
        </ScrollView>
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined} keyboardVerticalOffset={insets.top}>
          <ScrollView
            ref={scrollRef}
            style={{ flex: 1 }}
            contentContainerStyle={{ padding: 16, gap: 12, flexGrow: 1 }}
            keyboardShouldPersistTaps="handled"
            onContentSizeChange={() => scrollRef.current?.scrollToEnd({ animated: true })}
          >
            {empty && (
              <View style={{ gap: 10 }}>
                <Text style={{ fontSize: 14, color: colors.muted, lineHeight: 20 }}>
                  Eu consulto os seus dados no app para responder. Não altero nada sozinho: se você pedir para lançar uma despesa, mostro um rascunho para você confirmar.
                </Text>
                <Text style={{ color: colors.muted, fontSize: 12, fontWeight: '600', letterSpacing: 1, textTransform: 'uppercase', marginTop: 8 }}>
                  Experimente perguntar
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                  {SUGGESTIONS.map((s) => (
                    <Pressable
                      key={s}
                      onPress={() => void send(s)}
                      accessibilityRole="button"
                      style={({ pressed }) => ({ borderRadius: 18, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, opacity: pressed ? 0.6 : 1 })}
                    >
                      <Text style={{ fontSize: 13, color: colors.foreground }}>{s}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            )}
            {items.map((item) => (
              <Bubble
                key={item.id}
                item={item}
                onConfirm={(targetMonth) => void confirm(item, targetMonth)}
                onDismiss={() => patch(item.id, { actionState: 'dismissed' })}
              />
            ))}
            {chat.isPending && (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <ActivityIndicator size="small" color={ACCENT} />
                <Text style={{ fontSize: 13, color: colors.muted }}>Consultando seus dados...</Text>
              </View>
            )}
          </ScrollView>

          {/* Campo de mensagem */}
          <View style={{ borderTopWidth: 1, borderTopColor: colors.border, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 8, backgroundColor: colors.background }}>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
              <TextInput
                value={text}
                onChangeText={setText}
                placeholder="Pergunte algo sobre suas finanças"
                placeholderTextColor={colors.muted}
                multiline
                maxLength={MAX_CHARS}
                accessibilityLabel="Mensagem para o assistente"
                onKeyPress={(e) => {
                  // Na web, Enter envia e Shift+Enter quebra a linha
                  const ev = e.nativeEvent as { key: string; shiftKey?: boolean };
                  if (Platform.OS === 'web' && ev.key === 'Enter' && !ev.shiftKey) {
                    e.preventDefault();
                    void send(text);
                  }
                }}
                style={{ flex: 1, maxHeight: 120, minHeight: 44, borderRadius: 22, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 12, fontSize: 14, color: colors.foreground }}
              />
              <Pressable
                onPress={() => void send(text)}
                disabled={!text.trim() || chat.isPending}
                accessibilityRole="button"
                accessibilityLabel="Enviar"
                style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: ACCENT, opacity: !text.trim() || chat.isPending ? 0.4 : pressed ? 0.7 : 1 })}
              >
                <MaterialIcons name="send" size={20} color="#fff" />
              </Pressable>
            </View>
            <Text style={{ fontSize: 11, color: colors.muted, textAlign: 'center', marginTop: 6 }}>
              Respostas geradas por IA com os dados do app. Confira antes de decidir.
            </Text>
          </View>
        </KeyboardAvoidingView>
      )}
    </ScreenContainer>
  );
}
