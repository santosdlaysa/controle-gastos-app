import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useRouter } from 'expo-router';
import { BalanceChart, DebtChart } from '@/components/projection-chart';
import { ScreenContainer } from '@/components/screen-container';
import { Card, SectionLabel } from '@/components/ui/section';
import { Chip } from '@/components/ui/sheet-form';
import { useColors } from '@/hooks/use-colors';
import { useProjection, type ProjectionAlert, type ProjectionMonth } from '@/hooks/use-planning';
import { competenceLabel } from '@/shared/competence';
import { formatBRL, fromCents } from '@/shared/money';

/**
 * Planejamento financeiro: projeção de 3 a 36 meses a partir do saldo real,
 * com receitas, descontos em folha, despesas fixas, parcelas, faturas,
 * orçamento variável e aportes em metas. Todo cálculo é do servidor
 * (planning.getProjection); a tela só exibe.
 */

type IconName = React.ComponentProps<typeof MaterialIcons>['name'];
type Line = ProjectionMonth['lines'][number];
type Status = Line['status'];

const HORIZONS = [3, 6, 12, 24, 36];

const STATUS_INFO: Record<Status, { label: string; color: string; hint: string }> = {
  confirmado: { label: 'Confirmado', color: '#3B82F6', hint: 'Já lançado, com valor conhecido (despesas, parcelas, faturas, receitas avulsas).' },
  previsto: { label: 'Previsto', color: '#F59E0B', hint: 'Vem de uma regra com valor fixo (salário, recorrências).' },
  estimado: { label: 'Estimado', color: '#8B5CF6', hint: 'Valor aproximado (orçamento variável ainda não usado, valores marcados como estimativa).' },
};
const STATUS_ORDER: Status[] = ['confirmado', 'previsto', 'estimado'];

const SEVERITY: Record<ProjectionAlert['severity'], { icon: IconName; color: string }> = {
  danger: { icon: 'error', color: '#EF4444' },
  warning: { icon: 'warning', color: '#F59E0B' },
  info: { icon: 'info', color: '#3B82F6' },
};

const SOURCE_ICON: Record<Line['source'], IconName> = {
  salary: 'work',
  other_income: 'attach-money',
  revenue: 'trending-up',
  expense: 'receipt',
  recurrence: 'event-repeat',
  invoice: 'credit-card',
  variable_budget: 'shopping-cart',
  goal: 'savings',
};

const brl = (cents: number) => formatBRL(fromCents(cents));
const signed = (cents: number) => (cents > 0 ? `+${brl(cents)}` : brl(cents));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Row({ label, value, color, bold, hint }: { label: string; value: string; color?: string; bold?: boolean; hint?: string }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14, color: colors.foreground }}>{label}</Text>
        {!!hint && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{hint}</Text>}
      </View>
      <Text style={{ fontSize: 14, fontWeight: bold ? '800' : '700', color: color ?? colors.foreground }}>{value}</Text>
    </View>
  );
}

function AlertRow({ alert, last }: { alert: ProjectionAlert; last: boolean }) {
  const colors = useColors();
  const s = SEVERITY[alert.severity];
  return (
    <View style={{ flexDirection: 'row', gap: 10, padding: 14, borderBottomWidth: last ? 0 : 1, borderBottomColor: colors.border }}>
      <MaterialIcons name={s.icon} size={18} color={s.color} style={{ marginTop: 1 }} />
      <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, color: colors.foreground }}>{alert.message}</Text>
    </View>
  );
}

function LineItem({ line }: { line: Line }) {
  const colors = useColors();
  const isIn = line.direction === 'in';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
      <MaterialIcons name={SOURCE_ICON[line.source]} size={15} color={colors.muted} />
      <Text style={{ flex: 1, fontSize: 13, color: colors.foreground }} numberOfLines={1}>{line.description}</Text>
      <Text style={{ fontSize: 13, fontWeight: '600', color: isIn ? colors.success : colors.foreground }}>
        {isIn ? '+' : '−'}{brl(line.amountCents)}
      </Text>
    </View>
  );
}

