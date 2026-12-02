import { useState } from 'react';
import { Text, View } from 'react-native';
import { Circle, Line, Path, Polyline, Rect, Svg, Text as SvgText } from 'react-native-svg';
import { useColors } from '@/hooks/use-colors';
import { competenceLabel } from '@/shared/competence';

/**
 * Gráficos simples da projeção em react-native-svg (Android, iOS e Web).
 * Recebem valores em centavos já calculados pelo servidor; só desenham.
 */

const HEIGHT = 190;
const PAD = { top: 14, right: 10, bottom: 22, left: 10 };

/** "R$ 1,2 mil", "R$ 850", "-R$ 3,4 mil": rótulo curto para eixos. */
export function compactBRL(cents: number): string {
  const sign = cents < 0 ? '-' : '';
  const reais = Math.abs(cents) / 100;
  if (reais >= 1_000_000) return `${sign}R$ ${(reais / 1_000_000).toFixed(1).replace('.', ',')} mi`;
  if (reais >= 1_000) return `${sign}R$ ${(reais / 1_000).toFixed(1).replace('.', ',')} mil`;
  return `${sign}R$ ${Math.round(reais)}`;
}

/** Rótulo do eixo X: "dez/26". */
const axisLabel = (month: string) => {
  const label = competenceLabel(month);
  return `${label.slice(0, 3)}/${label.slice(-2)}`;
};

/** Quantos meses entre rótulos do eixo X, para não amontoar. */
const labelStep = (n: number) => (n <= 6 ? 1 : n <= 12 ? 2 : n <= 24 ? 4 : 6);

function useWidth() {
  const [width, setWidth] = useState(0);
  return { width, onLayout: (e: { nativeEvent: { layout: { width: number } } }) => setWidth(Math.round(e.nativeEvent.layout.width)) };
}

type Scale = { y: (v: number) => number; x: (i: number) => number; slot: number };

function scale(width: number, n: number, values: number[]): Scale {
  let min = Math.min(0, ...values);
  let max = Math.max(0, ...values);
  if (max === min) max = min + 1;
  const plotH = HEIGHT - PAD.top - PAD.bottom;
  const slot = (width - PAD.left - PAD.right) / Math.max(1, n);
  return {
    y: (v: number) => PAD.top + ((max - v) / (max - min)) * plotH,
    x: (i: number) => PAD.left + slot * (i + 0.5),
    slot,
  };
}

function XLabels({ months, s, color }: { months: string[]; s: Scale; color: string }) {
  const step = labelStep(months.length);
  return (
    <>
      {months.map((m, i) =>
        i % step === 0 ? (
          <SvgText key={m} x={s.x(i)} y={HEIGHT - 6} fontSize={9} fill={color} textAnchor="middle">
            {axisLabel(m)}
          </SvgText>
        ) : null,
      )}
    </>
  );
}

function Legend({ items }: { items: { color: string; label: string; line?: boolean }[] }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12, marginTop: 8 }}>
      {items.map((it) => (
        <View key={it.label} style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
          <View style={{ width: it.line ? 14 : 10, height: it.line ? 3 : 10, borderRadius: 2, backgroundColor: it.color }} />
          <Text style={{ fontSize: 11, color: colors.muted }}>{it.label}</Text>
        </View>
      ))}
    </View>
  );
}

/**
 * Barras = resultado de cada mês (verde sobra, vermelho déficit) e linha =
 * saldo acumulado previsto (pontos vermelhos quando fica negativo).
 */
export function BalanceChart({ months }: { months: { month: string; resultCents: number; closingCents: number }[] }) {
  const colors = useColors();
  const { width, onLayout } = useWidth();
  const n = months.length;
  const values = months.flatMap((m) => [m.resultCents, m.closingCents]);
  const s = width > 0 ? scale(width, n, values) : null;
  const barW = s ? Math.max(2, Math.min(28, s.slot * 0.6)) : 0;
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);

  return (
    <View>
      <View onLayout={onLayout} style={{ height: HEIGHT }}>
        {s && (
          <Svg width={width} height={HEIGHT}>
            <Line x1={PAD.left} x2={width - PAD.right} y1={s.y(0)} y2={s.y(0)} stroke={colors.border} strokeWidth={1} />
            {months.map((m, i) => {
              const y0 = s.y(0);
              const y1 = s.y(m.resultCents);
              return (
                <Rect
                  key={m.month}
                  x={s.x(i) - barW / 2}
                  y={Math.min(y0, y1)}
                  width={barW}
                  height={Math.max(1, Math.abs(y1 - y0))}
                  rx={2}
                  fill={m.resultCents < 0 ? colors.error : colors.success}
                  opacity={0.75}
                />
              );
            })}
            <Polyline
              points={months.map((m, i) => `${s.x(i)},${s.y(m.closingCents)}`).join(' ')}
              fill="none"
              stroke={colors.primary}
              strokeWidth={2}
            />
            {months.map((m, i) =>
              m.closingCents < 0 || n <= 12 ? (
                <Circle key={m.month} cx={s.x(i)} cy={s.y(m.closingCents)} r={m.closingCents < 0 ? 3.5 : 2.5} fill={m.closingCents < 0 ? colors.error : colors.primary} />
              ) : null,
            )}
            <SvgText x={PAD.left} y={PAD.top - 4} fontSize={9} fill={colors.muted}>{compactBRL(max)}</SvgText>
            {min < 0 && <SvgText x={PAD.left} y={HEIGHT - PAD.bottom + 10} fontSize={9} fill={colors.muted}>{compactBRL(min)}</SvgText>}
            <XLabels months={months.map((m) => m.month)} s={s} color={colors.muted} />
          </Svg>
        )}
      </View>
      <Legend
        items={[
          { color: colors.success, label: 'Sobra do mês' },
          { color: colors.error, label: 'Mês deficitário' },
          { color: colors.primary, label: 'Saldo acumulado', line: true },
        ]}
      />
    </View>
  );
}

