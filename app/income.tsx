import { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useRouter } from 'expo-router';
import { ScreenContainer } from '@/components/screen-container';
import { Toast, useToast } from '@/components/toast';
import { useColors } from '@/hooks/use-colors';
import { useIncome } from '@/hooks/use-income';
import { trpc } from '@/lib/trpc';
import { addMonths, clampDay } from '@/shared/competence';
import { formatBRL, fromCents, parseBRL, toCents, toMoneyInput } from '@/shared/money';

// ─── Helpers ─────────────────────────────────────────────────────────────────

type IconName = React.ComponentProps<typeof MaterialIcons>['name'];

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const MONTHS_LONG = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const monthShort = (c: string) => `${MONTHS[parseInt(c.slice(5, 7), 10) - 1]}/${c.slice(0, 4)}`;
const monthLong = (c: string) => `${MONTHS_LONG[parseInt(c.slice(5, 7), 10) - 1]} de ${c.slice(0, 4)}`;
const dateBR = (iso: string | null | undefined) => (iso ? `${iso.slice(8, 10)}/${iso.slice(5, 7)}` : '');
const brl = (cents: number) => formatBRL(fromCents(cents));
/** Texto do usuário → centavos; vazio = 0; inválido = null. Aceita "1.500,50". */
const readCents = (text: string): number | null => {
  if (!text.trim()) return 0;
  const v = parseBRL(text);
  return v == null ? null : toCents(v);
};
const centsInput = (cents: number | null | undefined) => toMoneyInput(cents == null ? null : fromCents(cents));
const readDay = (text: string): number | null | undefined => {
  if (!text.trim()) return null;
  const n = parseInt(text, 10);
  return Number.isInteger(n) && n >= 1 && n <= 31 ? n : undefined;
};

const NATURES = [
  { key: 'consignado', label: 'Consignado' },
  { key: 'inss', label: 'INSS' },
  { key: 'ir', label: 'IR' },
  { key: 'plano', label: 'Plano de saúde' },
  { key: 'outro', label: 'Outro' },
] as const;
type Nature = (typeof NATURES)[number]['key'];
const natureLabel = (n: string) => NATURES.find((x) => x.key === n)?.label ?? n;

const STATUSES = [
  { key: 'active', label: 'Ativo' },
  { key: 'paused', label: 'Pausado' },
  { key: 'ended', label: 'Encerrado' },
] as const;
type DeductionStatus = (typeof STATUSES)[number]['key'];

const STATUS_STYLE: Record<string, { label: string; color: string }> = {
  efetivo: { label: 'Recebida', color: '#22C55E' },
  confirmado: { label: 'Confirmada', color: '#0a7ea4' },
  previsto: { label: 'Prevista', color: '#6366F1' },
  estimado: { label: 'Estimada', color: '#F59E0B' },
};

// ─── Small UI pieces (mesmo visual de Configurações) ─────────────────────────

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

function Separator() {
  const colors = useColors();
  return <View style={{ height: 1, backgroundColor: colors.border, marginLeft: 56 }} />;
}

function IconBox({ icon, color }: { icon: IconName; color: string }) {
  return (
    <View style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: color + '20', alignItems: 'center', justifyContent: 'center', marginRight: 12 }}>
      <MaterialIcons name={icon} size={17} color={color} />
    </View>
  );
}

function ValueRow({ icon, color, label, hint, value, strong }: { icon: IconName; color: string; label: string; hint?: string; value: string; strong?: boolean }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 16, minHeight: 52 }}>
      <IconBox icon={icon} color={color} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, color: colors.foreground }}>{label}</Text>
        {!!hint && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{hint}</Text>}
      </View>
      <Text style={{ fontSize: strong ? 17 : 15, fontWeight: strong ? '800' : '600', color: strong ? '#22C55E' : colors.foreground }}>{value}</Text>
    </View>
  );
}

function InputRow({ icon, color, label, hint, value, onChangeText, placeholder, keyboardType = 'decimal-pad' }: {
  icon: IconName; color: string; label: string; hint?: string; value: string; onChangeText: (v: string) => void; placeholder?: string; keyboardType?: 'decimal-pad' | 'number-pad';
}) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 16, minHeight: 56 }}>
      <IconBox icon={icon} color={color} />
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 15, color: colors.foreground }}>{label}</Text>
        {!!hint && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{hint}</Text>}
      </View>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        keyboardType={keyboardType}
        placeholder={placeholder ?? '0,00'}
        placeholderTextColor={colors.muted}
        style={{ fontSize: 15, color: colors.foreground, textAlign: 'right', minWidth: 90 }}
      />
    </View>
  );
}

function Chips<T extends string>({ options, value, onChange, color }: { options: readonly { key: T; label: string }[]; value: T | null; onChange: (v: T) => void; color?: string }) {
  const colors = useColors();
  const tint = color ?? colors.tint;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
      {options.map((o) => {
        const active = o.key === value;
        return (
          <Pressable key={o.key} onPress={() => onChange(o.key)} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
            <View style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1.5, borderColor: active ? tint : colors.border, backgroundColor: active ? tint + '18' : 'transparent' }}>
              <Text style={{ fontSize: 13, fontWeight: active ? '700' : '500', color: active ? tint : colors.muted }}>{o.label}</Text>
            </View>
          </Pressable>
        );
      })}
    </View>
  );
}