function MonthCard({ m, isCurrent, expanded, onToggle }: { m: ProjectionMonth; isCurrent: boolean; expanded: boolean; onToggle: () => void }) {
  const colors = useColors();
  const regular = m.lines.filter((l) => l.source !== 'goal');
  const goals = m.lines.filter((l) => l.source === 'goal');
  return (
    <View style={{ backgroundColor: colors.surface, borderRadius: 16, borderWidth: 1, borderColor: m.negative ? colors.error : colors.border, marginBottom: 10, overflow: 'hidden' }}>
      <Pressable onPress={onToggle} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, padding: 14 }]} accessibilityRole="button">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>{competenceLabel(m.month)}</Text>
          {isCurrent && <Text style={{ fontSize: 11, color: colors.muted }}>mês atual</Text>}
          {m.deficit && (
            <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, backgroundColor: colors.error + '20' }}>
              <Text style={{ fontSize: 10, fontWeight: '700', color: colors.error }}>DÉFICIT</Text>
            </View>
          )}
          <View style={{ flex: 1 }} />
          <Text style={{ fontSize: 16, fontWeight: '800', color: m.negative ? colors.error : colors.foreground, flexShrink: 1 }} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>{brl(m.closingCents)}</Text>
          <MaterialIcons name={expanded ? 'expand-less' : 'expand-more'} size={20} color={colors.muted} />
        </View>
        <View style={{ flexDirection: 'row', gap: 14, marginTop: 6, flexWrap: 'wrap' }}>
          <Text style={{ fontSize: 12, color: colors.success }}>Entradas {brl(m.inCents)}</Text>
          <Text style={{ fontSize: 12, color: colors.error }}>Saídas {brl(m.outCents)}</Text>
          <Text style={{ fontSize: 12, color: m.resultCents < 0 ? colors.error : colors.muted }}>Resultado {signed(m.resultCents)}</Text>
        </View>
        {m.freedCents > 0 && (
          <Text style={{ fontSize: 12, color: '#22C55E', marginTop: 4 }}>Libera {brl(m.freedCents)} por mês a partir deste mês</Text>
        )}
      </Pressable>

      {expanded && (
        <View style={{ paddingHorizontal: 14, paddingBottom: 14, gap: 10 }}>
          <View style={{ gap: 4 }}>
            <Row label="Saldo no início do mês" value={brl(m.openingCents)} />
            <Row label="Saldo previsto no fim do mês" value={brl(m.closingCents)} color={m.negative ? colors.error : undefined} bold />
            {m.reservedForGoalsCents > 0 && (
              <>
                <Row label="Guardado em metas" value={brl(m.reservedForGoalsCents)} color="#8B5CF6" />
                <Row label="Livre (fora das metas)" value={brl(m.freeCents)} color={m.freeCents < 0 ? colors.error : '#22C55E'} />
              </>
            )}
          </View>

          {isCurrent && (m.effective.inCents > 0 || m.effective.outCents > 0) && (
            <View style={{ padding: 10, borderRadius: 10, backgroundColor: colors.background }}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: colors.foreground }}>Efetivo (já no saldo das contas)</Text>
              <Text style={{ fontSize: 12, color: colors.muted, marginTop: 2 }}>
                Entradas {brl(m.effective.inCents)} · Saídas {brl(m.effective.outCents)}. Não entram de novo na projeção.
              </Text>
            </View>
          )}

          {STATUS_ORDER.map((status) => {
            const lines = regular.filter((l) => l.status === status);
            if (lines.length === 0) return null;
            const info = STATUS_INFO[status];
            const t = m.byStatus[status];
            return (
              <View key={status}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 2 }}>
                  <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: info.color }} />
                  <Text style={{ fontSize: 12, fontWeight: '700', color: info.color, flex: 1 }}>{info.label}</Text>
                  <Text style={{ fontSize: 11, color: colors.muted }}>+{brl(t.inCents)} · −{brl(t.outCents)}</Text>
                </View>
                {lines.map((l, i) => <LineItem key={`${l.source}-${l.refId}-${i}`} line={l} />)}
              </View>
            );
          })}
          {regular.length === 0 && <Text style={{ fontSize: 13, color: colors.muted }}>Nada pendente neste mês.</Text>}

          {goals.length > 0 && (
            <View>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#8B5CF6', marginBottom: 2 }}>Aportes previstos em metas (não reduzem o saldo)</Text>
              {goals.map((l) => <LineItem key={`goal-${l.refId}`} line={l} />)}
            </View>
          )}

          {m.freed.length > 0 && (
            <View>
              <Text style={{ fontSize: 12, fontWeight: '700', color: '#22C55E', marginBottom: 2 }}>Valor liberado a partir deste mês</Text>
              {m.freed.map((f) => (
                <Text key={`${f.kind}-${f.refId}`} style={{ fontSize: 13, color: colors.foreground, paddingVertical: 3 }}>
                  {f.kind === 'deduction' ? 'Fim do desconto em folha' : 'Fim de'} {f.description}: +{brl(f.amountCents)} por mês
                </Text>
              ))}
            </View>
          )}

          {m.restrictedBenefitCents > 0 && (
            <Text style={{ fontSize: 12, color: colors.muted }}>
              Vale/benefício do mês: {brl(m.restrictedBenefitCents)} (fora do saldo das contas)
            </Text>
          )}
        </View>
      )}
    </View>
  );
}

