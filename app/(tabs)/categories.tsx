import { useState, useMemo } from 'react';
import { View, Text, ScrollView, Pressable } from 'react-native';
import { Path, Svg } from 'react-native-svg';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { ScreenContainer } from '@/components/screen-container';
import { useColors } from '@/hooks/use-colors';
import { useExpenses } from '@/hooks/use-expenses';
import { useBudget } from '@/hooks/use-budget';
import { useCategories } from '@/hooks/use-categories';
import { CategoryEditModal } from '@/components/category-edit-modal';
import { AdBanner } from '@/components/ad-banner';
import { usePurchases } from '@/hooks/use-purchases';
import { UserCategory } from '@/types/expense';
import { formatBRL, fromCents } from '@/shared/money';

function addMonths(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + delta);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}
function getCurrentMonth(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
}
function getMonthName(month: string): string {
  const [y, m] = month.split('-').map(Number);
  return new Date(y, m - 1).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' });
}
function fmt(v: number) {
  return v.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// ─── Donut chart ────────────────────────────────────────────────────────────

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
  const rad = ((angleDeg - 90) * Math.PI) / 180;
  return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
}

function donutSlicePath(cx: number, cy: number, outerR: number, innerR: number, startDeg: number, endDeg: number): string {
  if (endDeg - startDeg >= 360) endDeg = startDeg + 359.99;
  const oS = polarToCartesian(cx, cy, outerR, startDeg);
  const oE = polarToCartesian(cx, cy, outerR, endDeg);
  const iS = polarToCartesian(cx, cy, innerR, startDeg);
  const iE = polarToCartesian(cx, cy, innerR, endDeg);
  const large = endDeg - startDeg > 180 ? 1 : 0;
  return [
    `M ${oS.x} ${oS.y}`,
    `A ${outerR} ${outerR} 0 ${large} 1 ${oE.x} ${oE.y}`,
    `L ${iE.x} ${iE.y}`,
    `A ${innerR} ${innerR} 0 ${large} 0 ${iS.x} ${iS.y}`,
    'Z',
  ].join(' ');
}

function DonutChart({ slices, total, size = 200 }: {
  slices: { color: string; value: number }[];
  total: number;
  size?: number;
}) {
  const cx = size / 2, cy = size / 2;
  const outerR = size / 2 - 4;
  const innerR = outerR * 0.62;
  const GAP = 2; // degrees gap between slices

  if (total === 0) {
    return (
      <Svg width={size} height={size}>
        <Path
          d={donutSlicePath(cx, cy, outerR, innerR, 0, 359.99)}
          fill="#E5E7EB"
        />
      </Svg>
    );
  }

  let current = 0;
  const paths: { path: string; color: string }[] = [];

  slices.forEach(({ value, color }) => {
    const sweep = (value / total) * 360;
    if (sweep < 0.5) { current += sweep; return; }
    const halfGap = slices.length > 1 ? GAP / 2 : 0;
    const start = current + halfGap;
    const end = current + sweep - halfGap;
    paths.push({ path: donutSlicePath(cx, cy, outerR, innerR, start, end), color });
    current += sweep;
  });

  return (
    <Svg width={size} height={size}>
      {paths.map((p, i) => (
        <Path key={i} d={p.path} fill={p.color} />
      ))}
    </Svg>
  );
}

// ─── Progress bar ────────────────────────────────────────────────────────────

function ProgressBar({ percent }: { percent: number; color: string }) {
  const barColor = percent >= 100 ? '#EF4444' : percent >= 80 ? '#F59E0B' : '#22C55E';
  return (
    <View style={{ height: 4, borderRadius: 2, backgroundColor: '#E5E7EB', marginTop: 6, overflow: 'hidden' }}>
      <View style={{ height: 4, borderRadius: 2, backgroundColor: barColor, width: `${Math.min(percent, 100)}%` }} />
    </View>
  );
}

// ─── Resumo do orçamento (calculado no servidor) ─────────────────────────────

type BudgetStatus = NonNullable<ReturnType<typeof useBudget>['status']>;

const brl = (cents: number) => formatBRL(fromCents(cents));