function MonthStepper({ value, onChange, min }: { value: string; onChange: (v: string) => void; min?: string }) {
  const colors = useColors();
  const canBack = !min || value > min;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, backgroundColor: colors.surface }}>
      <Pressable onPress={() => canBack && onChange(addMonths(value, -1))} style={{ padding: 8, opacity: canBack ? 1 : 0.3 }}>
        <MaterialIcons name="chevron-left" size={22} color={colors.muted} />
      </Pressable>
      <Text style={{ flex: 1, textAlign: 'center', fontSize: 15, fontWeight: '700', color: colors.foreground }}>{monthShort(value)}</Text>
      <Pressable onPress={() => onChange(addMonths(value, 1))} style={{ padding: 8 }}>
        <MaterialIcons name="chevron-right" size={22} color={colors.muted} />
      </Pressable>
    </View>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted }}>{label}</Text>
      {children}
    </View>
  );
}

function BoxInput(props: React.ComponentProps<typeof TextInput>) {
  const colors = useColors();
  return (
    <TextInput
      placeholderTextColor={colors.muted}
      {...props}
      style={{ borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, fontSize: 15, color: colors.foreground, backgroundColor: colors.surface }}
    />
  );
}

function SwitchRow({ label, hint, value, onValueChange }: { label: string; hint?: string; value: boolean; onValueChange: (v: boolean) => void }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ fontSize: 14, color: colors.foreground }}>{label}</Text>
        {!!hint && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>{hint}</Text>}
      </View>
      <Switch value={value} onValueChange={onValueChange} trackColor={{ false: colors.border, true: colors.tint }} thumbColor="#fff" />
    </View>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const colors = useColors();
  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={{ flex: 1 }}>
        <Pressable style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', padding: 16 }} onPress={onClose}>
          <Pressable onPress={() => {}} style={{ backgroundColor: colors.background, borderRadius: 20, maxHeight: '90%', width: '100%', maxWidth: 520, alignSelf: 'center' }}>
            <ScrollView contentContainerStyle={{ padding: 20, gap: 14 }} keyboardShouldPersistTaps="handled">
              <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                <Text style={{ flex: 1, fontSize: 17, fontWeight: '700', color: colors.foreground }}>{title}</Text>
                <Pressable onPress={onClose} style={{ padding: 4 }}>
                  <MaterialIcons name="close" size={22} color={colors.muted} />
                </Pressable>
              </View>
              {children}
            </ScrollView>
          </Pressable>
        </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function SheetActions({ saving, onSave, onDelete, deleteLabel, error }: { saving: boolean; onSave: () => void; onDelete?: () => void; deleteLabel?: string; error?: string | null }) {
  const colors = useColors();
  // Confirmação em dois toques: Alert com botões não funciona na web
  const [confirming, setConfirming] = useState(false);
  return (
    <>
    {!!error && <Text style={{ fontSize: 13, fontWeight: '600', color: '#EF4444' }}>{error}</Text>}
    <View style={{ flexDirection: 'row', gap: 10, marginTop: 4 }}>
      {onDelete && (
        <Pressable
          onPress={() => (confirming ? onDelete() : setConfirming(true))}
          disabled={saving}
          style={({ pressed }) => [{ flex: 1, opacity: pressed ? 0.7 : 1, borderRadius: 12, paddingVertical: 13, alignItems: 'center', borderWidth: 1.5, borderColor: '#EF4444', backgroundColor: confirming ? '#EF4444' : 'transparent' }]}
        >
          <Text style={{ fontSize: 14, fontWeight: '700', color: confirming ? '#fff' : '#EF4444' }}>
            {confirming ? 'Confirmar exclusão' : deleteLabel ?? 'Excluir'}
          </Text>
        </Pressable>
      )}
      <Pressable
        onPress={onSave}
        disabled={saving}
        style={({ pressed }) => [{ flex: 1, opacity: pressed || saving ? 0.7 : 1, borderRadius: 12, paddingVertical: 13, alignItems: 'center', backgroundColor: colors.tint }]}
      >
        {saving ? <ActivityIndicator size="small" color="#fff" /> : <Text style={{ fontSize: 14, fontWeight: '700', color: '#fff' }}>Salvar</Text>}
      </Pressable>
    </View>
    </>
  );
}

// ─── Types vindos do servidor ────────────────────────────────────────────────

type IncomeApi = ReturnType<typeof useIncome>;
type DeductionItem = IncomeApi['deductions'][number];
type RevenueItem = IncomeApi['revenues'][number];
type Occurrence = NonNullable<IncomeApi['summary']>['revenues'][number];
type BankOption = { id: number; name: string };

/**
 * Conta escolhida que ainda pode receber valores. Uma conta excluída ou que
 * virou cartão de crédito sai da lista e passa a ser "Nenhuma" ao salvar
 * (senão o servidor recusa). Com a lista ainda carregando, mantém o valor.
 */
const validBankId = (banks: BankOption[] | null, id: number | null) =>
  banks && id != null && !banks.some((b) => b.id === id) ? null : id;

