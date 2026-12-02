import { Pressable, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useColors } from '@/hooks/use-colors';
import type { MonthSummary } from '@/hooks/use-planning';
import { competenceLabel } from '@/shared/competence';
import { brl, CardTitle, dayMonth, Divider, HomeCard, type IconName, Row } from './home-card';

/** Compromissos à frente na Home: próximas faturas, parcelas terminando, alertas e atalhos de planejamento. */

/** Faturas em aberto nas próximas competências. O limite do cartão aparece à parte e nunca soma com saldo. */
export function InvoicesCard({ summary: s, onPressInvoice }: { summary: MonthSummary; onPressInvoice: (bankId: number) => void }) {
  const colors = useColors();
  if (s.cards.count === 0) return null;
  return (
    <HomeCard accent="#8B5CF6">
      <CardTitle icon="credit-card" color="#8B5CF6" title="Próximas faturas" subtitle="O que ainda falta pagar nos cartões" />
      {s.upcomingInvoices.length === 0 ? (
        <Text style={{ fontSize: 13, color: colors.muted }}>Nenhuma fatura em aberto nos próximos 3 meses.</Text>
      ) : (
        <View>
          {s.upcomingInvoices.map((inv, i) => (
            <Pressable
              key={`${inv.bankId}-${inv.competence}`}
              onPress={() => onPressInvoice(inv.bankId)}
              accessibilityRole="button"
              style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 10, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.border }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }} numberOfLines={1}>{inv.bankName}</Text>
                  <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>
                    Fatura de {competenceLabel(inv.competence)}{inv.dueDate ? ` · vence ${dayMonth(inv.dueDate)}` : ''}
                    {inv.status === 'partial' ? ' · paga em parte' : ''}
                  </Text>
                  {inv.forecastCents > 0 && (
                    <Text style={{ fontSize: 11, color: colors.muted }}>Inclui {brl(inv.forecastCents)} de recorrências a lançar</Text>
                  )}
                </View>
                <Text style={{ fontSize: 15, fontWeight: '700', color: '#EF4444' }}>{brl(inv.amountCents)}</Text>
                <MaterialIcons name="chevron-right" size={16} color={colors.muted} />
              </View>
            </Pressable>
          ))}
        </View>
      )}
      {s.cards.availableLimitCents != null && (
        <>
          <Divider />
          <Row
            label="Limite disponível nos cartões"
            hint={`De ${brl(s.cards.creditLimitCents)} de limite total. Limite não é dinheiro em conta.`}
            value={brl(s.cards.availableLimitCents)}
            color={colors.foreground}
          />
        </>
      )}
    </HomeCard>
  );
}

/** Parcelamentos mais perto do fim e quanto libera por mês depois. */
export function EndingInstallmentsCard({ summary: s, onPress }: { summary: MonthSummary; onPress: () => void }) {
  const colors = useColors();
  if (s.endingInstallments.length === 0) return null;
  return (
    <HomeCard onPress={onPress} accent="#EC4899" hint="Abre parcelas e dívidas">
      <CardTitle icon="receipt-long" color="#EC4899" title="Parcelas terminando" subtitle="Parcelamentos mais perto do fim" chevron />
      <View>
        {s.endingInstallments.map((g, i) => (
          <View key={g.groupId} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 9, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.border }}>
            <View style={{ flex: 1 }}>
              <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }} numberOfLines={1}>{g.name}</Text>
              <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>
                {g.remainingCount === 1 ? 'Falta 1 parcela' : `Faltam ${g.remainingCount} parcelas`} · última em {competenceLabel(g.endMonth)}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end' }}>
              <Text style={{ fontSize: 14, fontWeight: '700', color: colors.foreground }}>{brl(g.installmentCents)}/mês</Text>
              <Text style={{ fontSize: 10, color: '#10B981', fontWeight: '600' }}>livre a partir de {competenceLabel(g.freedFromMonth)}</Text>
            </View>
          </View>
        ))}
      </View>
    </HomeCard>
  );
}

const SEVERITY: Record<string, { icon: IconName; color: string }> = {
  danger: { icon: 'error', color: '#EF4444' },
  warning: { icon: 'warning', color: '#F59E0B' },
  info: { icon: 'info', color: '#3B82F6' },
};

/** Até 3 alertas da projeção, com "Ver todos" no Planejamento. */
export function AlertsCard({ summary: s, onSeeAll }: { summary: MonthSummary; onSeeAll: () => void }) {
  const colors = useColors();
  if (s.alertsCount === 0) return null;
  return (
    <HomeCard onPress={onSeeAll} hint="Abre o planejamento com todos os alertas">
      <View style={{ gap: 10 }}>
        {s.alerts.map((a, i) => {
          const sev = SEVERITY[a.severity] ?? SEVERITY.info;
          return (
            <View key={`${a.code}-${i}`} style={{ flexDirection: 'row', gap: 10, alignItems: 'flex-start' }}>
              <MaterialIcons name={sev.icon} size={18} color={sev.color} />
              <Text style={{ flex: 1, fontSize: 13, color: colors.foreground, lineHeight: 18 }}>{a.message}</Text>
            </View>
          );
        })}
      </View>
      <Text style={{ fontSize: 12, fontWeight: '700', color: colors.tint }}>
        {s.alertsCount > s.alerts.length ? `Ver todos os ${s.alertsCount} alertas` : 'Ver no planejamento'}
      </Text>
    </HomeCard>
  );
}

/** Atalhos para Planejamento, Metas e "Posso comprar?". */
export function PlanningShortcuts({ onPlanning, onGoals, onSimulator }: { onPlanning: () => void; onGoals: () => void; onSimulator: () => void }) {
  const colors = useColors();
  const items: { icon: IconName; label: string; hint: string; color: string; onPress: () => void }[] = [
    { icon: 'timeline', label: 'Planejamento', hint: 'Meses à frente', color: '#0EA5E9', onPress: onPlanning },
    { icon: 'savings', label: 'Metas', hint: 'Seu progresso', color: '#22C55E', onPress: onGoals },
    { icon: 'shopping-bag', label: 'Posso comprar?', hint: 'Simule antes', color: '#F97316', onPress: onSimulator },
  ];
  return (
    <View style={{ flexDirection: 'row', gap: 10 }}>
      {items.map((it) => (
        <Pressable
          key={it.label}
          onPress={it.onPress}
          accessibilityRole="button"
          accessibilityLabel={it.label}
          style={({ pressed }) => [{ flex: 1, opacity: pressed ? 0.8 : 1 }]}
        >
          <View style={{ backgroundColor: colors.surface, borderRadius: 18, padding: 12, gap: 8, minHeight: 104, shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.05, shadowRadius: 12, elevation: 2 }}>
            <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: it.color + '15', alignItems: 'center', justifyContent: 'center' }}>
              <MaterialIcons name={it.icon} size={21} color={it.color} />
            </View>
            <View>
              <Text style={{ fontSize: 13, fontWeight: '700', color: colors.foreground }} numberOfLines={1} adjustsFontSizeToFit>{it.label}</Text>
              <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }} numberOfLines={1}>{it.hint}</Text>
            </View>
          </View>
        </Pressable>
      ))}
    </View>
  );
}
