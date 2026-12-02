import { useMemo, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useRouter } from 'expo-router';
import { ComparisonChart } from '@/components/projection-chart';
import { ScreenContainer } from '@/components/screen-container';
import { Card, SectionLabel } from '@/components/ui/section';
import { Chip, ErrorText, MoneyField, PrimaryButton, TextField, errorMessage, localToday, requestId } from '@/components/ui/sheet-form';
import { useCategories } from '@/hooks/use-categories';
import { useColors } from '@/hooks/use-colors';
import { useSimulation, type SimulationResult } from '@/hooks/use-simulation';
import { trpc } from '@/lib/trpc';
import { addMonths, competenceLabel } from '@/shared/competence';
import { formatBRL, fromCents, parseBRLCents } from '@/shared/money';

/**
 * "Posso comprar?": simula uma compra (à vista ou parcelada, com ou sem
 * juros, no cartão, numa conta ou sem conta) sobre a projeção do servidor,
 * sem gravar nada. Só o botão de confirmar cria a despesa, com o mesmo plano
 * que foi simulado. Todo cálculo é do servidor (simulation.run).
 */

type IconName = React.ComponentProps<typeof MaterialIcons>['name'];
type Verdict = SimulationResult['verdict'];
type PurchaseRequest = Parameters<ReturnType<typeof useSimulation>['run']['mutateAsync']>[0]['purchase'];

const INSTALLMENT_PRESETS = [1, 2, 3, 6, 10, 12, 24];
/** A primeira parcela pode ficar até 35 meses à frente (horizonte de 36 meses). */
const MAX_START_OFFSET = 35;
const MAX_INSTALLMENTS = 120;

const VERDICT: Record<Verdict, { icon: IconName; color: string; title: string; text: string }> = {
  ok: { icon: 'check-circle', color: '#22C55E', title: 'Cabe no seu planejamento', text: 'O saldo continua positivo e acima da margem de segurança em todos os meses.' },
  tight: { icon: 'warning', color: '#F59E0B', title: 'Dá, mas fica apertado', text: 'Em algum mês o saldo livre fica abaixo da margem de segurança ou não cobre o que está guardado para as metas.' },
  negative: { icon: 'error', color: '#EF4444', title: 'Não cabe agora', text: 'Com a compra, o saldo previsto fica negativo em algum mês.' },
};

const SEVERITY: Record<SimulationResult['alertsAdded'][number]['severity'], { icon: IconName; color: string }> = {
  danger: { icon: 'error', color: '#EF4444' },
  warning: { icon: 'warning', color: '#F59E0B' },
  info: { icon: 'info', color: '#3B82F6' },
};

const brl = (cents: number) => formatBRL(fromCents(cents));
const signed = (cents: number) => (cents > 0 ? `+${brl(cents)}` : brl(cents));

function Label({ text }: { text: string }) {
  const colors = useColors();
  return <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>{text}</Text>;
}

function Row({ label, value, color, hint }: { label: string; value: string; color?: string; hint?: string }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14, color: colors.foreground }}>{label}</Text>
        {!!hint && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{hint}</Text>}
      </View>
      <Text style={{ fontSize: 14, fontWeight: '700', color: color ?? colors.foreground }}>{value}</Text>
    </View>
  );
}

function Stepper({ label, value, onMinus, onPlus, minusDisabled, plusDisabled }: {
  label: string; value: string; onMinus: () => void; onPlus: () => void; minusDisabled?: boolean; plusDisabled?: boolean;
}) {
  const colors = useColors();
  const button = (icon: IconName, onPress: () => void, disabled: boolean | undefined, a11y: string) => (
    <Pressable onPress={onPress} disabled={disabled} accessibilityRole="button" accessibilityLabel={a11y} style={({ pressed }) => [{ opacity: disabled ? 0.3 : pressed ? 0.6 : 1, padding: 6 }]}>
      <MaterialIcons name={icon} size={22} color={colors.tint} />
    </Pressable>
  );
  return (
    <View>
      <Label text={label} />
      <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.surface, paddingHorizontal: 6 }}>
        {button('chevron-left', onMinus, minusDisabled, `${label}: anterior`)}
        <Text style={{ flex: 1, textAlign: 'center', fontSize: 15, fontWeight: '700', color: colors.foreground, paddingVertical: 9 }}>{value}</Text>
        {button('chevron-right', onPlus, plusDisabled, `${label}: próximo`)}
      </View>
    </View>
  );
}