function BankChips({ banks, value, onChange }: { banks: BankOption[]; value: number | null; onChange: (id: number | null) => void }) {
  const options = [{ key: 'none', label: 'Nenhuma' }, ...banks.map((b) => ({ key: String(b.id), label: b.name }))];
  return <Chips options={options} value={value == null ? 'none' : String(value)} onChange={(k) => onChange(k === 'none' ? null : parseInt(k, 10))} />;
}

// ─── Modal: desconto em folha ────────────────────────────────────────────────

function DeductionSheet({ deduction, month, onClose, api, onDone }: {
  deduction: DeductionItem | null; month: string; onClose: () => void; api: IncomeApi; onDone: (msg: string) => void;
}) {
  const colors = useColors();
  const [description, setDescription] = useState(deduction?.description ?? '');
  const [nature, setNature] = useState<Nature>((deduction?.nature as Nature) ?? 'consignado');
  const [amount, setAmount] = useState(centsInput(deduction?.amountCents));
  const [startMonth, setStartMonth] = useState(deduction?.startMonth ?? month);
  const [endMode, setEndMode] = useState<'none' | 'month' | 'installments'>(
    deduction?.installmentTotal ? 'installments' : deduction?.endMonth ? 'month' : 'none',
  );
  const [endMonth, setEndMonth] = useState(deduction?.endMonth ?? month);
  const [installments, setInstallments] = useState(deduction?.installmentTotal ? String(deduction.installmentTotal) : '');
  const [status, setStatus] = useState<DeductionStatus>((deduction?.status as DeductionStatus) ?? 'active');
  const [error, setError] = useState<string | null>(null);

  const saving = api.upsertDeduction.isPending || api.deleteDeduction.isPending;

  const save = async () => {
    const amountCents = readCents(amount);
    if (!description.trim()) return setError('Informe a descrição do desconto.');
    if (amountCents == null || amountCents <= 0) return setError('Informe um valor válido, como 350,00.');
    const total = parseInt(installments, 10);
    if (endMode === 'installments' && !(total >= 1)) return setError('Informe o número de parcelas.');
    try {
      await api.upsertDeduction.mutateAsync({
        id: deduction?.id,
        description: description.trim(),
        nature,
        amountCents,
        startMonth,
        endMonth: endMode === 'month' ? endMonth : null,
        installmentTotal: endMode === 'installments' ? total : null,
        status,
      });
      onClose();
      onDone('Desconto salvo!');
    } catch (e: any) {
      setError(e?.message ?? 'Não foi possível salvar o desconto.');
    }
  };

  const remove = async () => {
    if (!deduction) return;
    try {
      await api.deleteDeduction.mutateAsync({ id: deduction.id });
      onClose();
      onDone('Desconto excluído.');
    } catch (e: any) {
      setError(e?.message ?? 'Não foi possível excluir.');
    }
  };

  return (
    <Sheet title={deduction ? 'Editar desconto em folha' : 'Novo desconto em folha'} onClose={onClose}>
      <Text style={{ fontSize: 12, color: colors.muted }}>
        Descontos em folha reduzem o salário líquido. Eles não entram como despesa.
      </Text>
      <Field label="Descrição">
        <BoxInput value={description} onChangeText={setDescription} placeholder="Ex.: Empréstimo consignado" maxLength={100} />
      </Field>
      <Field label="Natureza">
        <Chips options={NATURES} value={nature} onChange={setNature} />
      </Field>
      <Field label="Valor mensal (R$)">
        <BoxInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0,00" />
      </Field>
      <Field label="Início">
        <MonthStepper value={startMonth} onChange={setStartMonth} />
      </Field>
      <Field label="Término">
        <Chips
          options={[{ key: 'none', label: 'Sem data' }, { key: 'month', label: 'Mês final' }, { key: 'installments', label: 'Nº de parcelas' }] as const}
          value={endMode}
          onChange={setEndMode}
        />
      </Field>
      {endMode === 'month' && <MonthStepper value={endMonth < startMonth ? startMonth : endMonth} onChange={setEndMonth} min={startMonth} />}
      {endMode === 'installments' && (
        <BoxInput value={installments} onChangeText={setInstallments} keyboardType="number-pad" placeholder="Ex.: 48" maxLength={3} />
      )}
      {endMode === 'none' && nature === 'consignado' && (
        <Text style={{ fontSize: 12, color: '#F59E0B' }}>
          Sem data final, o consignado continua nas projeções com a indicação “término pendente”.
        </Text>
      )}
      <Field label="Situação">
        <Chips options={STATUSES} value={status} onChange={setStatus} />
      </Field>
      <SheetActions saving={saving} onSave={save} onDelete={deduction ? remove : undefined} error={error} />
    </Sheet>
  );
}

// ─── Modal: receita ──────────────────────────────────────────────────────────

