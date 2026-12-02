import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useRouter } from 'expo-router';
import { ScreenContainer } from '@/components/screen-container';
import { Toast, useToast } from '@/components/toast';
import { useColors } from '@/hooks/use-colors';
import { trpc } from '@/lib/trpc';
import { formatBRL, fromCents } from '@/shared/money';

/**
 * Dívidas e compromissos mensais: parcelamentos, recorrências com término
 * (empréstimos) e consignados em folha, com o saldo restante e quanto passa a
 * sobrar por mês quando cada um termina. Cálculos no servidor
 * (planning.getDebts); a tela só exibe.
 */

type IconName = React.ComponentProps<typeof MaterialIcons>['name'];

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const monthShort = (c: string) => `${MONTHS[parseInt(c.slice(5, 7), 10) - 1]}/${c.slice(0, 4)}`;
const brl = (cents: number) => formatBRL(fromCents(cents));
const thisMonth = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function SectionLabel({ label }: { label: string }) {
  return (
    <Text style={{ fontSize: 11, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase', color: '#9BA1A6', marginBottom: 8, marginLeft: 4 }}>
      {label}
    </Text>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ backgroundColor: colors.surface, borderRadius: 16, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, marginBottom: 24 }}>
      {children}
    </View>
  );
}

function Row({ icon, color, title, subtitle, value, valueHint, action, last }: {
  icon: IconName; color: string; title: string; subtitle?: string; value: string; valueHint?: string;
  action?: React.ReactNode; last?: boolean;
}) {
  const colors = useColors();
  return (
    <View style={{ paddingVertical: 12, paddingHorizontal: 16, borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.border }}>
      <View style={{ flexDirection: 'row', alignItems: 'center' }}>
        <View style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: color + '20', alignItems: 'center', justifyContent: 'center', marginRight: 12 }}>
          <MaterialIcons name={icon} size={17} color={color} />
        </View>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 15, color: colors.foreground }} numberOfLines={1}>{title}</Text>
          {!!subtitle && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{subtitle}</Text>}
        </View>
        <View style={{ alignItems: 'flex-end', marginLeft: 8 }}>
          <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>{value}</Text>
          {!!valueHint && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{valueHint}</Text>}
        </View>
      </View>
      {action}
    </View>
  );
}

function Empty({ text }: { text: string }) {
  const colors = useColors();
  return <Text style={{ padding: 16, color: colors.muted, fontSize: 13 }}>{text}</Text>;
}

