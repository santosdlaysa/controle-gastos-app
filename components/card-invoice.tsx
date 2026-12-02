import { useMemo, useState } from 'react';
import {
  ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View,
} from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useColors } from '@/hooks/use-colors';
import type { CardInvoice, ImportPreview, useCardInvoice } from '@/hooks/use-cards';
import { pickPdf } from '@/lib/pick-pdf';
import { formatBRL, fromCents, parseBRLCents, toMoneyInput } from '@/shared/money';

type CardActions = ReturnType<typeof useCardInvoice>;
type ShowToast = (message: string, type?: 'success' | 'error' | 'info') => void;
type Account = { id: number; name: string; debitBalance: string | null; isCredit: boolean | null };

const brl = (cents: number) => formatBRL(fromCents(cents));
/** "2026-04-12" → "12/04" */
const dayMonth = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '—');
const monthLabel = (c: string) => {
  const [y, m] = c.split('-').map(Number);
  return new Date(y, m - 1, 1).toLocaleDateString('pt-BR', { month: 'short', year: 'numeric' });
};
/** Data local de hoje "YYYY-MM-DD" (sem Intl com fuso, que nem todo motor JS suporta). */
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const requestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const errorMessage = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export const INVOICE_STATUS: Record<CardInvoice['status'], { label: string; color: string }> = {
  open: { label: 'Aberta', color: '#3B82F6' },
  closed: { label: 'Fechada', color: '#F59E0B' },
  partial: { label: 'Paga em parte', color: '#8B5CF6' },
  paid: { label: 'Paga', color: '#22C55E' },
};

const CREDIT_KINDS = [
  { key: 'refund', label: 'Estorno' },
  { key: 'credit', label: 'Crédito' },
  { key: 'adjustment', label: 'Ajuste' },
] as const;

// ─── Peças visuais ────────────────────────────────────────────────────────────

function Chip({ label, active, onPress, color }: { label: string; active: boolean; onPress: () => void; color: string }) {
  const colors = useColors();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
      <View style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1.5, borderColor: active ? color : colors.border, backgroundColor: active ? color + '20' : 'transparent' }}>
        <Text style={{ fontSize: 12, fontWeight: '600', color: active ? color : colors.foreground }}>{label}</Text>
      </View>
    </Pressable>
  );
}

function ActionButton({ icon, label, onPress, color, disabled }: { icon: React.ComponentProps<typeof MaterialIcons>['name']; label: string; onPress: () => void; color: string; disabled?: boolean }) {
  return (
    <Pressable disabled={disabled} onPress={onPress} style={({ pressed }) => [{ flex: 1, opacity: disabled ? 0.4 : pressed ? 0.7 : 1 }]}>
      <View style={{ alignItems: 'center', gap: 4, paddingVertical: 10, borderRadius: 14, backgroundColor: color + '15' }}>
        <MaterialIcons name={icon} size={20} color={color} />
        <Text style={{ fontSize: 11, fontWeight: '700', color }}>{label}</Text>
      </View>
    </Pressable>
  );
}

function SheetModal({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
  const colors = useColors();
  return (
    <Modal visible={visible} transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'flex-end' }} onPress={onClose}>
          <Pressable onPress={() => {}} style={{ backgroundColor: colors.background, borderTopLeftRadius: 24, borderTopRightRadius: 24, paddingBottom: 28, maxHeight: '88%' }}>
            <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: 'center', marginTop: 12, marginBottom: 12 }} />
            <Text style={{ fontSize: 17, fontWeight: '700', color: colors.foreground, paddingHorizontal: 20, marginBottom: 8 }}>{title}</Text>
            <ScrollView contentContainerStyle={{ paddingHorizontal: 20, gap: 14, paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
              {children}
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function MoneyField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  const colors = useColors();
  return (
    <View>
      <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>{label}</Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, backgroundColor: colors.surface }}>
        <Text style={{ fontSize: 15, fontWeight: '700', color: colors.tint }}>R$</Text>
        <TextInput
          value={value}
          onChangeText={onChange}
          keyboardType="decimal-pad"
          placeholder="0,00"
          placeholderTextColor={colors.muted}
          style={{ flex: 1, fontSize: 17, fontWeight: '700', color: colors.foreground, paddingVertical: 11 }}
        />
      </View>
    </View>
  );
}

