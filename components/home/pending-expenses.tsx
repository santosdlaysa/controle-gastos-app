import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useColors } from '@/hooks/use-colors';
import { formatBRL } from '@/shared/money';
import type { Expense } from '@/types/expense';
import { CardTitle, HomeCard, monthName } from './home-card';

const COLLAPSED = 5;

/**
 * Despesas do mês ainda não pagas, com o círculo para marcar como paga ali
 * mesmo (a lista vem de useExpenses, com atualização otimista). Tocar na
 * despesa abre a edição. Marcar como paga não mexe no saldo da conta.
 * Compras no crédito de um cartão (`cardNames`, do resumo do servidor) ficam
 * de fora: são pagas pela fatura, que aparece em "Próximas faturas".
 */
export function PendingExpensesCard({
  month,
  expenses,
  cardNames,
  labelMap,
  onTogglePaid,
  onPress,
}: {
  month: string;
  expenses: Expense[];
  cardNames: string[];
  labelMap: Record<string, string>;
  onTogglePaid: (e: Expense) => void;
  onPress: (e: Expense) => void;
}) {
  const colors = useColors();
  const [expanded, setExpanded] = useState(false);
  const { pending, onCardCount } = useMemo(() => {
    const cards = new Set(cardNames);
    const unpaid = expenses.filter((e) => !e.paid);
    const onCard = (e: Expense) => e.paymentType === 'credit' && e.bank != null && cards.has(e.bank);
    const list = unpaid
      .filter((e) => !onCard(e))
      .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.name.localeCompare(b.name));
    return { pending: list, onCardCount: unpaid.length - list.length };
  }, [expenses, cardNames]);
  const visible = expanded ? pending : pending.slice(0, COLLAPSED);

  return (
    <HomeCard accent="#EF4444">
      <CardTitle
        icon="event-available"
        color="#EF4444"
        title={`A pagar em ${monthName(month)}`}
        subtitle={
          pending.length === 0
            ? 'Nenhuma despesa pendente'
            : `Toque no círculo para marcar como paga${onCardCount > 0 ? ' · compras no cartão saem pela fatura' : ''}`
        }
      />
      {pending.length === 0 ? (
        <Text style={{ fontSize: 13, color: colors.muted }}>
          {onCardCount > 0 ? 'Fora do cartão, todas as despesas deste mês estão pagas.' : 'Todas as despesas lançadas neste mês estão pagas.'}
        </Text>
      ) : (
        <View>
          {visible.map((e, i) => (
            <View key={e.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.border }}>
              <Pressable
                onPress={() => onTogglePaid(e)}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: false }}
                accessibilityLabel={`Marcar ${e.name} como paga`}
                hitSlop={8}
                style={({ pressed }) => [{ opacity: pressed ? 0.5 : 1 }]}
              >
                <MaterialIcons name="radio-button-unchecked" size={24} color={colors.muted} />
              </Pressable>
              <Pressable onPress={() => onPress(e)} style={({ pressed }) => [{ flex: 1, opacity: pressed ? 0.7 : 1, flexDirection: 'row', alignItems: 'center', gap: 10 }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }} numberOfLines={1}>{e.name}</Text>
                  <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }} numberOfLines={1}>
                    {[
                      e.date ? new Date(e.date).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit' }) : null,
                      labelMap[e.category] ?? e.category,
                      e.bank ?? 'Sem conta',
                      e.paymentType === 'credit' ? 'crédito' : null,
                    ].filter(Boolean).join(' · ')}
                  </Text>
                </View>
                <Text style={{ fontSize: 14, fontWeight: '700', color: colors.foreground }}>{formatBRL(e.value)}</Text>
              </Pressable>
            </View>
          ))}
          {pending.length > COLLAPSED && (
            <Pressable onPress={() => setExpanded((v) => !v)} accessibilityRole="button" style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, paddingTop: 8 }]}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: colors.tint }}>
                {expanded ? 'Mostrar menos' : `Ver todas (${pending.length})`}
              </Text>
            </Pressable>
          )}
        </View>
      )}
    </HomeCard>
  );
}