export default function DebtsScreen() {
  const router = useRouter();
  const colors = useColors();
  const { toast, show: showToast } = useToast();
  const month = thisMonth();
  const utils = trpc.useUtils();

  const debts = trpc.planning.getDebts.useQuery({ month });
  const recurrences = trpc.recurrence.list.useQuery();
  const invalidate = () =>
    Promise.all([utils.planning.getDebts.invalidate(), utils.recurrence.list.invalidate(), utils.expense.getByMonth.invalidate()]);
  const updateRecurrence = trpc.recurrence.update.useMutation({ onSuccess: invalidate });
  const deleteRecurrence = trpc.recurrence.delete.useMutation({ onSuccess: invalidate });
  // Encerrar pede dois toques (Alert com botões não funciona na web)
  const [confirmEndId, setConfirmEndId] = useState<number | null>(null);

  const endRecurrence = async (r: { id: number; startMonth: string }) => {
    if (confirmEndId !== r.id) {
      setConfirmEndId(r.id);
      return;
    }
    setConfirmEndId(null);
    try {
      // Mantém a ocorrência deste mês; a regra que ainda não começou é excluída
      if (r.startMonth > month) await deleteRecurrence.mutateAsync({ id: r.id });
      else await updateRecurrence.mutateAsync({ id: r.id, fromMonth: month, endMonth: month });
      showToast('Recorrência encerrada.');
    } catch (e: any) {
      showToast(e?.message ?? 'Não foi possível encerrar.', 'error');
    }
  };

  const d = debts.data;
  const activeRecurrences = (recurrences.data ?? []).filter((r) => r.active && (r.endMonth == null || r.endMonth >= month));

  return (
    <ScreenContainer>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 8 }}>
        <Pressable onPress={() => router.back()} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 4 }]}>
          <MaterialIcons name="arrow-back" size={24} color={colors.foreground} />
        </Pressable>
        <Text style={{ flex: 1, fontSize: 22, fontWeight: '800', color: colors.foreground }}>Parcelas e dívidas</Text>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>
        {debts.isLoading ? (
          <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={colors.tint} /></View>
        ) : debts.isError || !d ? (
          <Card><Empty text="Não foi possível carregar as dívidas." /></Card>
        ) : (
          <>
            <SectionLabel label="Resumo" />
            <Card>
              <Row icon="account-balance" color="#EF4444" title="Saldo restante" subtitle="Soma das parcelas que faltam pagar" value={brl(d.totalRemainingCents)} />
              <Row icon="event-repeat" color="#F59E0B" title="Compromisso mensal" subtitle="Parcelas, empréstimos e consignados" value={brl(d.monthlyCents)} last />
            </Card>

            <SectionLabel label="Valor liberado após a quitação" />
            <Card>
              {d.freedSchedule.length === 0 ? (
                <Empty text="Nenhuma dívida com data de término." />
              ) : (
                d.freedSchedule.map((s, i) => (
                  <Row
                    key={s.month}
                    icon="trending-up"
                    color="#22C55E"
                    title={`A partir de ${monthShort(s.month)}`}
                    subtitle={`Sobra a mais por mês: ${brl(s.cumulativeFreedCents)} no total`}
                    value={`+${brl(s.freedCents)}`}
                    valueHint="por mês"
                    last={i === d.freedSchedule.length - 1}
                  />
                ))
              )}
            </Card>

            <SectionLabel label="Parcelamentos" />
            <Card>
              {d.installments.length === 0 ? (
                <Empty text="Nenhum parcelamento em aberto." />
              ) : (
                d.installments.map((g, i) => (
                  <Row
                    key={g.groupId}
                    icon={g.paymentType === 'credit' ? 'credit-card' : 'receipt-long'}
                    color="#6366F1"
                    title={g.name}
                    subtitle={
                      `${plural(g.remainingCount, 'parcela restante', 'parcelas restantes')} de ${g.total} · ` +
                      `última em ${monthShort(g.endMonth)}` + (g.bank ? ` · ${g.bank}` : '')
                    }
                    value={brl(g.remainingCents)}
                    valueHint={`${brl(g.installmentCents)}/mês`}
                    last={i === d.installments.length - 1}
                  />
                ))
              )}
            </Card>

            {d.recurrences.length > 0 && (
              <>
                <SectionLabel label="Empréstimos e recorrências com término" />
                <Card>
                  {d.recurrences.map((r, i) => (
                    <Row
                      key={r.recurrenceId}
                      icon="event-repeat"
                      color="#0EA5E9"
                      title={r.name}
                      subtitle={`${plural(r.remainingCount, 'mês restante', 'meses restantes')} · último em ${monthShort(r.endMonth)}`}
                      value={brl(r.remainingCents)}
                      valueHint={`${brl(r.amountCents)}/mês`}
                      last={i === d.recurrences.length - 1}
                    />
                  ))}
                </Card>
              </>
            )}

            {d.deductions.length > 0 && (
              <>
                <SectionLabel label="Consignados (desconto em folha)" />
                <Card>
                  {d.deductions.map((c, i) => (
                    <Row
                      key={c.deductionId}
                      icon="work-outline"
                      color="#8B5CF6"
                      title={c.description}
                      subtitle={
                        c.endPending || !c.endMonth || c.remainingCount == null
                          ? 'Término pendente: informe na tela de Renda'
                          : `${plural(c.remainingCount, 'mês restante', 'meses restantes')} · último em ${monthShort(c.endMonth)}`
                      }
                      value={c.remainingCents == null ? '—' : brl(c.remainingCents)}
                      valueHint={`${brl(c.amountCents)}/mês`}
                      last={i === d.deductions.length - 1}
                    />
                  ))}
                </Card>
              </>
            )}
          </>
        )}

        <SectionLabel label="Despesas recorrentes" />
        <Card>
          {recurrences.isLoading ? (
            <View style={{ padding: 16, alignItems: 'center' }}><ActivityIndicator color={colors.tint} /></View>
          ) : recurrences.isError ? (
            <Empty text="Não foi possível carregar as recorrências." />
          ) : activeRecurrences.length === 0 ? (
            <Empty text={'Nenhuma despesa recorrente. Crie uma no botão "+" escolhendo o tipo "Recorrente".'} />
          ) : (
            activeRecurrences.map((r, i) => (
              <Row
                key={r.id}
                icon="autorenew"
                color="#10B981"
                title={r.name}
                subtitle={
                  `Desde ${monthShort(r.startMonth)} · ${r.endMonth ? `até ${monthShort(r.endMonth)}` : 'sem término'}` +
                  (r.dayOfMonth ? ` · dia ${r.dayOfMonth}` : '') +
                  (r.bankName ? ` · ${r.bankName}` : ' · sem conta')
                }
                value={brl(r.amountCents)}
                valueHint="por mês"
                last={i === activeRecurrences.length - 1}
                action={
                  r.endMonth !== month ? (
                    <Pressable
                      onPress={() => endRecurrence(r)}
                      disabled={updateRecurrence.isPending || deleteRecurrence.isPending}
                      style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, alignSelf: 'flex-start', marginTop: 8, marginLeft: 44 }]}
                    >
                      <Text style={{ fontSize: 13, fontWeight: '600', color: confirmEndId === r.id ? '#EF4444' : colors.tint }}>
                        {confirmEndId === r.id
                          ? 'Toque de novo para encerrar'
                          : r.startMonth > month ? 'Cancelar recorrência' : `Encerrar após ${monthShort(month)}`}
                      </Text>
                    </Pressable>
                  ) : undefined
                }
              />
            ))
          )}
        </Card>
        <Text style={{ fontSize: 12, color: colors.muted, marginHorizontal: 4 }}>
          Para mudar valor, dia ou conta de uma recorrência, edite a despesa do mês e escolha “Esta e as próximas”.
        </Text>
      </ScrollView>
      <Toast {...toast} />
    </ScreenContainer>
  );
}