function PrimaryButton({ label, onPress, loading, disabled }: { label: string; onPress: () => void; loading?: boolean; disabled?: boolean }) {
  const colors = useColors();
  return (
    <Pressable disabled={disabled || loading} onPress={onPress} style={({ pressed }) => [{ opacity: disabled ? 0.5 : pressed ? 0.7 : 1, backgroundColor: colors.tint, borderRadius: 12, padding: 14, alignItems: 'center' }]}>
      {loading ? <ActivityIndicator color="#fff" /> : <Text style={{ fontSize: 15, fontWeight: '700', color: '#fff' }}>{label}</Text>}
    </Pressable>
  );
}

function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return <Text style={{ fontSize: 13, fontWeight: '600', color: '#EF4444' }}>{message}</Text>;
}

// ─── Pagar fatura ─────────────────────────────────────────────────────────────

function PayInvoiceModal({ visible, onClose, invoice, accounts, card, showToast }: {
  visible: boolean; onClose: () => void; invoice: CardInvoice; accounts: Account[]; card: CardActions; showToast: ShowToast;
}) {
  const colors = useColors();
  const [amount, setAmount] = useState(() => toMoneyInput(fromCents(invoice.remainingCents)));
  const [accountId, setAccountId] = useState<number | null>(() => accounts.find((a) => a.debitBalance != null && !a.isCredit)?.id ?? null);
  const [error, setError] = useState<string | null>(null);
  // Uma chave por abertura do modal: tocar duas vezes não paga duas vezes
  const [clientRequestId] = useState(requestId);

  const submit = async () => {
    const cents = parseBRLCents(amount);
    if (cents == null || cents <= 0) return setError('Digite um valor válido, como 1.500,00.');
    if (cents > invoice.remainingCents) return setError(`O valor máximo é ${brl(invoice.remainingCents)}.`);
    setError(null);
    try {
      const result = await card.payInvoice({
        bankId: invoice.card.id,
        competence: invoice.competence,
        amountCents: cents,
        paymentBankId: accountId,
        paidAt: localToday(),
        clientRequestId,
      });
      showToast(result.status === 'paid' ? 'Fatura paga!' : 'Pagamento parcial registrado!');
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível registrar o pagamento.'));
    }
  };

  return (
    <SheetModal visible={visible} title={`Pagar fatura de ${monthLabel(invoice.competence)}`} onClose={onClose}>
      <Text style={{ fontSize: 13, color: colors.muted }}>
        Restante: <Text style={{ fontWeight: '700', color: colors.foreground }}>{brl(invoice.remainingCents)}</Text>. O pagamento não cria despesa: as compras da fatura já estão lançadas.
      </Text>
      <MoneyField label="Valor do pagamento" value={amount} onChange={setAmount} />
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Chip label="Valor total" active={parseBRLCents(amount) === invoice.remainingCents} onPress={() => setAmount(toMoneyInput(fromCents(invoice.remainingCents)))} color={colors.tint} />
      </View>
      <View>
        <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>Pagar com</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {accounts.filter((a) => a.id !== invoice.card.id || a.debitBalance != null).map((a) => (
            <Chip key={a.id} label={a.debitBalance != null ? `${a.name} · ${formatBRL(a.debitBalance)}` : a.name} active={accountId === a.id} onPress={() => setAccountId(a.id)} color={colors.tint} />
          ))}
          <Chip label="Sem conta (pago por fora)" active={accountId == null} onPress={() => setAccountId(null)} color={colors.tint} />
        </View>
        <Text style={{ fontSize: 11, color: colors.muted, marginTop: 6 }}>
          {accountId == null ? 'O saldo das contas não muda.' : 'O valor sai do saldo da conta escolhida (se o saldo estiver definido).'}
        </Text>
      </View>
      <ErrorText message={error} />
      <PrimaryButton label="Confirmar pagamento" onPress={submit} loading={card.paying} />
    </SheetModal>
  );
}

// ─── Estorno / crédito / ajuste ───────────────────────────────────────────────