const SAFE_BASIS_TEXT: Record<BudgetStatus['safeBasis'], string> = {
  cash_and_budget: 'Menor valor entre o que resta do orçamento variável e o dinheiro livre do mês.',
  cash: 'Dinheiro livre do mês: saldo + receitas a receber − contas a pagar − margem.',
  budget: 'Sem saldo das contas para conferir: usa só o que resta do orçamento variável.',
  none: 'Defina um orçamento de gastos variáveis ou informe o saldo das contas.',
  closed: 'Mês encerrado.',
};

const sourceLabel = (s: BudgetStatus['variableSource']) => (s === 'month' ? 'ajuste do mês' : s === 'default' ? 'padrão' : '');

function BudgetSummary({ status }: { status: BudgetStatus }) {
  const colors = useColors();
  const variablePercent =
    status.variableBudgetCents && status.variableBudgetCents > 0
      ? (status.variableSpentCents / status.variableBudgetCents) * 100
      : 0;
  const showSafe = status.safeBasis !== 'closed' && status.safeBasis !== 'none';

  return (
    <View style={{ backgroundColor: colors.surface, borderRadius: 16, padding: 16, marginBottom: 16, borderWidth: 1, borderColor: colors.border }}>
      {showSafe ? (
        <>
          <Text style={{ fontSize: 11, fontWeight: '700', letterSpacing: 0.6, textTransform: 'uppercase', color: colors.muted }}>
            Limite seguro para gastar
          </Text>
          <Text style={{ fontSize: 26, fontWeight: '800', color: status.safeToSpendCents > 0 ? '#22C55E' : '#EF4444', marginTop: 2 }}>
            {brl(status.safeToSpendCents)}
          </Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, marginTop: 6 }}>
            <Text style={{ fontSize: 13, color: colors.foreground }}>
              <Text style={{ fontWeight: '700' }}>{brl(status.dailyLimitCents)}</Text> por dia
            </Text>
            <Text style={{ fontSize: 13, color: colors.foreground }}>
              <Text style={{ fontWeight: '700' }}>{brl(status.weeklyLimitCents)}</Text> por semana
            </Text>
          </View>
          <Text style={{ fontSize: 11, color: colors.muted, marginTop: 6 }}>
            {SAFE_BASIS_TEXT[status.safeBasis]}
            {status.daysRemaining > 0 ? ` ${status.daysRemaining} ${status.daysRemaining === 1 ? 'dia restante' : 'dias restantes'}.` : ''}
            {status.safetyMarginCents > 0 && status.cashAvailableCents != null ? ` Margem de ${brl(status.safetyMarginCents)} reservada.` : ''}
          </Text>
        </>
      ) : (
        <Text style={{ fontSize: 12, color: colors.muted }}>{SAFE_BASIS_TEXT[status.safeBasis]}</Text>
      )}

      {status.variableBudgetCents != null && (
        <View style={{ marginTop: 14 }}>
          <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
            <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>Gastos variáveis</Text>
            <Text style={{ fontSize: 13, color: status.exceeded ? '#EF4444' : colors.foreground }}>
              {brl(status.variableSpentCents)} / {brl(status.variableBudgetCents)}
            </Text>
          </View>
          <ProgressBar percent={variablePercent} color="#F59E0B" />
          <Text style={{ fontSize: 11, color: status.exceeded ? '#EF4444' : colors.muted, marginTop: 4 }}>
            {status.exceeded
              ? `${brl(status.variableSpentCents - status.variableBudgetCents)} acima do orçamento`
              : `${brl(status.variableRemainingCents)} restante`}
            {` · ${sourceLabel(status.variableSource)}`}
          </Text>
        </View>
      )}

      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 12 }}>
        <Text style={{ fontSize: 12, color: colors.muted }}>Compromissos fixos</Text>
        <Text style={{ fontSize: 12, color: colors.foreground }}>{brl(status.fixedSpentCents)}</Text>
      </View>
      {status.totalBudgetCents != null && status.totalRemainingCents != null && (
        <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginTop: 4 }}>
          <Text style={{ fontSize: 12, color: colors.muted, flexShrink: 1, marginRight: 8 }}>Limite total ({sourceLabel(status.totalSource)})</Text>
          <Text style={{ fontSize: 12, color: status.totalRemainingCents < 0 ? '#EF4444' : colors.foreground, textAlign: 'right' }}>
            {brl(status.totalSpentCents)} / {brl(status.totalBudgetCents)}
          </Text>
        </View>
      )}
    </View>
  );
}

