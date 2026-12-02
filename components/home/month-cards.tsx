import { Text, View } from 'react-native';
import { useColors } from '@/hooks/use-colors';
import type { MonthSummary } from '@/hooks/use-planning';
import { brl, CardTitle, Divider, HomeCard, monthName, Row } from './home-card';

/**
 * Cartões do mês selecionado na Home: saldo previsto, renda e despesas,
 * orçamento variável e limite seguro. Todos os números vêm prontos do
 * servidor (planning.getMonthSummary); aqui só exibição.
 */

const STATUS = [
  { key: 'confirmado', label: 'Confirmado', color: '#3B82F6' },
  { key: 'previsto', label: 'Previsto', color: '#F59E0B' },
  { key: 'estimado', label: 'Estimado', color: '#8B5CF6' },
] as const;

/** Saldo financeiro previsto ao fim do mês (projeção), nunca somado a limite de cartão. */
export function ForecastCard({ summary: s, onPress }: { summary: MonthSummary; onPress: () => void }) {
  const colors = useColors();
  const f = s.forecast;
  if (!f) {
    return (
      <HomeCard accent="#0EA5E9">
        <CardTitle icon="timeline" color="#0EA5E9" title={`Saldo previsto de ${monthName(s.month)}`} subtitle="Mês encerrado: não há previsão. Veja abaixo a renda e as despesas lançadas." />
      </HomeCard>
    );
  }
  const title = s.period === 'current' ? 'Previsto para o fim do mês' : `Previsto para o fim de ${monthName(s.month)}`;
  return (
    <HomeCard onPress={onPress} accent="#0EA5E9" hint="Abre o planejamento mês a mês">
      <CardTitle icon="timeline" color="#0EA5E9" title={title} subtitle="Saldo em contas + entradas − saídas ainda pendentes" chevron />
      <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 30, fontWeight: '800', letterSpacing: -1, color: f.negative ? '#EF4444' : colors.foreground }}>
        {brl(f.closingCents)}
      </Text>
      <View style={{ gap: 8 }}>
        <Row label={s.period === 'current' ? 'Saldo em contas hoje' : `Saldo previsto no início de ${monthName(s.month)}`} value={brl(f.openingCents)} />
        <Row label="Entradas a receber" value={`+${brl(f.inCents)}`} color="#10B981" />
        <Row label="Saídas a pagar" value={`−${brl(f.outCents)}`} color="#EF4444" />
      </View>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
        {STATUS.map(({ key, label, color }) => {
          const t = f.byStatus[key];
          if (t.inCents === 0 && t.outCents === 0) return null;
          const parts = [t.inCents > 0 ? `+${brl(t.inCents)}` : null, t.outCents > 0 ? `−${brl(t.outCents)}` : null].filter(Boolean).join(' · ');
          return (
            <View key={key} style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 12, backgroundColor: color + '18' }}>
              <Text style={{ fontSize: 11, fontWeight: '600', color }}>{label}: {parts}</Text>
            </View>
          );
        })}
      </View>
      {f.reservedForGoalsCents > 0 && (
        <Row label="Guardado em metas" hint="Continua nas contas, mas não é para gastar" value={brl(f.reservedForGoalsCents)} />
      )}
      {s.nextMonthClosingCents != null && (
        <>
          <Divider />
          <Row label={`Previsto para o fim de ${monthName(s.nextMonth)}`} value={brl(s.nextMonthClosingCents)} color={s.nextMonthClosingCents < 0 ? '#EF4444' : undefined} bold />
        </>
      )}
      <Text style={{ fontSize: 11, color: colors.muted }}>
        {s.hasBalance
          ? 'Não inclui limite de cartão: faturas entram como saída no vencimento.'
          : 'Nenhuma conta tem saldo informado: a previsão parte de R$ 0,00.'}
      </Text>
    </HomeCard>
  );
}

