import { ActivityIndicator, Pressable, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useColors } from '@/hooks/use-colors';
import type { MonthSummary } from '@/hooks/use-planning';
import { formatBRL, fromCents } from '@/shared/money';

/** Peças comuns dos cartões da Home (mesmo visual dos cartões que já existiam). */

export type IconName = React.ComponentProps<typeof MaterialIcons>['name'];

export const brl = (cents: number) => formatBRL(fromCents(cents));

const MONTHS = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];

/** "2026-12" → "dezembro de 2026". */
export function monthLong(c: string): string {
  const [y, m] = c.split('-');
  return `${MONTHS[parseInt(m, 10) - 1]} de ${y}`;
}

/** "2026-12" → "dezembro". */
export function monthName(c: string): string {
  return MONTHS[parseInt(c.slice(5, 7), 10) - 1];
}

/** "2026-12-15" (ou ISO com hora) → "15/12". */
export function dayMonth(date: string): string {
  return `${date.slice(8, 10)}/${date.slice(5, 7)}`;
}

export function HomeCard({ children, onPress, accent, hint }: { children: React.ReactNode; onPress?: () => void; accent?: string; hint?: string }) {
  const colors = useColors();
  const body = (
    <View style={{ backgroundColor: colors.surface, borderRadius: 20, overflow: 'hidden', shadowColor: '#000', shadowOffset: { width: 0, height: 4 }, shadowOpacity: 0.05, shadowRadius: 12, elevation: 2 }}>
      {accent && <View style={{ height: 3, backgroundColor: accent }} />}
      <View style={{ padding: 18, gap: 12 }}>{children}</View>
    </View>
  );
  if (!onPress) return body;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityHint={hint} style={({ pressed }) => [{ opacity: pressed ? 0.88 : 1 }]}>
      {body}
    </Pressable>
  );
}

export function CardTitle({ icon, color, title, subtitle, chevron }: { icon: IconName; color: string; title: string; subtitle?: string; chevron?: boolean }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ width: 38, height: 38, borderRadius: 12, backgroundColor: color + '15', alignItems: 'center', justifyContent: 'center' }}>
        <MaterialIcons name={icon} size={20} color={color} />
      </View>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>{title}</Text>
        {subtitle ? <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{subtitle}</Text> : null}
      </View>
      {chevron && <MaterialIcons name="chevron-right" size={18} color={colors.muted} />}
    </View>
  );
}

export function Row({ label, value, color, bold, hint }: { label: string; value: string; color?: string; bold?: boolean; hint?: string }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 13, color: bold ? colors.foreground : colors.muted, fontWeight: bold ? '700' : '500' }}>{label}</Text>
        {hint ? <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{hint}</Text> : null}
      </View>
      <Text style={{ fontSize: bold ? 15 : 14, fontWeight: bold ? '800' : '700', color: color ?? colors.foreground }}>{value}</Text>
    </View>
  );
}

export function Divider() {
  const colors = useColors();
  return <View style={{ height: 1, backgroundColor: colors.border }} />;
}

export type SummaryState = {
  summary: MonthSummary | undefined;
  loading: boolean;
  isError: boolean;
  refetch: () => unknown;
};

/**
 * Carregando: esqueleto; erro: "Não foi possível carregar" com nova tentativa.
 * Nunca esconde o resto da tela.
 */
export function SummaryGate({ state, children }: { state: SummaryState; children: (s: MonthSummary) => React.ReactNode }) {
  const colors = useColors();
  if (state.summary) return <>{children(state.summary)}</>;
  if (state.isError) {
    return (
      <HomeCard onPress={() => state.refetch()} hint="Tenta carregar de novo">
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
          <MaterialIcons name="cloud-off" size={20} color={colors.muted} />
          <Text style={{ flex: 1, fontSize: 13, color: colors.muted }}>Não foi possível carregar o resumo do mês.</Text>
          <Text style={{ fontSize: 13, fontWeight: '700', color: colors.tint }}>Tentar de novo</Text>
        </View>
      </HomeCard>
    );
  }
  return (
    <HomeCard>
      <View style={{ height: 64, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={colors.tint} />
      </View>
    </HomeCard>
  );
}