// ─── Main Screen ─────────────────────────────────────────────────────────────

const CATEGORY_ICONS: Record<string, React.ComponentProps<typeof MaterialIcons>['name']> = {
  transporte: 'directions-car', alimentacao: 'restaurant', moradia: 'home',
  saude: 'local-hospital', educacao: 'school', lazer: 'sports-esports', outro: 'category',
};

export default function CategoriesScreen() {
  const [currentMonth, setCurrentMonth] = useState(getCurrentMonth());
  const [editingCategory, setEditingCategory] = useState<UserCategory | null>(null);
  const colors = useColors();
  const { isPremium } = usePurchases();
  const { expenses, loading } = useExpenses(currentMonth);
  const { status } = useBudget(currentMonth);
  // Limite de cada categoria já resolvido no servidor (ajuste do mês ou padrão)
  const categoryStatus = useMemo(
    () => new Map((status?.categories ?? []).map((c) => [c.category, c])),
    [status],
  );
  const { categories, colorMap, labelMap, iconMap, updateCategory } = useCategories();

  const { totals, totalSpent, sorted } = useMemo(() => {
    const totals: Record<string, number> = {};
    for (const exp of expenses) {
      totals[exp.category] = (totals[exp.category] || 0) + exp.value;
    }
    const totalSpent = Object.values(totals).reduce((s, v) => s + v, 0);

    // categories with spending, sorted desc
    const withSpending = categories
      .filter(c => (totals[c.name] || 0) > 0)
      .sort((a, b) => (totals[b.name] || 0) - (totals[a.name] || 0));

    // categories with budget but no spending
    const withBudgetOnly = categories.filter(c =>
      !(totals[c.name] || 0) && (categoryStatus.get(c.name)?.budgetCents ?? 0) > 0
    );

    return { totals, totalSpent, sorted: [...withSpending, ...withBudgetOnly] };
  }, [expenses, categories, categoryStatus]);

  const donutSlices = sorted
    .filter(c => (totals[c.name] || 0) > 0)
    .map(c => ({ color: colorMap[c.name] ?? '#6B7280', value: totals[c.name] || 0 }));

  return (
    <ScreenContainer className="p-0">
      <ScrollView showsVerticalScrollIndicator={false} style={{ backgroundColor: colors.background }}>

        {/* Header */}
        <View style={{ backgroundColor: '#0c3a5e', paddingTop: 16, paddingBottom: 32 }}>
          <Text style={{ color: 'rgba(255,255,255,0.9)', fontSize: 20, fontWeight: '700', paddingHorizontal: 20, marginBottom: 16 }}>Categorias</Text>

          {/* Month nav */}
          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 28 }}>
            <Pressable onPress={() => setCurrentMonth(m => addMonths(m, -1))} style={({ pressed }) => [{ opacity: pressed ? 0.5 : 1, padding: 4 }]}>
              <MaterialIcons name="chevron-left" size={30} color="rgba(255,255,255,0.6)" />
            </Pressable>
            <Text style={{ color: 'rgba(255,255,255,0.9)', fontSize: 15, fontWeight: '600', textTransform: 'capitalize' }}>
              {getMonthName(currentMonth)}
            </Text>
            <Pressable onPress={() => setCurrentMonth(m => addMonths(m, 1))} style={({ pressed }) => [{ opacity: pressed ? 0.5 : 1, padding: 4 }]}>
              <MaterialIcons name="chevron-right" size={30} color="rgba(255,255,255,0.6)" />
            </Pressable>
          </View>

          {/* Donut */}
          <View style={{ alignItems: 'center', marginTop: 20, marginBottom: 4 }}>
            <View style={{ position: 'relative', width: 200, height: 200, alignItems: 'center', justifyContent: 'center' }}>
              <DonutChart slices={donutSlices} total={totalSpent} size={200} />
              <View style={{ position: 'absolute', alignItems: 'center' }}>
                <Text style={{ color: 'rgba(255,255,255,0.55)', fontSize: 11, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 }}>Total</Text>
                <Text style={{ color: '#fff', fontSize: 22, fontWeight: '800', letterSpacing: -0.5 }}>R$ {fmt(totalSpent)}</Text>
              </View>
            </View>
          </View>
        </View>

        {/* List */}
        <View style={{ backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, marginTop: -20, paddingHorizontal: 16, paddingTop: 20, paddingBottom: 32 }}>
          {!!status && <BudgetSummary status={status} />}
          {loading ? (
            <Text style={{ color: colors.muted, textAlign: 'center', marginTop: 32 }}>Carregando...</Text>
          ) : sorted.length === 0 ? (
            <Text style={{ color: colors.muted, textAlign: 'center', marginTop: 32 }}>Nenhuma despesa neste mês</Text>
          ) : (
            sorted.map((cat) => {
              const spent = totals[cat.name] || 0;
              const catStatus = categoryStatus.get(cat.name);
              const budget = catStatus?.budgetCents ? fromCents(catStatus.budgetCents) : 0;
              const percent = budget > 0 ? (spent / budget) * 100 : 0;
              const color = colorMap[cat.name] ?? '#6B7280';
              const label = labelMap[cat.name] ?? cat.name;
              const icon = (iconMap[cat.name] ?? CATEGORY_ICONS[cat.name] ?? 'category') as React.ComponentProps<typeof MaterialIcons>['name'];
              const pctOfTotal = totalSpent > 0 ? (spent / totalSpent) * 100 : 0;
              const available = budget > 0 && catStatus?.remainingCents != null ? fromCents(catStatus.remainingCents) : null;

              return (
                <View
                  key={cat.name}
                  style={{
                    backgroundColor: colors.surface,
                    borderRadius: 16,
                    padding: 14,
                    marginBottom: 10,
                    borderLeftWidth: 4,
                    borderLeftColor: color,
                    shadowColor: '#000',
                    shadowOffset: { width: 0, height: 1 },
                    shadowOpacity: 0.06,
                    shadowRadius: 4,
                    elevation: 2,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    {/* Icon */}
                    <View style={{ width: 38, height: 38, borderRadius: 10, backgroundColor: color + '20', alignItems: 'center', justifyContent: 'center' }}>
                      <MaterialIcons name={icon} size={20} color={color} />
                    </View>

                    {/* Info */}
                    <View style={{ flex: 1 }}>
                      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                        <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground, flexShrink: 1, marginRight: 8 }} numberOfLines={1}>{label}</Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                          <Text style={{ fontSize: 15, fontWeight: '700', color: spent === 0 ? colors.muted : colors.foreground }}>
                            {spent > 0 ? `R$ ${fmt(spent)}` : '—'}
                          </Text>
                          <Pressable onPress={() => setEditingCategory(cat)} style={({ pressed }) => [{ opacity: pressed ? 0.5 : 1 }]}>
                            <MaterialIcons name="edit" size={16} color={colors.muted} />
                          </Pressable>
                        </View>
                      </View>
                      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 8, marginTop: 2 }}>
                        <Text style={{ fontSize: 11, color: colors.muted }}>
                          {spent > 0 ? `${pctOfTotal.toFixed(1)}% do total` : 'Sem gastos'}
                        </Text>
                        {budget > 0 && (
                          <Text style={{ fontSize: 11, color: available !== null && available < 0 ? '#EF4444' : colors.muted }}>
                            {available !== null && available >= 0
                              ? `R$ ${fmt(available)} disponível`
                              : available !== null
                              ? `R$ ${fmt(Math.abs(available))} excedido`
                              : ''}
                            {` / R$ ${fmt(budget)} · ${sourceLabel(catStatus?.source ?? null)}`}
                          </Text>
                        )}
                      </View>
                      {budget > 0 && spent > 0 && <ProgressBar percent={percent} color={color} />}
                    </View>
                  </View>
                </View>
              );
            })
          )}
        </View>

        {!isPremium && <AdBanner />}
      </ScrollView>

      <CategoryEditModal
        visible={editingCategory !== null}
        category={editingCategory}
        onClose={() => setEditingCategory(null)}
        onSave={updateCategory}
      />
    </ScreenContainer>
  );
}