function RevenueSheet({ revenue, recurring, month, banks, banksReady, onClose, api, onDone }: {
  revenue: RevenueItem | null; recurring: boolean; month: string; banks: BankOption[]; banksReady: boolean; onClose: () => void; api: IncomeApi; onDone: (msg: string) => void;
}) {
  const colors = useColors();
  const initialDay = recurring ? revenue?.dayOfMonth : revenue?.expectedDate ? parseInt(revenue.expectedDate.slice(8, 10), 10) : null;
  const [description, setDescription] = useState(revenue?.description ?? '');
  const [kind, setKind] = useState<'extra' | 'extraordinary'>(revenue?.kind === 'extraordinary' ? 'extraordinary' : 'extra');
  const [amount, setAmount] = useState(centsInput(revenue?.amountCents));
  const [bankId, setBankId] = useState<number | null>(revenue?.bankId ?? null);
  const [isEstimate, setIsEstimate] = useState(revenue?.isEstimate ?? false);
  const [isRestricted, setIsRestricted] = useState(revenue?.isRestricted ?? false);
  const [competence, setCompetence] = useState(revenue?.competence ?? month);
  const [startMonth, setStartMonth] = useState(revenue?.startMonth ?? month);
  const [hasEnd, setHasEnd] = useState(!!revenue?.endMonth);
  const [endMonth, setEndMonth] = useState(revenue?.endMonth ?? month);
  const [day, setDay] = useState(initialDay ? String(initialDay) : '');
  const [error, setError] = useState<string | null>(null);

  const saving = api.upsertRevenue.isPending || api.deleteRevenue.isPending;

  const save = async () => {
    const amountCents = readCents(amount);
    const dayNum = readDay(day);
    if (!description.trim()) return setError('Informe a descrição da receita.');
    if (amountCents == null || amountCents <= 0) return setError('Informe um valor válido, como 1.500,00.');
    if (dayNum === undefined) return setError('O dia deve estar entre 1 e 31.');
    const common = { id: revenue?.id, description: description.trim(), amountCents, bankId: validBankId(banksReady ? banks : null, bankId), isEstimate, isRestricted };
    try {
      await api.upsertRevenue.mutateAsync(
        recurring
          ? { ...common, kind: 'recurring', startMonth, endMonth: hasEnd ? endMonth : null, dayOfMonth: dayNum }
          : { ...common, kind, competence, expectedDate: dayNum ? clampDay(competence, dayNum) : null },
      );
      onClose();
      onDone('Receita salva!');
    } catch (e: any) {
      setError(e?.message ?? 'Não foi possível salvar a receita.');
    }
  };

  const remove = async () => {
    if (!revenue) return;
    try {
      await api.deleteRevenue.mutateAsync({ id: revenue.id });
      onClose();
      onDone('Receita excluída.');
    } catch (e: any) {
      setError(e?.message ?? 'Não foi possível excluir.');
    }
  };

  return (
    <Sheet title={`${revenue ? 'Editar' : 'Nova'} receita ${recurring ? 'recorrente' : 'extra'}`} onClose={onClose}>
      <Field label="Descrição">
        <BoxInput value={description} onChangeText={setDescription} placeholder={recurring ? 'Ex.: Aluguel recebido' : 'Ex.: Freela, 13º salário'} maxLength={120} />
      </Field>
      {!recurring && (
        <Field label="Tipo">
          <Chips options={[{ key: 'extra', label: 'Extra' }, { key: 'extraordinary', label: 'Extraordinária' }] as const} value={kind} onChange={setKind} />
          <Text style={{ fontSize: 11, color: colors.muted }}>
            {kind === 'extra' ? 'Renda eventual esperada (freela, 13º, comissão).' : 'Não recorrente e incomum (restituição, venda de um bem). Fica fora das médias.'}
          </Text>
        </Field>
      )}
      <Field label={recurring ? 'Valor mensal (R$)' : 'Valor previsto (R$)'}>
        <BoxInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0,00" />
      </Field>
      {recurring ? (
        <>
          <Field label="Início">
            <MonthStepper value={startMonth} onChange={setStartMonth} />
          </Field>
          <SwitchRow label="Tem mês final" value={hasEnd} onValueChange={setHasEnd} />
          {hasEnd && <MonthStepper value={endMonth < startMonth ? startMonth : endMonth} onChange={setEndMonth} min={startMonth} />}
          <Field label="Dia previsto (opcional)">
            <BoxInput value={day} onChangeText={setDay} keyboardType="number-pad" placeholder="Ex.: 10" maxLength={2} />
          </Field>
        </>
      ) : (
        <>
          <Field label="Mês">
            <MonthStepper value={competence} onChange={setCompetence} />
          </Field>
          <Field label="Dia previsto (opcional)">
            <BoxInput value={day} onChangeText={setDay} keyboardType="number-pad" placeholder="Ex.: 20" maxLength={2} />
          </Field>
        </>
      )}
      <Field label="Conta de destino (opcional)">
        <BankChips banks={banks} value={bankId} onChange={setBankId} />
      </Field>
      <SwitchRow label="Valor aproximado" hint="Marca a receita como estimada" value={isEstimate} onValueChange={setIsEstimate} />
      <SwitchRow label="Benefício restrito" hint="Ex.: vale-alimentação. Não entra no saldo bancário" value={isRestricted} onValueChange={setIsRestricted} />
      <SheetActions
        saving={saving}
        onSave={save}
        onDelete={revenue ? remove : undefined}
        deleteLabel={revenue && (revenue.receivedDate || revenue.receipts.length > 0) ? 'Excluir (estorna saldo)' : undefined}
        error={error}
      />
    </Sheet>
  );
}