export default function PlanningScreen() {
  const router = useRouter();
  const colors = useColors();
  const [horizon, setHorizon] = useState(12);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showAllAlerts, setShowAllAlerts] = useState(false);
  const { projection: p, loading, fetching, isError } = useProjection(horizon);

  const months = p?.months ?? [];
  const last = months[months.length - 1];
  const hasDebt = months.some((m) => m.debtRemainingCents > 0);
  const alerts = p?.alerts ?? [];
  const visibleAlerts = showAllAlerts ? alerts : alerts.slice(0, 4);

  return (
    <ScreenContainer>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 8 }}>
        <Pressable onPress={() => router.back()} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 4 }]} accessibilityLabel="Voltar">
          <MaterialIcons name="arrow-back" size={24} color={colors.foreground} />
        </Pressable>
        <Text style={{ flex: 1, fontSize: 22, fontWeight: '800', color: colors.foreground }}>Planejamento</Text>
        {fetching && !loading && <ActivityIndicator size="small" color={colors.tint} />}
        <Pressable
          onPress={() => router.push('/simulator')}
          accessibilityRole="button"
          accessibilityLabel="Posso comprar? Simular uma compra"
          style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 10, paddingVertical: 6, borderRadius: 16, backgroundColor: colors.tint + '18' }]}
        >
          <MaterialIcons name="shopping-bag" size={16} color={colors.tint} />
          <Text style={{ fontSize: 12, fontWeight: '700', color: colors.tint }}>Posso comprar?</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 20 }}>
          {HORIZONS.map((h) => (
            <Chip key={h} label={`${h} meses`} active={horizon === h} onPress={() => setHorizon(h)} color={colors.tint} />
          ))}
        </View>

        {loading ? (
          <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={colors.tint} /></View>
        ) : isError || !p || !last ? (
          <Card><Text style={{ padding: 16, color: colors.muted, fontSize: 13 }}>Não foi possível carregar o planejamento.</Text></Card>
        ) : (
          <>
            <SectionLabel label="Resumo" />
            <Card>
              <View style={{ padding: 16, gap: 8 }}>
                {p.hasBalance ? (
                  <Row label="Saldo em contas hoje" value={brl(p.realBalanceCents)} />
                ) : (
                  <Text style={{ fontSize: 13, color: colors.warning }}>
                    Nenhuma conta tem saldo informado: a projeção parte de R$ 0,00. Informe o saldo em Bancos.
                  </Text>
                )}
                <Row
                  label={`Saldo previsto em ${competenceLabel(last.month)}`}
                  value={brl(last.closingCents)}
                  color={last.closingCents < 0 ? colors.error : colors.tint}
                  bold
                />
                <Row
                  label="Menor saldo do período"
                  hint={competenceLabel(p.summary.lowest.month)}
                  value={brl(p.summary.lowest.closingCents)}
                  color={p.summary.lowest.closingCents < 0 ? colors.error : undefined}
                />
                <Row
                  label="Meses deficitários"
                  hint="Saídas maiores que as entradas no mês"
                  value={p.summary.deficitMonths.length === 0 ? 'Nenhum' : plural(p.summary.deficitMonths.length, 'mês', 'meses')}
                  color={p.summary.deficitMonths.length > 0 ? colors.error : '#22C55E'}
                />
                {last.reservedForGoalsCents > 0 && (
                  <Row label="Livre no fim (fora das metas)" value={brl(last.freeCents)} color={last.freeCents < 0 ? colors.error : '#22C55E'} />
                )}
              </View>
            </Card>

            {alerts.length > 0 && (
              <>
                <SectionLabel label={`Alertas (${alerts.length})`} />
                <Card>
                  {visibleAlerts.map((a, i) => (
                    <AlertRow key={`${a.code}-${a.refId ?? ''}-${a.month ?? ''}-${i}`} alert={a} last={i === visibleAlerts.length - 1 && alerts.length <= 4} />
                  ))}
                  {alerts.length > 4 && (
                    <Pressable onPress={() => setShowAllAlerts((v) => !v)} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 12, alignItems: 'center' }]}>
                      <Text style={{ fontSize: 13, fontWeight: '600', color: colors.tint }}>{showAllAlerts ? 'Mostrar menos' : 'Ver todos'}</Text>
                    </Pressable>
                  )}
                </Card>
              </>
            )}

            <SectionLabel label="Saldo mês a mês" />
            <Card>
              <View style={{ padding: 12 }}>
                <BalanceChart months={months} />
              </View>
            </Card>

            <SectionLabel label="Evolução das dívidas" />
            <Card>
              {hasDebt ? (
                <View style={{ padding: 12 }}>
                  <DebtChart months={months} />
                  <Pressable onPress={() => router.push('/debts')} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, paddingTop: 10, flexDirection: 'row', alignItems: 'center', gap: 2 }]}>
                    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.tint }}>Ver parcelas e dívidas</Text>
                    <MaterialIcons name="chevron-right" size={16} color={colors.tint} />
                  </Pressable>
                </View>
              ) : (
                <Text style={{ padding: 16, color: colors.muted, fontSize: 13 }}>Nenhuma dívida com término no período.</Text>
              )}
            </Card>

            <SectionLabel label="Como ler" />
            <Card>
              <View style={{ padding: 14, gap: 8 }}>
                <Text style={{ fontSize: 12, color: colors.muted }}>
                  <Text style={{ fontWeight: '700', color: colors.foreground }}>Efetivo: </Text>
                  já aconteceu e está no saldo das contas; não entra de novo.
                </Text>
                {STATUS_ORDER.map((s) => (
                  <Text key={s} style={{ fontSize: 12, color: colors.muted }}>
                    <Text style={{ fontWeight: '700', color: STATUS_INFO[s].color }}>{STATUS_INFO[s].label}: </Text>
                    {STATUS_INFO[s].hint}
                  </Text>
                ))}
                <Text style={{ fontSize: 12, color: colors.muted }}>
                  Compras no cartão entram pela fatura, no mês do vencimento. Descontos em folha já saem do salário líquido.
                </Text>
              </View>
            </Card>

            <SectionLabel label="Mês a mês" />
            {months.map((m) => (
              <MonthCard
                key={m.month}
                m={m}
                isCurrent={m.month === p.currentMonth}
                expanded={expanded === m.month}
                onToggle={() => setExpanded((cur) => (cur === m.month ? null : m.month))}
              />
            ))}
          </>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}