function Result({ r }: { r: SimulationResult }) {
  const colors = useColors();
  const [showAllMonths, setShowAllMonths] = useState(false);
  const v = VERDICT[r.verdict];
  const p = r.purchase;
  const firstInvoice = p.items[0].invoiceMonth;
  const cardLimit = r.alertsAdded.find((a) => a.code === 'card_limit_insufficient');
  const affected = r.diff.filter((d, i) => d.purchaseOutCents > 0 || i === 0);
  const months = showAllMonths ? r.diff : affected.slice(0, 6);
  const budgetRows = r.budgetImpact.filter((b) => b.totalBudgetCents != null || b.category.budgetCents != null);

  return (
    <>
      <View accessibilityRole="summary" style={{ flexDirection: 'row', gap: 12, padding: 16, borderRadius: 16, backgroundColor: v.color + '18', borderWidth: 1, borderColor: v.color + '55', marginBottom: 24 }}>
        <MaterialIcons name={v.icon} size={28} color={v.color} />
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 17, fontWeight: '800', color: v.color }}>{v.title}</Text>
          <Text style={{ fontSize: 13, color: colors.foreground, marginTop: 4, lineHeight: 18 }}>{v.text}</Text>
          {r.baselineVerdict !== 'ok' && (
            <Text style={{ fontSize: 12, color: colors.muted, marginTop: 6 }}>
              {r.baselineVerdict === 'negative'
                ? 'Mesmo sem a compra, o saldo previsto já fica negativo em algum mês.'
                : 'Mesmo sem a compra, o saldo previsto já fica abaixo da margem em algum mês.'}
            </Text>
          )}
          {!r.hasBalance && (
            <Text style={{ fontSize: 12, color: colors.warning, marginTop: 6 }}>Nenhuma conta tem saldo informado: a projeção parte de R$ 0,00.</Text>
          )}
        </View>
      </View>

      <SectionLabel label="A compra" />
      <Card>
        <View style={{ padding: 16, gap: 8 }}>
          <Row label={p.installments > 1 ? `${p.installments}x de` : 'À vista'} value={brl(p.installmentCents)} />
          {p.installments > 1 && p.items[p.installments - 1].amountCents !== p.installmentCents && (
            <Row label="Última parcela" value={brl(p.items[p.installments - 1].amountCents)} />
          )}
          <Row label="Total" value={brl(p.totalCents)} />
          {p.interestCents > 0 && <Row label="Juros" hint={`${(p.interestBps / 100).toFixed(2).replace('.', ',')}% ao mês`} value={brl(p.interestCents)} color={colors.error} />}
          <Row
            label="Pagamento"
            value={p.bankName == null ? 'Sem conta' : `${p.bankName} · ${p.paymentType === 'credit' ? 'crédito' : 'débito'}`}
          />
          {firstInvoice != null && <Row label="Primeira fatura" value={competenceLabel(firstInvoice)} hint="As parcelas entram no mês do vencimento da fatura." />}
          {cardLimit && <Text style={{ fontSize: 13, fontWeight: '600', color: colors.error }}>{cardLimit.message}</Text>}
          {!r.coversAllInstallments && (
            <Text style={{ fontSize: 12, color: colors.muted }}>A projeção vai até 36 meses; as últimas parcelas ficam fora do gráfico.</Text>
          )}
        </View>
      </Card>

      {r.alertsAdded.length > 0 && (
        <>
          <SectionLabel label={`O que muda (${r.alertsAdded.length})`} />
          <Card>
            {r.alertsAdded.map((a, i) => (
              <View key={`${a.code}-${a.refId ?? ''}-${a.month ?? ''}-${i}`} style={{ flexDirection: 'row', gap: 10, padding: 14, borderBottomWidth: i === r.alertsAdded.length - 1 ? 0 : 1, borderBottomColor: colors.border }}>
                <MaterialIcons name={SEVERITY[a.severity].icon} size={18} color={SEVERITY[a.severity].color} style={{ marginTop: 1 }} />
                <Text style={{ flex: 1, fontSize: 13, lineHeight: 18, color: colors.foreground }}>{a.message}</Text>
              </View>
            ))}
          </Card>
        </>
      )}

      <SectionLabel label="Saldo previsto" />
      <Card>
        <View style={{ padding: 12 }}>
          <ComparisonChart
            months={r.simulated.map((m, i) => ({ month: m.month, baselineCents: r.baseline[i].closingCents, simulatedCents: m.closingCents }))}
          />
        </View>
      </Card>

      <SectionLabel label="Mês a mês" />
      <Card>
        {months.map((d, idx) => {
          const sim = r.simulated.find((m) => m.month === d.month)!;
          return (
            <View key={d.month} style={{ padding: 14, gap: 4, borderBottomWidth: idx === months.length - 1 ? 0 : 1, borderBottomColor: colors.border }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Text style={{ flex: 1, fontSize: 14, fontWeight: '700', color: colors.foreground }}>{competenceLabel(d.month)}</Text>
                <Text style={{ fontSize: 15, fontWeight: '800', color: sim.closingCents < 0 ? colors.error : colors.foreground }}>{brl(sim.closingCents)}</Text>
              </View>
              {d.purchaseOutCents > 0 && <Text style={{ fontSize: 12, color: colors.muted }}>Sai neste mês pela compra: {brl(d.purchaseOutCents)}</Text>}
              <Text style={{ fontSize: 12, color: d.closingDeltaCents < 0 ? colors.error : colors.muted }}>
                Diferença no saldo: {signed(d.closingDeltaCents)}
              </Text>
              {sim.reservedForGoalsCents > 0 && (
                <Text style={{ fontSize: 12, color: sim.freeCents < 0 ? colors.error : colors.muted }}>Livre (fora das metas): {brl(sim.freeCents)}</Text>
              )}
              {d.belowMargin && d.safetyMarginCents > 0 && (
                <Text style={{ fontSize: 12, color: colors.warning }}>Abaixo da margem de segurança ({brl(d.safetyMarginCents)})</Text>
              )}
            </View>
          );
        })}
        {r.diff.length > months.length || showAllMonths ? (
          <Pressable onPress={() => setShowAllMonths((s) => !s)} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 12, alignItems: 'center', borderTopWidth: 1, borderTopColor: colors.border }]}>
            <Text style={{ fontSize: 13, fontWeight: '600', color: colors.tint }}>{showAllMonths ? 'Mostrar só os meses da compra' : 'Ver todos os meses'}</Text>
          </Pressable>
        ) : null}
      </Card>

      {budgetRows.length > 0 && (
        <>
          <SectionLabel label="Orçamento dos meses da compra" />
          <Card>
            {budgetRows.slice(0, 6).map((b, i) => (
              <View key={b.month} style={{ padding: 14, gap: 4, borderBottomWidth: i === Math.min(6, budgetRows.length) - 1 ? 0 : 1, borderBottomColor: colors.border }}>
                <Text style={{ fontSize: 14, fontWeight: '700', color: colors.foreground }}>{competenceLabel(b.month)}</Text>
                {b.totalBudgetCents != null && b.totalRemainingAfterCents != null && (
                  <Text style={{ fontSize: 12, color: b.exceedsTotal ? colors.error : colors.muted }}>
                    Orçamento total: {b.exceedsTotal ? `passa em ${brl(-b.totalRemainingAfterCents)}` : `sobram ${brl(b.totalRemainingAfterCents)}`} de {brl(b.totalBudgetCents)}
                  </Text>
                )}
                {b.category.budgetCents != null && b.category.remainingAfterCents != null && (
                  <Text style={{ fontSize: 12, color: b.category.exceeds ? colors.error : colors.muted }}>
                    Limite da categoria: {b.category.exceeds ? `passa em ${brl(-b.category.remainingAfterCents)}` : `sobram ${brl(b.category.remainingAfterCents)}`} de {brl(b.category.budgetCents)}
                  </Text>
                )}
              </View>
            ))}
          </Card>
        </>
      )}

      {r.goalImpact.length > 0 && (
        <>
          <SectionLabel label="Metas" />
          <Card>
            <View style={{ padding: 14, gap: 6 }}>
              {r.goalImpact.map((g) => (
                <Text key={g.goalId} style={{ fontSize: 13, color: colors.foreground }}>
                  <Text style={{ fontWeight: '700' }}>{g.name}</Text> pode atrasar a partir de {competenceLabel(g.fromMonth)} (faltam {brl(g.shortfallCents)}).
                </Text>
              ))}
            </View>
          </Card>
        </>
      )}
    </>
  );
}