// ─── Modal: marcar como recebida ─────────────────────────────────────────────

function ReceiveSheet({ occurrence, bankName, onClose, api, onDone }: {
  occurrence: Occurrence; bankName: string | null; onClose: () => void; api: IncomeApi; onDone: (msg: string) => void;
}) {
  const colors = useColors();
  const today = localToday();
  const [amount, setAmount] = useState(centsInput(occurrence.expectedCents));
  const [day, setDay] = useState(
    today.startsWith(occurrence.competence) ? today.slice(8, 10) : occurrence.expectedDate?.slice(8, 10) ?? '1',
  );
  const [adjust, setAdjust] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const canAdjust = !!bankName && !occurrence.isRestricted;

  const save = async () => {
    const amountCents = readCents(amount);
    const dayNum = readDay(day);
    if (amountCents == null || amountCents <= 0) return setError('Informe o valor recebido.');
    if (!dayNum) return setError('Informe o dia do recebimento (1 a 31).');
    try {
      const res = await api.markReceived.mutateAsync({
        revenueId: occurrence.revenueId,
        competence: occurrence.kind === 'recurring' ? occurrence.competence : undefined,
        receivedDate: clampDay(occurrence.competence, dayNum),
        amountCents,
        adjustBalance: canAdjust && adjust,
      });
      onClose();
      onDone(res.balanceApplied ? `Recebida! Saldo de ${bankName} atualizado.` : 'Receita marcada como recebida.');
    } catch (e: any) {
      setError(e?.message ?? 'Não foi possível marcar como recebida.');
    }
  };

  return (
    <Sheet title="Marcar como recebida" onClose={onClose}>
      <Text style={{ fontSize: 14, color: colors.foreground, fontWeight: '600' }}>
        {occurrence.description} · {monthShort(occurrence.competence)}
      </Text>
      <Field label="Valor recebido (R$)">
        <BoxInput value={amount} onChangeText={setAmount} keyboardType="decimal-pad" placeholder="0,00" />
      </Field>
      <Field label={`Dia do recebimento (${monthShort(occurrence.competence)})`}>
        <BoxInput value={day} onChangeText={setDay} keyboardType="number-pad" maxLength={2} />
      </Field>
      {canAdjust ? (
        <SwitchRow label={`Somar ao saldo de ${bankName}`} hint="Desfazer o recebimento estorna o valor" value={adjust} onValueChange={setAdjust} />
      ) : (
        <Text style={{ fontSize: 12, color: colors.muted }}>
          {occurrence.isRestricted ? 'Benefício restrito: não altera o saldo bancário.' : 'Sem conta de destino: o saldo das contas não é alterado.'}
        </Text>
      )}
      <SheetActions saving={api.markReceived.isPending} onSave={save} error={error} />
    </Sheet>
  );
}

// ─── Card: salário e benefícios ──────────────────────────────────────────────