function CreditModal({ visible, onClose, invoice, card, showToast }: {
  visible: boolean; onClose: () => void; invoice: CardInvoice; card: CardActions; showToast: ShowToast;
}) {
  const colors = useColors();
  const [kind, setKind] = useState<(typeof CREDIT_KINDS)[number]['key']>('refund');
  const [charge, setCharge] = useState(false);
  const [amount, setAmount] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async () => {
    const cents = parseBRLCents(amount);
    if (cents == null || cents <= 0) return setError('Digite um valor válido, como 50,00.');
    if (!description.trim()) return setError('Informe uma descrição.');
    setError(null);
    setSaving(true);
    try {
      await card.addCredit({
        bankId: invoice.card.id,
        competence: invoice.competence,
        kind,
        amountCents: kind === 'adjustment' && !charge ? -cents : cents,
        description: description.trim(),
      });
      showToast(kind === 'refund' ? 'Estorno lançado!' : kind === 'credit' ? 'Crédito lançado!' : 'Ajuste lançado!');
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível salvar.'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <SheetModal visible={visible} title="Estorno, crédito ou ajuste" onClose={onClose}>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        {CREDIT_KINDS.map((k) => (
          <Chip key={k.key} label={k.label} active={kind === k.key} onPress={() => setKind(k.key)} color={colors.tint} />
        ))}
      </View>
      {kind === 'adjustment' ? (
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Chip label="Abate da fatura" active={!charge} onPress={() => setCharge(false)} color="#22C55E" />
          <Chip label="Cobra na fatura" active={charge} onPress={() => setCharge(true)} color="#EF4444" />
        </View>
      ) : (
        <Text style={{ fontSize: 12, color: colors.muted }}>O valor é abatido da fatura de {monthLabel(invoice.competence)}.</Text>
      )}
      <MoneyField label="Valor" value={amount} onChange={setAmount} />
      <View>
        <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>Descrição</Text>
        <TextInput
          value={description}
          onChangeText={setDescription}
          placeholder="Ex.: Estorno da loja"
          placeholderTextColor={colors.muted}
          maxLength={255}
          style={{ borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, fontSize: 15, color: colors.foreground, backgroundColor: colors.surface }}
        />
      </View>
      <ErrorText message={error} />
      <PrimaryButton label="Salvar" onPress={submit} loading={saving} />
    </SheetModal>
  );
}

// ─── Importar PDF ─────────────────────────────────────────────────────────────

const KIND_LABEL = { purchase: 'Compra', refund: 'Estorno', fee: 'Tarifa' } as const;

function ImportModal({ visible, onClose, bankId, competence, card, showToast }: {
  visible: boolean; onClose: () => void; bankId: number; competence: string; card: CardActions; showToast: ShowToast;
}) {
  const colors = useColors();
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [error, setError] = useState<string | null>(null);

  const choose = async () => {
    setError(null);
    try {
      const file = await pickPdf();
      if (!file) return;
      const result = await card.importPreview({ bankId, fileBase64: file.base64 });
      setPreview(result);
      // Já lançados ficam desmarcados
      setSelected(new Set(result.items.map((item, i) => (item.duplicateOf ? -1 : i)).filter((i) => i >= 0)));
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível ler o PDF.'));
    }
  };

  const toggle = (i: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(i)) next.delete(i);
      else next.add(i);
      return next;
    });

  const confirm = async () => {
    if (!preview) return;
    const items = preview.items
      .filter((_, i) => selected.has(i))
      .map(({ duplicateOf: _d, ...item }) => item);
    if (items.length === 0) return setError('Selecione ao menos um lançamento.');
    setError(null);
    try {
      const result = await card.importConfirm({ bankId, competence: preview.competence, items });
      const created = result.createdExpenses + result.createdCredits;
      showToast(created === 0 ? 'Nada novo para importar.' : created === 1 ? '1 lançamento importado!' : `${created} lançamentos importados!`, created === 0 ? 'info' : 'success');
      setPreview(null);
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível importar.'));
    }
  };

  const close = () => {
    setPreview(null);
    setError(null);
    onClose();
  };

  return (
    <SheetModal visible={visible} title="Importar fatura em PDF" onClose={close}>
      {!preview ? (
        <>
          <Text style={{ fontSize: 13, color: colors.muted, lineHeight: 19 }}>
            Escolha o PDF da fatura (até 5 MB). Ele é lido só para montar a prévia e não fica guardado. Nada é gravado antes da sua confirmação.
          </Text>
          <ErrorText message={error} />
          <PrimaryButton label="Escolher PDF" onPress={choose} loading={card.importing} />
        </>
      ) : (
        <>
          <View style={{ backgroundColor: colors.surface, borderRadius: 14, padding: 14, gap: 6 }}>
            <SummaryLine label="Fatura" value={monthLabel(preview.competence)} />
            <SummaryLine label="Total lido no PDF" value={brl(preview.importedTotalCents)} />
            {preview.statedTotalCents != null && preview.statedTotalCents !== preview.importedTotalCents && (
              <SummaryLine label="Total informado na fatura" value={brl(preview.statedTotalCents)} />
            )}
            <SummaryLine label="Já lançado nesta fatura" value={brl(preview.existingTotalCents)} />
            <SummaryLine
              label="Diferença"
              value={brl(preview.differenceCents)}
              color={preview.differenceCents === 0 ? '#22C55E' : '#F59E0B'}
            />
          </View>
          {preview.competence !== competence && (
            <Text style={{ fontSize: 12, color: '#F59E0B', fontWeight: '600' }}>
              O PDF é da fatura de {monthLabel(preview.competence)}; os lançamentos vão para ela.
            </Text>
          )}
          {preview.items.length === 0 ? (
            <Text style={{ fontSize: 13, color: colors.muted }}>Nenhum lançamento foi reconhecido neste PDF.</Text>
          ) : (
            preview.items.map((item, i) => {
              const on = selected.has(i);
              return (
                <Pressable key={i} onPress={() => toggle(i)} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                    <MaterialIcons name={on ? 'check-box' : 'check-box-outline-blank'} size={22} color={on ? colors.tint : colors.muted} />
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }} numberOfLines={1}>{item.description}</Text>
                      <Text style={{ fontSize: 11, color: colors.muted }}>
                        {dayMonth(item.date)} · {KIND_LABEL[item.kind]}
                        {item.installment ? ` · parcela ${item.installment.n}/${item.installment.m}` : ''}
                        {item.duplicateOf ? ' · já lançado' : ''}
                      </Text>
                    </View>
                    <Text style={{ fontSize: 14, fontWeight: '700', color: item.kind === 'refund' ? '#22C55E' : colors.foreground }}>
                      {item.kind === 'refund' ? '− ' : ''}{brl(item.amountCents)}
                    </Text>
                  </View>
                </Pressable>
              );
            })
          )}
          <ErrorText message={error} />
          <PrimaryButton
            label={selected.size === 1 ? 'Importar 1 lançamento' : `Importar ${selected.size} lançamentos`}
            onPress={confirm}
            loading={card.importing}
            disabled={selected.size === 0}
          />
        </>
      )}
    </SheetModal>
  );
}