const DEBT_COLOR = '#8B5CF6';

/** Saldo devedor previsto ao fim de cada mês (parcelamentos, empréstimos e consignados). */
export function DebtChart({ months }: { months: { month: string; debtRemainingCents: number }[] }) {
  const colors = useColors();
  const { width, onLayout } = useWidth();
  const values = months.map((m) => m.debtRemainingCents);
  const s = width > 0 ? scale(width, months.length, values) : null;
  const max = Math.max(0, ...values);

  let line = '';
  let area = '';
  if (s && months.length > 0) {
    const pts = months.map((m, i) => `${s.x(i)},${s.y(m.debtRemainingCents)}`);
    line = `M ${pts.join(' L ')}`;
    area = `${line} L ${s.x(months.length - 1)},${s.y(0)} L ${s.x(0)},${s.y(0)} Z`;
  }

  return (
    <View>
      <View onLayout={onLayout} style={{ height: HEIGHT }}>
        {s && (
          <Svg width={width} height={HEIGHT}>
            <Line x1={PAD.left} x2={width - PAD.right} y1={s.y(0)} y2={s.y(0)} stroke={colors.border} strokeWidth={1} />
            <Path d={area} fill={DEBT_COLOR} opacity={0.15} />
            <Path d={line} fill="none" stroke={DEBT_COLOR} strokeWidth={2} />
            <SvgText x={PAD.left} y={PAD.top - 4} fontSize={9} fill={colors.muted}>{compactBRL(max)}</SvgText>
            <XLabels months={months.map((m) => m.month)} s={s} color={colors.muted} />
          </Svg>
        )}
      </View>
      <Legend items={[{ color: DEBT_COLOR, label: 'Saldo devedor ao fim do mês', line: true }]} />
    </View>
  );
}

/**
 * Simulador: saldo previsto ao fim de cada mês sem a compra (tracejado) e com
 * a compra (pontos vermelhos quando fica negativo).
 */
export function ComparisonChart({ months }: { months: { month: string; baselineCents: number; simulatedCents: number }[] }) {
  const colors = useColors();
  const { width, onLayout } = useWidth();
  const n = months.length;
  const values = months.flatMap((m) => [m.baselineCents, m.simulatedCents]);
  const s = width > 0 ? scale(width, n, values) : null;
  const max = Math.max(0, ...values);
  const min = Math.min(0, ...values);
  const points = (pick: (m: (typeof months)[number]) => number) => (s ? months.map((m, i) => `${s.x(i)},${s.y(pick(m))}`).join(' ') : '');

  return (
    <View>
      <View onLayout={onLayout} style={{ height: HEIGHT }}>
        {s && (
          <Svg width={width} height={HEIGHT}>
            <Line x1={PAD.left} x2={width - PAD.right} y1={s.y(0)} y2={s.y(0)} stroke={colors.border} strokeWidth={1} />
            <Polyline points={points((m) => m.baselineCents)} fill="none" stroke={colors.muted} strokeWidth={2} strokeDasharray="5,4" />
            <Polyline points={points((m) => m.simulatedCents)} fill="none" stroke={colors.primary} strokeWidth={2} />
            {months.map((m, i) =>
              m.simulatedCents < 0 || n <= 12 ? (
                <Circle key={m.month} cx={s.x(i)} cy={s.y(m.simulatedCents)} r={m.simulatedCents < 0 ? 3.5 : 2.5} fill={m.simulatedCents < 0 ? colors.error : colors.primary} />
              ) : null,
            )}
            <SvgText x={PAD.left} y={PAD.top - 4} fontSize={9} fill={colors.muted}>{compactBRL(max)}</SvgText>
            {min < 0 && <SvgText x={PAD.left} y={HEIGHT - PAD.bottom + 10} fontSize={9} fill={colors.muted}>{compactBRL(min)}</SvgText>}
            <XLabels months={months.map((m) => m.month)} s={s} color={colors.muted} />
          </Svg>
        )}
      </View>
      <Legend
        items={[
          { color: colors.muted, label: 'Saldo sem a compra', line: true },
          { color: colors.primary, label: 'Saldo com a compra', line: true },
        ]}
      />
    </View>
  );
}