function SalaryCard({ profile, banks, banksReady, api, showToast }: {
  profile: IncomeApi['profile']; banks: BankOption[]; banksReady: boolean; api: IncomeApi; showToast: (msg: string, type?: 'error') => void;
}) {
  const colors = useColors();
  const initialMode = profile?.salaryMode === 'gross' ? 'gross' : 'net';
  const [mode, setMode] = useState<'net' | 'gross'>(initialMode);
  const [salaryText, setSalaryText] = useState(
    toMoneyInput(parseFloat((initialMode === 'gross' ? profile?.grossSalary : profile?.salary) ?? '0')),
  );
  const [valeText, setValeText] = useState(toMoneyInput(parseFloat(profile?.vale ?? '0')));
  const [otherText, setOtherText] = useState(toMoneyInput(parseFloat(profile?.other ?? '0')));
  const [salaryDay, setSalaryDay] = useState(profile?.salaryDay ? String(profile.salaryDay) : '');
  const [benefitDay, setBenefitDay] = useState(profile?.benefitDay ? String(profile.benefitDay) : '');
  const [salaryBankId, setSalaryBankId] = useState<number | null>(profile?.salaryBankId ?? null);

  const saveProfile = async () => {
    const salaryCents = readCents(salaryText);
    const valeCents = readCents(valeText);
    const otherCents = readCents(otherText);
    const sDay = readDay(salaryDay);
    const bDay = readDay(benefitDay);
    if (salaryCents == null || valeCents == null || otherCents == null || salaryCents < 0 || valeCents < 0 || otherCents < 0) {
      return showToast('Verifique os valores. Use o formato 1.500,00.', 'error');
    }
    if (sDay === undefined || bDay === undefined) return showToast('Os dias devem estar entre 1 e 31.', 'error');
    if (mode === 'gross' && salaryCents === 0) return showToast('Informe o salário bruto.', 'error');
    try {
      await api.updateProfile.mutateAsync({
        salaryMode: mode,
        ...(mode === 'gross' ? { grossSalaryCents: salaryCents } : { netCents: salaryCents }),
        valeCents,
        otherCents,
        salaryDay: sDay,
        benefitDay: bDay,
        salaryBankId: validBankId(banksReady ? banks : null, salaryBankId),
      });
      showToast('Renda salva!');
    } catch (e: any) {
      showToast(e?.message ?? 'Não foi possível salvar a renda.', 'error');
    }
  };

  return (
    <>
    <SectionLabel label="Salário e benefícios" />
    <Card>
      <View style={{ padding: 16, paddingBottom: 4 }}>
        <Chips
          options={[{ key: 'net', label: 'Informar líquido' }, { key: 'gross', label: 'Informar bruto' }] as const}
          value={mode}
          onChange={(m) => {
            setMode(m);
            setSalaryText(toMoneyInput(parseFloat((m === 'gross' ? profile?.grossSalary : profile?.salary) ?? '0')));
          }}
          color="#22C55E"
        />
        <Text style={{ fontSize: 11, color: colors.muted, marginTop: 8 }}>
          {mode === 'gross'
            ? 'O líquido é calculado: bruto menos os descontos em folha ativos no mês.'
            : 'Valor que cai na conta. Descontos novos ou encerrados ajustam o líquido nos meses seguintes.'}
        </Text>
      </View>
      <InputRow icon="payments" color="#22C55E" label={mode === 'gross' ? 'Salário bruto' : 'Salário líquido'} value={salaryText} onChangeText={setSalaryText} />
      <Separator />
      <InputRow icon="event" color="#6366F1" label="Dia do pagamento" value={salaryDay} onChangeText={setSalaryDay} placeholder="Ex.: 5" keyboardType="number-pad" />
      {banks.length > 0 && (
        <>
          <Separator />
          <View style={{ paddingVertical: 12, paddingHorizontal: 16, gap: 8 }}>
            <Text style={{ fontSize: 15, color: colors.foreground }}>Conta onde cai o salário</Text>
            <BankChips banks={banks} value={salaryBankId} onChange={setSalaryBankId} />
          </View>
        </>
      )}
      <Separator />
      <InputRow icon="restaurant" color="#0a7ea4" label="Benefício (VA/VR)" hint="Não entra no saldo" value={valeText} onChangeText={setValeText} />
      <Separator />
      <InputRow icon="event" color="#0a7ea4" label="Dia do benefício" value={benefitDay} onChangeText={setBenefitDay} placeholder="Ex.: 1" keyboardType="number-pad" />
      <Separator />
      <InputRow icon="add-circle-outline" color="#F59E0B" label="Outras rendas fixas" value={otherText} onChangeText={setOtherText} />
      <View style={{ padding: 16 }}>
        <TouchableOpacity onPress={saveProfile} activeOpacity={0.85} disabled={api.updateProfile.isPending}>
          <View style={{ backgroundColor: colors.tint, borderRadius: 14, paddingVertical: 14, alignItems: 'center', flexDirection: 'row', justifyContent: 'center', gap: 8, opacity: api.updateProfile.isPending ? 0.7 : 1 }}>
            {api.updateProfile.isPending ? <ActivityIndicator size="small" color="#fff" /> : <MaterialIcons name="check" size={20} color="#fff" />}
            <Text style={{ color: '#fff', fontSize: 15, fontWeight: '700' }}>Salvar salário</Text>
          </View>
        </TouchableOpacity>
      </View>
    </Card>
    </>
  );
}

// ─── Screen ──────────────────────────────────────────────────────────────────