function SummaryLine({ label, value, color }: { label: string; value: string; color?: string }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      <Text style={{ fontSize: 13, color: colors.muted }}>{label}</Text>
      <Text style={{ fontSize: 13, fontWeight: '700', color: color ?? colors.foreground }}>{value}</Text>
    </View>
  );
}

// ─── Painel da fatura ─────────────────────────────────────────────────────────

/**
 * Resumo da fatura do cartão na competência: status, datas, pagamentos,
 * estornos/créditos, próximas faturas e as ações (pagar, estorno, importar).
 */
export function CardInvoicePanel({ bankId, competence, card, accounts, showToast, onConfigureCycle }: {
  bankId: number;
  competence: string;
  card: CardActions;
  accounts: Account[];
  showToast: ShowToast;
  onConfigureCycle: () => void;
}) {
  const colors = useColors();
  const [modal, setModal] = useState<'pay' | 'credit' | 'import' | null>(null);
  // Excluir pede dois toques (o Alert com botões não funciona na web)
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const invoice = card.invoice;
  const upcoming = useMemo(() => card.upcoming.filter((i) => i.competence > competence), [card.upcoming, competence]);

  if (!invoice) {
    return card.loading ? (
      <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={colors.tint} /></View>
    ) : null;
  }

  const status = INVOICE_STATUS[invoice.status];
  const remove = async (key: string, action: () => Promise<unknown>, done: string) => {
    if (confirmDelete !== key) {
      setConfirmDelete(key);
      return;
    }
    setConfirmDelete(null);
    try {
      await action();
      showToast(done, 'info');
    } catch (e) {
      showToast(errorMessage(e, 'Não foi possível excluir.'), 'error');
    }
  };

  return (
    <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 12 }}>
      <View style={{ backgroundColor: colors.surface, borderRadius: 18, padding: 16, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <View style={{ paddingHorizontal: 10, paddingVertical: 4, borderRadius: 12, backgroundColor: status.color + '20' }}>
            <Text style={{ fontSize: 12, fontWeight: '700', color: status.color }}>{status.label}</Text>
          </View>
          <Text style={{ flex: 1, fontSize: 12, color: colors.muted }}>
            {invoice.dueDate ? `Fecha ${dayMonth(invoice.closingDate)} · vence ${dayMonth(invoice.dueDate)}` : 'Fechamento e vencimento não definidos'}
          </Text>
          {!invoice.dueDate && (
            <Pressable onPress={onConfigureCycle} hitSlop={8}>
              <Text style={{ fontSize: 12, fontWeight: '700', color: colors.tint }}>Definir</Text>
            </Pressable>
          )}
        </View>
        <SummaryLine label="Compras" value={brl(invoice.purchasesCents)} />
        {invoice.creditsCents !== 0 && <SummaryLine label="Estornos, créditos e ajustes" value={brl(invoice.creditsCents)} color="#22C55E" />}
        {invoice.paidCents > 0 && <SummaryLine label="Pago" value={brl(invoice.paidCents)} color="#22C55E" />}
        <SummaryLine label="Restante" value={brl(invoice.remainingCents)} color={invoice.remainingCents > 0 ? '#EF4444' : '#22C55E'} />
        <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
          <ActionButton icon="payments" label="Pagar fatura" color="#10B981" onPress={() => setModal('pay')} disabled={invoice.remainingCents <= 0} />
          <ActionButton icon="undo" label="Estorno/crédito" color="#8B5CF6" onPress={() => setModal('credit')} />
          <ActionButton icon="picture-as-pdf" label="Importar PDF" color="#EF4444" onPress={() => setModal('import')} />
        </View>
      </View>

      {invoice.credits.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>Estornos e créditos</Text>
          {invoice.credits.map((c) => {
            const key = `credit-${c.id}`;
            return (
              <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: 14, padding: 12 }}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }} numberOfLines={1}>{c.description}</Text>
                  <Text style={{ fontSize: 11, color: colors.muted }}>{CREDIT_KINDS.find((k) => k.key === c.kind)?.label ?? c.kind}</Text>
                </View>
                <Text style={{ fontSize: 14, fontWeight: '700', color: c.amountCents < 0 ? '#22C55E' : '#EF4444' }}>{brl(c.amountCents)}</Text>
                <Pressable onPress={() => remove(key, () => card.deleteCredit({ creditId: c.id }), 'Lançamento excluído')} hitSlop={8}>
                  {confirmDelete === key
                    ? <Text style={{ fontSize: 12, fontWeight: '700', color: '#EF4444' }}>Confirmar</Text>
                    : <MaterialIcons name="delete-outline" size={20} color={colors.muted} />}
                </Pressable>
              </View>
            );
          })}
        </View>
      )}

      {invoice.payments.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>Pagamentos</Text>
          {invoice.payments.map((p) => {
            const key = `payment-${p.id}`;
            return (
              <View key={p.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: colors.surface, borderRadius: 14, padding: 12 }}>
                <MaterialIcons name="check-circle" size={20} color="#22C55E" />
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: '600', color: colors.foreground }}>{dayMonth(p.paidAt)}</Text>
                  <Text style={{ fontSize: 11, color: colors.muted }}>{p.paymentBankName ?? 'Pago por fora'}</Text>
                </View>
                <Text style={{ fontSize: 14, fontWeight: '700', color: colors.foreground }}>{brl(p.amountCents)}</Text>
                <Pressable onPress={() => remove(key, () => card.deletePayment({ paymentId: p.id }), 'Pagamento desfeito')} hitSlop={8}>
                  {confirmDelete === key
                    ? <Text style={{ fontSize: 12, fontWeight: '700', color: '#EF4444' }}>Desfazer</Text>
                    : <MaterialIcons name="delete-outline" size={20} color={colors.muted} />}
                </Pressable>
              </View>
            );
          })}
        </View>
      )}

      {upcoming.length > 0 && (
        <View style={{ gap: 6 }}>
          <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }}>Próximas faturas</Text>
          <View style={{ backgroundColor: colors.surface, borderRadius: 14, paddingHorizontal: 12 }}>
            {upcoming.map((u, i) => (
              <View key={u.competence} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 10, borderTopWidth: i === 0 ? 0 : 1, borderTopColor: colors.border }}>
                <Text style={{ flex: 1, fontSize: 13, fontWeight: '600', color: colors.foreground, textTransform: 'capitalize' }}>{monthLabel(u.competence)}</Text>
                <View style={{ alignItems: 'flex-end' }}>
                  <Text style={{ fontSize: 14, fontWeight: '700', color: colors.foreground }}>{brl(u.totalCents + u.forecastCents)}</Text>
                  {u.forecastCents > 0 && (
                    <Text style={{ fontSize: 10, color: colors.muted }}>inclui {brl(u.forecastCents)} previsto</Text>
                  )}
                </View>
              </View>
            ))}
          </View>
        </View>
      )}

      {modal === 'pay' && (
        <PayInvoiceModal visible onClose={() => setModal(null)} invoice={invoice} accounts={accounts} card={card} showToast={showToast} />
      )}
      {modal === 'credit' && <CreditModal visible onClose={() => setModal(null)} invoice={invoice} card={card} showToast={showToast} />}
      {modal === 'import' && (
        <ImportModal visible onClose={() => setModal(null)} bankId={bankId} competence={competence} card={card} showToast={showToast} />
      )}
    </View>
  );
}