/** Renda (bruta e líquida, receitas) e despesas (totais, pagas e pendentes) do mês. */
export function IncomeExpensesCard({ summary: s, onPressIncome }: { summary: MonthSummary; onPressIncome: () => void }) {
  const colors = useColors();
  const inc = s.income;
  const e = s.expenses;
  return (
    <HomeCard onPress={onPressIncome} accent="#10B981" hint="Abre a tela de renda">
      <CardTitle icon="account-balance-wallet" color="#10B981" title={`Renda e despesas de ${monthName(s.month)}`} subtitle="Valores lançados para o mês" chevron />
      <View style={{ gap: 8 }}>
        {inc.overrideCents != null ? (
          <Row label="Renda do mês" hint="Valor específico definido para este mês" value={brl(inc.overrideCents)} />
        ) : (
          <>
            <Row
              label="Salário bruto"
              hint={inc.grossSalaryCents == null ? 'Não informado (salário cadastrado como líquido)' : undefined}
              value={inc.grossSalaryCents == null ? '—' : brl(inc.grossSalaryCents)}
              color={inc.grossSalaryCents == null ? colors.muted : undefined}
            />
            {inc.deductionsCents > 0 && <Row label="Descontos em folha" value={`−${brl(inc.deductionsCents)}`} color="#EF4444" />}
            <Row label="Salário líquido" value={brl(inc.netSalaryCents)} />
            {inc.otherCents > 0 && <Row label="Outras rendas" value={brl(inc.otherCents)} />}
          </>
        )}
        <Row label="Receitas recebidas" value={brl(inc.revenuesReceivedCents)} color="#10B981" />
        <Row label="Receitas previstas" hint="Ainda não recebidas" value={brl(inc.revenuesExpectedCents)} />
        {s.restrictedBenefitCents > 0 && (
          <Row label="Vale/benefício" hint="Só para gastos do benefício; fora do saldo das contas" value={brl(s.restrictedBenefitCents)} />
        )}
        <Row label="Renda líquida do mês" value={brl(inc.totalCents)} color="#10B981" bold />
      </View>
      <Divider />
      <View style={{ flexDirection: 'row' }}>
        {[
          { label: 'Despesas', value: e.totalCents, count: e.count, color: colors.foreground },
          { label: 'Pagas', value: e.paidCents, count: e.paidCount, color: '#10B981' },
          { label: 'A pagar', value: e.pendingCents, count: e.pendingCount, color: '#EF4444' },
        ].map((c, i) => (
          <View key={c.label} style={{ flex: 1, paddingLeft: i === 0 ? 0 : 10, borderLeftWidth: i === 0 ? 0 : 1, borderLeftColor: colors.border }}>
            <Text style={{ fontSize: 10, fontWeight: '600', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.4 }}>{c.label}</Text>
            <Text numberOfLines={1} adjustsFontSizeToFit style={{ fontSize: 15, fontWeight: '800', color: c.color, marginTop: 2 }}>{brl(c.value)}</Text>
            <Text style={{ fontSize: 10, color: colors.muted }}>{c.count} {c.count === 1 ? 'despesa' : 'despesas'}</Text>
          </View>
        ))}
      </View>
      {e.onCardCents > 0 && (
        <Row
          label="No cartão de crédito"
          hint={`${e.onCardCount} ${e.onCardCount === 1 ? 'compra sai' : 'compras saem'} pela fatura (veja Próximas faturas)`}
          value={brl(e.onCardCents)}
        />
      )}
    </HomeCard>
  );
}

const BASIS_HINT: Record<string, string> = {
  cash_and_budget: 'Considera o saldo, as contas a pagar, as metas e o orçamento variável.',
  cash: 'Considera o saldo, as contas a pagar e as metas (sem orçamento variável definido).',
  budget: 'Considera só o orçamento variável (sem saldo previsto para este mês).',
  none: 'Informe o saldo das contas ou um orçamento variável para calcular.',
};

/** Orçamento variável (gasto e restante) e limite seguro para novas compras. */
export function BudgetCard({ summary: s, onPress }: { summary: MonthSummary; onPress: () => void }) {
  const colors = useColors();
  const b = s.budget;
  if (!b) return null;
  const hasVariable = b.variableBudgetCents != null && b.variableBudgetCents > 0;
  const pct = hasVariable ? Math.min(100, Math.round((b.variableSpentCents / b.variableBudgetCents!) * 100)) : 0;
  const barColor = b.exceeded ? '#EF4444' : pct >= 80 ? '#F59E0B' : '#10B981';
  const showSafe = b.safeBasis !== 'closed';
  return (
    <HomeCard onPress={onPress} accent="#F59E0B" hint="Abre as categorias e o orçamento">
      <CardTitle icon="shopping-cart" color="#F59E0B" title="Orçamento variável" subtitle={`Gastos do dia a dia em ${monthName(s.month)}`} chevron />
      {hasVariable ? (
        <View style={{ gap: 6 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 13, color: colors.muted }}>Gasto {brl(b.variableSpentCents)} de {brl(b.variableBudgetCents!)}</Text>
            <Text style={{ fontSize: 13, fontWeight: '700', color: barColor }}>{pct}%</Text>
          </View>
          <View style={{ height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: 'hidden' }}>
            <View style={{ height: 6, borderRadius: 3, backgroundColor: barColor, width: `${pct}%` }} />
          </View>
          <Row
            label={b.exceeded ? 'Orçamento estourado' : 'Restante do orçamento'}
            value={brl(b.variableRemainingCents)}
            color={b.exceeded ? '#EF4444' : '#10B981'}
            bold
          />
        </View>
      ) : (
        <Text style={{ fontSize: 13, color: colors.muted }}>Sem orçamento de gastos variáveis. Defina um valor em Configurações → Orçamento.</Text>
      )}
      {showSafe && (
        <>
          <Divider />
          <View style={{ gap: 4 }}>
            <Text style={{ fontSize: 11, fontWeight: '600', color: colors.muted, textTransform: 'uppercase', letterSpacing: 0.5 }}>Limite seguro para novas compras</Text>
            <Text style={{ fontSize: 24, fontWeight: '800', color: b.safeToSpendCents > 0 ? '#10B981' : '#EF4444', letterSpacing: -0.5 }}>{brl(b.safeToSpendCents)}</Text>
            {b.safeToSpendCents > 0 && (
              <Text style={{ fontSize: 12, color: colors.foreground }}>
                {brl(b.dailyLimitCents)} por dia · {brl(b.weeklyLimitCents)} por semana ({b.daysRemaining} {b.daysRemaining === 1 ? 'dia restante' : 'dias restantes'})
              </Text>
            )}
            <Text style={{ fontSize: 11, color: colors.muted }}>{BASIS_HINT[b.safeBasis] ?? ''}</Text>
          </View>
        </>
      )}
    </HomeCard>
  );
}