export default function IncomeScreen() {
  const router = useRouter();
  const colors = useColors();
  const { toast, show: showToast } = useToast();
  const [month, setMonth] = useState(() => localToday().slice(0, 7));
  const api = useIncome(month);
  const { profile, summary, deductions, revenues } = api;
  const banksQuery = trpc.bank.getAll.useQuery();
  const depositBanks: BankOption[] = useMemo(() => (banksQuery.data ?? []).filter((b) => !b.isCredit), [banksQuery.data]);
  const bankName = (id: number | null | undefined) => depositBanks.find((b) => b.id === id)?.name ?? null;

  // ─── Modais ─────────────────────────────────────────────────────────────
  const [deductionSheet, setDeductionSheet] = useState<{ item: DeductionItem | null } | null>(null);
  const [revenueTab, setRevenueTab] = useState<'recurring' | 'extra'>('recurring');
  const [revenueSheet, setRevenueSheet] = useState<{ item: RevenueItem | null } | null>(null);
  const [receiving, setReceiving] = useState<Occurrence | null>(null);

  const occurrences = (summary?.revenues ?? []).filter((o) => (revenueTab === 'recurring' ? o.kind === 'recurring' : o.kind !== 'recurring'));
  const revenueById = (id: number) => revenues.find((r) => r.id === id) ?? null;

  const undoReceipt = async (o: Occurrence) => {
    try {
      await api.unmarkReceived.mutateAsync({ revenueId: o.revenueId, competence: o.kind === 'recurring' ? o.competence : undefined });
      showToast(o.balanceApplied ? 'Recebimento desfeito e saldo estornado.' : 'Recebimento desfeito.');
    } catch (e: any) {
      showToast(e?.message ?? 'Não foi possível desfazer.', 'error');
    }
  };

  const pendingInMonth = new Set(summary?.endPendingDeductionIds ?? []);

  return (
    <ScreenContainer>
      {/* Header */}
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 8 }}>
        <Pressable onPress={() => router.back()} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 4 }]}>
          <MaterialIcons name="arrow-back" size={24} color={colors.foreground} />
        </Pressable>
        <Text style={{ flex: 1, fontSize: 22, fontWeight: '800', color: colors.foreground }}>Renda</Text>
        <Pressable onPress={() => setMonth(addMonths(month, -1))} style={{ padding: 4 }}>
          <MaterialIcons name="chevron-left" size={24} color={colors.muted} />
        </Pressable>
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.foreground }}>{monthShort(month)}</Text>
        <Pressable onPress={() => setMonth(addMonths(month, 1))} style={{ padding: 4 }}>
          <MaterialIcons name="chevron-right" size={24} color={colors.muted} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }} keyboardShouldPersistTaps="handled">
        {/* ── Resumo do mês ── */}
        <SectionLabel label={`Resumo · ${monthLong(month)}`} />
        <Card>
          {api.loading ? (
            <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={colors.tint} /></View>
          ) : api.isError || !summary ? (
            <Text style={{ padding: 16, color: colors.muted }}>Não foi possível carregar a renda.</Text>
          ) : (
            <>
              {summary.salaryMode === 'gross' && (
                <>
                  <ValueRow icon="work-outline" color="#6B7280" label="Salário bruto" value={brl(summary.grossSalaryCents ?? 0)} />
                  <Separator />
                  <ValueRow icon="remove-circle-outline" color="#EF4444" label="Descontos em folha" value={`− ${brl(summary.deductionsCents)}`} />
                  <Separator />
                </>
              )}
              <ValueRow
                icon="payments"
                color="#22C55E"
                label="Salário líquido"
                hint={summary.salaryDate ? `Previsto para ${dateBR(summary.salaryDate)}` : undefined}
                value={brl(summary.netSalaryCents)}
              />
              {summary.otherCents > 0 && (
                <>
                  <Separator />
                  <ValueRow icon="add-circle-outline" color="#F59E0B" label="Outras rendas fixas" value={brl(summary.otherCents)} />
                </>
              )}
              {summary.overrideCents != null && (
                <>
                  <Separator />
                  <ValueRow icon="edit-calendar" color="#8B5CF6" label="Renda específica do mês" hint="Substitui salário e outras rendas" value={brl(summary.overrideCents)} />
                </>
              )}
              {summary.revenuesCents > 0 && (
                <>
                  <Separator />
                  <ValueRow
                    icon="trending-up"
                    color="#0a7ea4"
                    label="Receitas"
                    hint={`Recebidas ${brl(summary.revenuesReceivedCents)} · a receber ${brl(summary.revenuesPendingCents)}`}
                    value={brl(summary.revenuesCents)}
                  />
                </>
              )}
              {summary.freed.length > 0 && (
                <>
                  <Separator />
                  <ValueRow
                    icon="celebration"
                    color="#10B981"
                    label="Valor liberado no mês"
                    hint="Descontos que terminaram no mês anterior"
                    value={`+ ${brl(summary.freed.reduce((s, f) => s + f.amountCents, 0))}`}
                  />
                </>
              )}
              <Separator />
              <ValueRow icon="account-balance" color="#22C55E" label="Total que entra nas contas" value={brl(summary.totalCents)} strong />
              {summary.restrictedBenefitCents > 0 && (
                <>
                  <Separator />
                  <ValueRow icon="restaurant" color="#0a7ea4" label="Benefício" hint="Não entra no saldo bancário" value={brl(summary.restrictedBenefitCents)} />
                </>
              )}
            </>
          )}
        </Card>

        {/* ── Salário ── */}
        {!api.loading && (
          <SalaryCard key={profile ? String(profile.updatedAt) : 'novo'} profile={profile} banks={depositBanks} banksReady={banksQuery.isSuccess} api={api} showToast={showToast} />
        )}

        {/* ── Descontos em folha ── */}
        <SectionLabel label="Descontos em folha" />
        <Card>
          {deductions.length === 0 && (
            <Text style={{ padding: 16, fontSize: 13, color: colors.muted }}>
              Consignados, INSS, IR, plano de saúde. Eles reduzem o líquido e não aparecem como despesa.
            </Text>
          )}
          {deductions.map((d) => {
            const period = d.endMonth ? `${monthShort(d.startMonth)} a ${monthShort(d.endMonth)}` : `desde ${monthShort(d.startMonth)}`;
            return (
              <View key={d.id}>
                <TouchableOpacity onPress={() => setDeductionSheet({ item: d })} activeOpacity={0.7}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 12, paddingHorizontal: 16, opacity: d.status === 'active' ? 1 : 0.6 }}>
                    <IconBox icon={d.nature === 'consignado' ? 'account-balance' : 'remove-circle-outline'} color="#EF4444" />
                    <View style={{ flex: 1 }}>
                      <Text style={{ fontSize: 15, color: colors.foreground }} numberOfLines={1}>{d.description}</Text>
                      <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>
                        {natureLabel(d.nature)} · {period}
                        {d.status === 'paused' ? ' · pausado' : d.status === 'ended' ? ' · encerrado' : ''}
                      </Text>
                      {d.endPending && (
                        <Text style={{ fontSize: 11, fontWeight: '700', color: pendingInMonth.has(d.id) ? '#F59E0B' : colors.muted, marginTop: 2 }}>
                          Término pendente
                        </Text>
                      )}
                    </View>
                    <Text style={{ fontSize: 15, fontWeight: '600', color: '#EF4444' }}>− {brl(d.amountCents)}</Text>
                  </View>
                </TouchableOpacity>
                <Separator />
              </View>
            );
          })}
          <TouchableOpacity onPress={() => setDeductionSheet({ item: null })} activeOpacity={0.7}>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16 }}>
              <IconBox icon="add" color={colors.tint} />
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.tint }}>Adicionar desconto</Text>
            </View>
          </TouchableOpacity>
        </Card>

        {/* ── Receitas ── */}
        <SectionLabel label={`Receitas · ${monthShort(month)}`} />
        <Card>
          <View style={{ padding: 16, paddingBottom: 8 }}>
            <Chips
              options={[{ key: 'recurring', label: 'Recorrentes' }, { key: 'extra', label: 'Extras' }] as const}
              value={revenueTab}
              onChange={setRevenueTab}
            />
          </View>
          {occurrences.length === 0 && (
            <Text style={{ paddingHorizontal: 16, paddingBottom: 12, fontSize: 13, color: colors.muted }}>
              {revenueTab === 'recurring' ? 'Nenhuma receita recorrente neste mês.' : 'Nenhuma receita extra neste mês.'}
            </Text>
          )}
          {occurrences.map((o) => {
            const st = STATUS_STYLE[o.status] ?? STATUS_STYLE.previsto;
            const rev = revenueById(o.revenueId);
            return (
              <View key={`${o.revenueId}-${o.competence}`}>
                <Separator />
                <View style={{ paddingVertical: 12, paddingHorizontal: 16 }}>
                  <TouchableOpacity onPress={() => rev && setRevenueSheet({ item: rev })} activeOpacity={0.7}>
                    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                      <IconBox icon={o.isRestricted ? 'restaurant' : o.kind === 'extraordinary' ? 'star-outline' : 'trending-up'} color={st.color} />
                      <View style={{ flex: 1 }}>
                        <Text style={{ fontSize: 15, color: colors.foreground }} numberOfLines={1}>{o.description}</Text>
                        <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }}>
                          <Text style={{ color: st.color, fontWeight: '700' }}>{st.label}</Text>
                          {o.received && o.receivedDate ? ` em ${dateBR(o.receivedDate)}` : o.expectedDate ? ` · previsto ${dateBR(o.expectedDate)}` : ''}
                          {o.kind === 'extraordinary' ? ' · extraordinária' : ''}
                          {o.isRestricted ? ' · fora do saldo' : ''}
                        </Text>
                      </View>
                      <View style={{ alignItems: 'flex-end' }}>
                        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.foreground }}>{brl(o.amountCents)}</Text>
                        {o.received && o.amountCents !== o.expectedCents && (
                          <Text style={{ fontSize: 11, color: colors.muted }}>previsto {brl(o.expectedCents)}</Text>
                        )}
                      </View>
                    </View>
                  </TouchableOpacity>
                  <View style={{ flexDirection: 'row', justifyContent: 'flex-end', marginTop: 8 }}>
                    {o.received ? (
                      <Pressable onPress={() => undoReceipt(o)} disabled={api.unmarkReceived.isPending} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, paddingVertical: 4, paddingHorizontal: 8 }]}>
                        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.muted }}>Desfazer recebimento</Text>
                      </Pressable>
                    ) : (
                      <Pressable onPress={() => setReceiving(o)} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, paddingVertical: 6, paddingHorizontal: 12, borderRadius: 16, backgroundColor: '#22C55E18' }]}>
                        <Text style={{ fontSize: 13, fontWeight: '700', color: '#22C55E' }}>Marcar como recebida</Text>
                      </Pressable>
                    )}
                  </View>
                </View>
              </View>
            );
          })}
          <Separator />
          <TouchableOpacity onPress={() => setRevenueSheet({ item: null })} activeOpacity={0.7}>
            <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 14, paddingHorizontal: 16 }}>
              <IconBox icon="add" color={colors.tint} />
              <Text style={{ fontSize: 15, fontWeight: '600', color: colors.tint }}>
                {revenueTab === 'recurring' ? 'Adicionar receita recorrente' : 'Adicionar receita extra'}
              </Text>
            </View>
          </TouchableOpacity>
        </Card>
      </ScrollView>

      {deductionSheet && (
        <DeductionSheet deduction={deductionSheet.item} month={month} onClose={() => setDeductionSheet(null)} api={api} onDone={showToast} />
      )}
      {revenueSheet && (
        <RevenueSheet
          revenue={revenueSheet.item}
          recurring={revenueSheet.item ? revenueSheet.item.kind === 'recurring' : revenueTab === 'recurring'}
          month={month}
          banks={depositBanks}
          banksReady={banksQuery.isSuccess}
          onClose={() => setRevenueSheet(null)}
          api={api}
          onDone={showToast}
        />
      )}
      {receiving && (
        <ReceiveSheet
          occurrence={receiving}
          bankName={bankName(revenueById(receiving.revenueId)?.bankId)}
          onClose={() => setReceiving(null)}
          api={api}
          onDone={showToast}
        />
      )}
      <Toast {...toast} />
    </ScreenContainer>
  );
}