export default function SimulatorScreen() {
  const router = useRouter();
  const colors = useColors();
  const { categories } = useCategories();
  const banksQuery = trpc.bank.getAll.useQuery();
  const { run, confirm } = useSimulation();
  const current = localToday().slice(0, 7);

  const [description, setDescription] = useState('');
  const [amount, setAmount] = useState('');
  const [installments, setInstallments] = useState(1);
  const [bankId, setBankId] = useState<number | null>(null);
  const [paymentType, setPaymentType] = useState<'debit' | 'credit' | null>(null);
  const [interest, setInterest] = useState('');
  const [offset, setOffset] = useState(0);
  const [category, setCategory] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<{ key: string; request: PurchaseRequest; data: SimulationResult; requestId: string } | null>(null);
  const [confirmed, setConfirmed] = useState<{ duplicate: boolean } | null>(null);

  const banks = banksQuery.data ?? [];
  const bank = banks.find((b) => b.id === bankId) ?? null;
  const isCard = (b: (typeof banks)[number]) => b.isCredit || b.creditLimit != null;
  // Conta que também é cartão: o usuário escolhe débito ou crédito
  const canChoose = bank != null && isCard(bank) && bank.debitBalance != null;
  const effectiveCategory = category ?? categories.find((c) => c.name === 'outros')?.name ?? categories[0]?.name ?? 'outros';
  const firstMonth = addMonths(current, offset);

  /** Pedido montado a partir do formulário; null com o motivo quando inválido. */
  const request = useMemo((): { purchase: PurchaseRequest } | { error: string } => {
    const amountCents = parseBRLCents(amount);
    if (amountCents == null || amountCents <= 0) return { error: 'Informe o valor da compra (ex.: 1.500,00).' };
    const interestBps = interest.trim() ? parseBRLCents(interest) : 0;
    if (interestBps == null || interestBps < 0 || interestBps > 2000) return { error: 'Juros inválidos: informe a taxa ao mês, como 1,99 (até 20%).' };
    return {
      purchase: {
        description: description.trim() || 'Compra simulada',
        category: effectiveCategory,
        amountCents,
        installments,
        bankId,
        paymentType: bankId == null ? null : canChoose ? (paymentType ?? 'credit') : null,
        interestBps,
        // Mês atual: o servidor usa o dele (fuso de São Paulo); o do aparelho
        // pode estar um mês atrás na virada e seria recusado como passado
        ...(offset > 0 && { firstMonth }),
      },
    };
  }, [amount, interest, description, effectiveCategory, installments, bankId, canChoose, paymentType, offset, firstMonth]);
  const key = 'purchase' in request ? JSON.stringify(request.purchase) : '';
  const fresh = result != null && result.key === key;

  const simulate = async () => {
    if (!('purchase' in request)) return setError(request.error);
    setError(null);
    setConfirmed(null);
    try {
      const data = await run.mutateAsync({ months: 12, purchase: request.purchase });
      setResult({ key, request: request.purchase, data, requestId: requestId() });
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível simular a compra.'));
    }
  };

  const confirmPurchase = async () => {
    if (!result || !fresh) return;
    setError(null);
    try {
      const r = await confirm.mutateAsync({ clientRequestId: result.requestId, purchase: result.request });
      setConfirmed({ duplicate: r.duplicate });
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível registrar a compra.'));
    }
  };

  return (
    <ScreenContainer>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 8 }}>
        <Pressable onPress={() => router.back()} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 4 }]} accessibilityLabel="Voltar">
          <MaterialIcons name="arrow-back" size={24} color={colors.foreground} />
        </Pressable>
        <Text style={{ flex: 1, fontSize: 22, fontWeight: '800', color: colors.foreground }}>Posso comprar?</Text>
        {run.isPending && <ActivityIndicator size="small" color={colors.tint} />}
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
        <Text style={{ fontSize: 13, color: colors.muted, marginBottom: 16, lineHeight: 18 }}>
          Veja como a compra mexe no seu saldo, nas faturas, no orçamento e nas metas antes de fazer. Nada é registrado até você confirmar.
        </Text>

        <SectionLabel label="Compra" />
        <Card>
          <View style={{ padding: 16, gap: 14 }}>
            <TextField label="O que vai comprar" value={description} onChange={setDescription} placeholder="Ex.: Notebook" />
            <MoneyField label="Valor à vista" value={amount} onChange={setAmount} />

            <View>
              <Label text="Parcelas" />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                {INSTALLMENT_PRESETS.map((n) => (
                  <Chip key={n} label={n === 1 ? 'À vista' : `${n}x`} active={installments === n} onPress={() => setInstallments(n)} color={colors.tint} />
                ))}
              </View>
              <Stepper
                label="Número de parcelas"
                value={installments === 1 ? '1 (à vista)' : `${installments}x`}
                onMinus={() => setInstallments((n) => Math.max(1, n - 1))}
                onPlus={() => setInstallments((n) => Math.min(MAX_INSTALLMENTS, n + 1))}
                minusDisabled={installments <= 1}
                plusDisabled={installments >= MAX_INSTALLMENTS}
              />
            </View>

            <View>
              <Label text="Pagar com" />
              <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Chip label="Sem conta (dinheiro)" active={bankId == null} onPress={() => { setBankId(null); setPaymentType(null); }} color={colors.tint} />
                {banks.map((b) => (
                  <Chip
                    key={b.id}
                    label={isCard(b) && b.debitBalance == null ? `${b.name} · cartão` : b.name}
                    active={bankId === b.id}
                    onPress={() => { setBankId(b.id); setPaymentType(null); }}
                    color={colors.tint}
                  />
                ))}
              </View>
              {canChoose && (
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                  <Chip label="Crédito" active={(paymentType ?? 'credit') === 'credit'} onPress={() => setPaymentType('credit')} color={colors.tint} />
                  <Chip label="Débito" active={paymentType === 'debit'} onPress={() => setPaymentType('debit')} color={colors.tint} />
                </View>
              )}
            </View>

            <TextField
              label="Juros ao mês (opcional)"
              hint="Taxa do parcelamento, como 1,99. Vazio = sem juros."
              value={interest}
              onChange={setInterest}
              placeholder="0,00"
              keyboardType="decimal-pad"
            />

            <Stepper
              label="Primeira parcela"
              value={offset === 0 ? `${competenceLabel(firstMonth)} (este mês)` : competenceLabel(firstMonth)}
              onMinus={() => setOffset((o) => Math.max(0, o - 1))}
              onPlus={() => setOffset((o) => Math.min(MAX_START_OFFSET, o + 1))}
              minusDisabled={offset <= 0}
              plusDisabled={offset >= MAX_START_OFFSET}
            />

            {categories.length > 0 && (
              <View>
                <Label text="Categoria" />
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
                  {categories.map((c) => (
                    <Chip key={c.name} label={c.label} active={effectiveCategory === c.name} onPress={() => setCategory(c.name)} color={c.color} />
                  ))}
                </ScrollView>
              </View>
            )}

            <ErrorText message={error} />
            <PrimaryButton label={result && !fresh ? 'Simular de novo' : 'Simular'} onPress={simulate} loading={run.isPending} />
          </View>
        </Card>

        {result && !fresh && (
          <Text style={{ fontSize: 12, color: colors.muted, marginBottom: 16 }}>Os dados mudaram desde a última simulação. Simule de novo para ver o resultado.</Text>
        )}

        {result && fresh && (
          <>
            <Result r={result.data} />
            {confirmed ? (
              <Card>
                <View style={{ padding: 16, gap: 10 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <MaterialIcons name="check-circle" size={22} color="#22C55E" />
                    <Text style={{ flex: 1, fontSize: 15, fontWeight: '700', color: colors.foreground }}>
                      {confirmed.duplicate ? 'Esta compra já estava registrada.' : 'Compra registrada!'}
                    </Text>
                  </View>
                  <PrimaryButton label="Ver no planejamento" onPress={() => router.replace('/planning')} />
                  <Pressable onPress={() => router.back()} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 10, alignItems: 'center' }]}>
                    <Text style={{ fontSize: 14, fontWeight: '600', color: colors.tint }}>Voltar</Text>
                  </Pressable>
                </View>
              </Card>
            ) : (
              <View style={{ gap: 8 }}>
                <PrimaryButton
                  label={result.data.purchase.installments > 1 ? `Confirmar compra em ${result.data.purchase.installments}x` : 'Confirmar compra'}
                  onPress={confirmPurchase}
                  loading={confirm.isPending}
                />
                <Text style={{ fontSize: 12, color: colors.muted, textAlign: 'center' }}>
                  Cria a despesa{result.data.purchase.installments > 1 ? ' e todas as parcelas' : ''} exatamente como simulada.
                </Text>
              </View>
            )}
          </>
        )}
      </ScrollView>
    </ScreenContainer>
  );
}
