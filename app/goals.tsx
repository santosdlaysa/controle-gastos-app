import { useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { useRouter } from 'expo-router';
import { ScreenContainer } from '@/components/screen-container';
import { Toast, useToast } from '@/components/toast';
import { Chip, ErrorText, MoneyField, PrimaryButton, SheetModal, errorMessage, localToday, requestId } from '@/components/ui/sheet-form';
import { useColors } from '@/hooks/use-colors';
import { useGoals, type GoalDetail, type GoalItem } from '@/hooks/use-goals';
import { trpc } from '@/lib/trpc';
import { formatBRL, fromCents, parseBRLCents, toMoneyInput } from '@/shared/money';

/**
 * Metas financeiras: carro, viagem, reserva de emergência e outras. O app só
 * exibe e coleta dados; progresso real, projeção de conclusão, meta do mês e
 * a validação de que o mesmo saldo não está em duas metas são do servidor.
 * Guardar dinheiro numa meta é transferência, não despesa.
 */

type IconName = React.ComponentProps<typeof MaterialIcons>['name'];
type GoalKind = GoalItem['kind'];
type GoalStatus = GoalItem['status'];

const KINDS: { key: GoalKind; label: string; icon: IconName; color: string }[] = [
  { key: 'car', label: 'Carro', icon: 'directions-car', color: '#3B82F6' },
  { key: 'travel', label: 'Viagem', icon: 'flight', color: '#0EA5E9' },
  { key: 'emergency', label: 'Reserva de emergência', icon: 'health-and-safety', color: '#22C55E' },
  { key: 'other', label: 'Outros', icon: 'savings', color: '#8B5CF6' },
];
const ICONS: IconName[] = ['savings', 'directions-car', 'flight', 'health-and-safety', 'home', 'school', 'beach-access', 'phone-iphone', 'pets', 'celebration'];
const STATUSES: { key: GoalStatus; label: string }[] = [
  { key: 'active', label: 'Ativa' },
  { key: 'paused', label: 'Pausada' },
  { key: 'done', label: 'Concluída' },
  { key: 'cancelled', label: 'Cancelada' },
];

const MONTHS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez'];
const monthShort = (c: string) => `${MONTHS[parseInt(c.slice(5, 7), 10) - 1]}/${c.slice(0, 4)}`;
const brl = (cents: number) => formatBRL(fromCents(cents));
const centsInput = (cents: number | null | undefined) => toMoneyInput(cents == null ? null : fromCents(cents));
const dateBR = (iso: string) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(0, 4)}`;
/** "MM/AAAA" → "AAAA-MM"; vazio = null; inválido = undefined. */
const readMonth = (text: string): string | null | undefined => {
  const t = text.trim();
  if (!t) return null;
  const m = /^(\d{1,2})\/(\d{4})$/.exec(t);
  if (!m) return undefined;
  const mm = parseInt(m[1], 10);
  return mm >= 1 && mm <= 12 ? `${m[2]}-${String(mm).padStart(2, '0')}` : undefined;
};
const monthInput = (c: string | null) => (c ? `${c.slice(5, 7)}/${c.slice(0, 4)}` : '');
/** "DD/MM/AAAA" → "AAAA-MM-DD"; inválido = null. */
const readDate = (text: string): string | null => {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text.trim());
  if (!m) return null;
  const iso = `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  const d = new Date(`${iso}T12:00:00`);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
};
const kindOf = (k: GoalKind) => KINDS.find((x) => x.key === k) ?? KINDS[3];
const goalIcon = (g: { icon: string | null; kind: GoalKind }) => (g.icon as IconName | null) ?? kindOf(g.kind).icon;

// ─── Peças visuais (mesmo visual de Renda e Parcelas) ────────────────────────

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

function ProgressBar({ percent, color }: { percent: number; color: string }) {
  const colors = useColors();
  return (
    <View style={{ height: 8, borderRadius: 4, backgroundColor: colors.border, overflow: 'hidden' }}>
      <View style={{ width: `${Math.min(100, Math.max(0, percent))}%`, height: 8, borderRadius: 4, backgroundColor: color }} />
    </View>
  );
}

function Badge({ label, color }: { label: string; color: string }) {
  return (
    <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: color + '20' }}>
      <Text style={{ fontSize: 11, fontWeight: '700', color }}>{label}</Text>
    </View>
  );
}

function Field({ label, hint, value, onChange, placeholder, keyboardType }: {
  label: string; hint?: string; value: string; onChange: (v: string) => void; placeholder?: string; keyboardType?: 'default' | 'number-pad';
}) {
  const colors = useColors();
  return (
    <View>
      <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>{label}</Text>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={placeholder}
        placeholderTextColor={colors.muted}
        keyboardType={keyboardType ?? 'default'}
        style={{ borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, fontSize: 15, color: colors.foreground, backgroundColor: colors.surface }}
      />
      {!!hint && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 4 }}>{hint}</Text>}
    </View>
  );
}

function deadlineBadge(g: GoalItem): { label: string; color: string } | null {
  if (g.status === 'done') return { label: 'Concluída', color: '#22C55E' };
  if (g.status === 'cancelled') return { label: 'Cancelada', color: '#9BA1A6' };
  if (g.status === 'paused') return { label: 'Pausada', color: '#F59E0B' };
  if (g.progress.completed) return { label: 'Meta atingida', color: '#22C55E' };
  if (g.progress.onTrack === true) return { label: 'No prazo', color: '#22C55E' };
  if (g.progress.onTrack === false) return { label: 'Atrasada', color: '#EF4444' };
  return null;
}

function projectionText(g: GoalItem): string {
  const p = g.progress;
  if (p.completed) return 'Valor desejado atingido.';
  if (!p.projection.projectedMonth) {
    return g.targetMonth
      ? `Sem aportes recentes para prever. Para concluir em ${monthShort(g.targetMonth)}: ${brl(p.projection.requiredMonthlyCents ?? 0)}/mês.`
      : 'Sem aportes recentes para prever a conclusão.';
  }
  const pace = p.projection.basis === 'planned' ? 'aporte planejado' : 'média dos últimos 3 meses';
  let text = `Previsão de conclusão: ${monthShort(p.projection.projectedMonth)} (${pace} de ${brl(p.projection.paceCents)}/mês).`;
  if (g.targetMonth && p.projection.meetsDeadline === false) {
    text += ` Para concluir em ${monthShort(g.targetMonth)}: ${brl(p.projection.requiredMonthlyCents ?? 0)}/mês.`;
  }
  return text;
}

// ─── Lista ───────────────────────────────────────────────────────────────────

function GoalCard({ g, onPress }: { g: GoalItem; onPress: () => void }) {
  const colors = useColors();
  const kind = kindOf(g.kind);
  const badge = deadlineBadge(g);
  const p = g.progress;
  const muted = g.status === 'done' || g.status === 'cancelled';
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [{ opacity: pressed ? 0.8 : muted ? 0.6 : 1 }]}>
      <View style={{ padding: 16, gap: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: kind.color + '20', alignItems: 'center', justifyContent: 'center', marginRight: 12 }}>
            <MaterialIcons name={goalIcon(g)} size={21} color={kind.color} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 15, fontWeight: '700', color: colors.foreground }} numberOfLines={1}>{g.name}</Text>
            <Text style={{ fontSize: 11, color: colors.muted, marginTop: 1 }} numberOfLines={1}>
              {kind.label}
              {g.targetMonth ? ` · até ${monthShort(g.targetMonth)}` : ''}
              {g.bankName ? ` · ${g.bankName}` : ''}
            </Text>
          </View>
          {badge && <Badge label={badge.label} color={badge.color} />}
        </View>
        <ProgressBar percent={p.percent} color={kind.color} />
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text style={{ fontSize: 13, color: colors.foreground }}>
            <Text style={{ fontWeight: '700' }}>{brl(p.savedCents)}</Text> de {brl(g.targetCents)}
          </Text>
          <Text style={{ fontSize: 13, fontWeight: '700', color: kind.color }}>{p.percent}%</Text>
        </View>
        {g.status === 'active' && p.monthTargetCents != null && !p.completed && (
          <Text style={{ fontSize: 12, color: colors.muted }}>
            Meta de {monthShort(p.month)}: {brl(p.monthTargetCents)} · guardado no mês {brl(Math.max(0, p.monthContributedCents))}
            {p.monthPendingCents > 0 ? ` · faltam ${brl(p.monthPendingCents)}` : ' · cumprida'}
          </Text>
        )}
        {g.status === 'active' && <Text style={{ fontSize: 12, color: colors.muted }}>{projectionText(g)}</Text>}
      </View>
    </Pressable>
  );
}

// ─── Formulário da meta ──────────────────────────────────────────────────────

type Account = { id: number; name: string; debitBalance: string | null; isCredit: boolean | null };

function GoalForm({ goal, accounts, actions, onClose, showToast }: {
  goal: GoalItem | null; accounts: Account[]; actions: ReturnType<typeof useGoals>; onClose: () => void;
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const colors = useColors();
  const [name, setName] = useState(goal?.name ?? '');
  const [kind, setKind] = useState<GoalKind>(goal?.kind ?? 'other');
  const [icon, setIcon] = useState<IconName | null>((goal?.icon as IconName | null) ?? null);
  const [target, setTarget] = useState(centsInput(goal?.targetCents));
  const [initial, setInitial] = useState(centsInput(goal?.initialCents));
  const [planned, setPlanned] = useState(centsInput(goal?.plannedMonthlyCents));
  const [deadline, setDeadline] = useState(monthInput(goal?.targetMonth ?? null));
  const [bankId, setBankId] = useState<number | null>(goal?.bankId ?? null);
  const [status, setStatus] = useState<GoalStatus>(goal?.status ?? 'active');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!name.trim()) return setError('Informe o nome da meta.');
    const targetCents = parseBRLCents(target);
    if (targetCents == null || targetCents <= 0) return setError('Informe o valor desejado, como 15.000,00.');
    const initialCents = initial.trim() ? parseBRLCents(initial) : 0;
    if (initialCents == null || initialCents < 0) return setError('Valor inicial inválido.');
    const plannedCents = planned.trim() ? parseBRLCents(planned) : null;
    if (planned.trim() && (plannedCents == null || plannedCents <= 0)) return setError('Aporte planejado inválido.');
    const targetMonth = readMonth(deadline);
    if (targetMonth === undefined) return setError('Data limite inválida. Use MM/AAAA, como 12/2027.');
    setError(null);
    try {
      await actions.upsert.mutateAsync({
        id: goal?.id,
        name: name.trim(),
        kind,
        icon,
        targetAmountCents: targetCents,
        initialAmountCents: initialCents,
        plannedMonthlyCents: plannedCents,
        targetMonth,
        bankId,
        status,
      });
      showToast(goal ? 'Meta atualizada!' : 'Meta criada!');
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível salvar a meta.'));
    }
  };

  const savingAccounts = accounts.filter((a) => !a.isCredit);
  return (
    <SheetModal visible title={goal ? 'Editar meta' : 'Nova meta'} onClose={onClose}>
      <Field label="Nome" value={name} onChange={setName} placeholder="Ex.: Viagem para o Nordeste" />
      <View>
        <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>Tipo</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {KINDS.map((k) => <Chip key={k.key} label={k.label} active={kind === k.key} onPress={() => setKind(k.key)} color={k.color} />)}
        </View>
      </View>
      <View>
        <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>Ícone</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {ICONS.map((i) => {
            const active = (icon ?? kindOf(kind).icon) === i;
            return (
              <Pressable key={i} onPress={() => setIcon(i)} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
                <View style={{ width: 40, height: 40, borderRadius: 12, alignItems: 'center', justifyContent: 'center', borderWidth: 1.5, borderColor: active ? colors.tint : colors.border, backgroundColor: active ? colors.tint + '20' : 'transparent' }}>
                  <MaterialIcons name={i} size={20} color={active ? colors.tint : colors.foreground} />
                </View>
              </Pressable>
            );
          })}
        </View>
      </View>
      <MoneyField label="Valor desejado" value={target} onChange={setTarget} />
      <MoneyField label="Valor inicial (já guardado)" value={initial} onChange={setInitial} />
      <MoneyField label="Aporte mensal planejado (opcional)" value={planned} onChange={setPlanned} />
      <Field label="Data limite (opcional)" hint="Mês e ano, como 12/2027." value={deadline} onChange={setDeadline} placeholder="MM/AAAA" />
      <View>
        <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>Onde o dinheiro fica</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {savingAccounts.map((a) => (
            <Chip key={a.id} label={a.debitBalance != null ? `${a.name} · ${formatBRL(a.debitBalance)}` : a.name} active={bankId === a.id} onPress={() => setBankId(a.id)} color={colors.tint} />
          ))}
          <Chip label="Qualquer conta" active={bankId == null} onPress={() => setBankId(null)} color={colors.tint} />
        </View>
        <Text style={{ fontSize: 11, color: colors.muted, marginTop: 6 }}>
          O valor guardado fica reservado do saldo das contas e não pode ser usado em outra meta.
        </Text>
      </View>
      {goal && (
        <View>
          <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>Situação</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {STATUSES.map((s) => <Chip key={s.key} label={s.label} active={status === s.key} onPress={() => setStatus(s.key)} color={colors.tint} />)}
          </View>
          <Text style={{ fontSize: 11, color: colors.muted, marginTop: 6 }}>Metas concluídas ou canceladas liberam o valor reservado.</Text>
        </View>
      )}
      <ErrorText message={error} />
      <PrimaryButton label={goal ? 'Salvar' : 'Criar meta'} onPress={submit} loading={actions.upsert.isPending} />
    </SheetModal>
  );
}

// ─── Guardar / resgatar ──────────────────────────────────────────────────────

function ContributeForm({ goal, withdraw, accounts, actions, onClose, showToast }: {
  goal: GoalItem; withdraw: boolean; accounts: Account[]; actions: ReturnType<typeof useGoals>; onClose: () => void;
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const colors = useColors();
  const [amount, setAmount] = useState(() => (withdraw ? '' : centsInput(goal.progress.monthPendingCents || null)));
  const [date, setDate] = useState(() => dateBR(localToday()));
  const [otherBankId, setOtherBankId] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  // Uma chave por abertura: tocar duas vezes não guarda duas vezes
  const [clientRequestId] = useState(requestId);

  const others = accounts.filter((a) => !a.isCredit && a.id !== goal.bankId);
  const submit = async () => {
    const cents = parseBRLCents(amount);
    if (cents == null || cents <= 0) return setError('Digite um valor válido, como 500,00.');
    if (withdraw && cents > goal.progress.savedCents) return setError(`O máximo para resgatar é ${brl(goal.progress.savedCents)}.`);
    const iso = readDate(date);
    if (!iso) return setError('Data inválida. Use DD/MM/AAAA.');
    setError(null);
    try {
      const r = await actions.contribute.mutateAsync({
        goalId: goal.id,
        amountCents: withdraw ? -cents : cents,
        date: iso,
        fromBankId: withdraw ? null : otherBankId,
        toBankId: withdraw ? otherBankId : null,
        note: note.trim() || null,
        clientRequestId,
      });
      showToast(withdraw ? 'Resgate registrado!' : r.moved ? 'Dinheiro transferido para a meta!' : 'Dinheiro guardado na meta!');
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível registrar.'));
    }
  };

  const goalAccount = goal.bankName ?? 'conta da meta';
  return (
    <SheetModal visible title={withdraw ? `Resgatar de ${goal.name}` : `Guardar em ${goal.name}`} onClose={onClose}>
      <Text style={{ fontSize: 13, color: colors.muted }}>
        {withdraw
          ? <>Guardado: <Text style={{ fontWeight: '700', color: colors.foreground }}>{brl(goal.progress.savedCents)}</Text>. O resgate devolve o valor ao saldo livre.</>
          : 'Guardar dinheiro não é despesa: o valor continua seu, só fica reservado para a meta.'}
      </Text>
      <MoneyField label="Valor" value={amount} onChange={setAmount} />
      <Field label="Data" value={date} onChange={setDate} placeholder="DD/MM/AAAA" />
      {goal.bankId != null && others.length > 0 && (
        <View>
          <Text style={{ fontSize: 12, fontWeight: '600', color: colors.muted, marginBottom: 6 }}>{withdraw ? 'Para onde vai o dinheiro' : 'De onde vem o dinheiro'}</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <Chip label={withdraw ? `Fica em ${goalAccount}` : `Já está em ${goalAccount}`} active={otherBankId == null} onPress={() => setOtherBankId(null)} color={colors.tint} />
            {others.map((a) => (
              <Chip key={a.id} label={a.debitBalance != null ? `${a.name} · ${formatBRL(a.debitBalance)}` : a.name} active={otherBankId === a.id} onPress={() => setOtherBankId(a.id)} color={colors.tint} />
            ))}
          </View>
          <Text style={{ fontSize: 11, color: colors.muted, marginTop: 6 }}>
            {otherBankId == null ? 'O saldo das contas não muda.' : `O valor é transferido entre as contas (${withdraw ? `${goalAccount} → outra conta` : `outra conta → ${goalAccount}`}).`}
          </Text>
        </View>
      )}
      <Field label="Observação (opcional)" value={note} onChange={setNote} placeholder="Ex.: 13º salário" />
      <ErrorText message={error} />
      <PrimaryButton label={withdraw ? 'Confirmar resgate' : 'Guardar'} onPress={submit} loading={actions.contribute.isPending} />
    </SheetModal>
  );
}

// ─── Meta mensal de uma competência ──────────────────────────────────────────

function MonthTargetForm({ goal, competence, current, actions, onClose, showToast }: {
  goal: GoalItem; competence: string; current: GoalDetail['schedule'][number] | undefined; actions: ReturnType<typeof useGoals>;
  onClose: () => void; showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const colors = useColors();
  const [amount, setAmount] = useState(current?.source === 'month' ? centsInput(current.amountCents) : '');
  const [error, setError] = useState<string | null>(null);
  const save = async (amountCents: number | null) => {
    try {
      await actions.setMonthlyTarget.mutateAsync({ goalId: goal.id, competence, amountCents });
      showToast('Meta do mês salva!');
      onClose();
    } catch (e) {
      setError(errorMessage(e, 'Não foi possível salvar.'));
    }
  };
  const submit = () => {
    if (!amount.trim()) return save(null);
    const cents = parseBRLCents(amount);
    if (cents == null || cents < 0) return setError('Digite um valor válido, como 300,00.');
    return save(cents);
  };
  return (
    <SheetModal visible title={`Meta de ${monthShort(competence)}`} onClose={onClose}>
      <Text style={{ fontSize: 13, color: colors.muted }}>
        Deixe vazio para usar a meta automática{current && current.source !== 'month' && current.amountCents != null ? ` (${brl(current.amountCents)})` : ''}: o aporte planejado ou o valor que falta dividido pelos meses até a data limite.
      </Text>
      <MoneyField label="Quanto guardar neste mês" value={amount} onChange={setAmount} />
      <ErrorText message={error} />
      <PrimaryButton label="Salvar" onPress={submit} loading={actions.setMonthlyTarget.isPending} />
    </SheetModal>
  );
}

// ─── Detalhe ─────────────────────────────────────────────────────────────────

function GoalDetailSheet({ goal, detail, loading, actions, onClose, onEdit, onContribute, onWithdraw, onTarget, showToast }: {
  goal: GoalItem; detail: GoalDetail | undefined; loading: boolean; actions: ReturnType<typeof useGoals>;
  onClose: () => void; onEdit: () => void; onContribute: () => void; onWithdraw: () => void; onTarget: (competence: string) => void;
  showToast: (m: string, t?: 'success' | 'error' | 'info') => void;
}) {
  const colors = useColors();
  const kind = kindOf(goal.kind);
  const [confirm, setConfirm] = useState<string | null>(null);
  const canSave = goal.status === 'active' || goal.status === 'paused';

  const removeGoal = async () => {
    if (confirm !== 'goal') return setConfirm('goal');
    try {
      const r = await actions.remove.mutateAsync({ id: goal.id });
      showToast(r.deleted ? 'Meta excluída.' : 'Meta cancelada. Os aportes ficam no histórico.');
      onClose();
    } catch (e) {
      showToast(errorMessage(e, 'Não foi possível excluir.'), 'error');
    }
  };
  const removeContribution = async (id: number) => {
    if (confirm !== `c${id}`) return setConfirm(`c${id}`);
    setConfirm(null);
    try {
      await actions.deleteContribution.mutateAsync({ id });
      showToast('Lançamento excluído.');
    } catch (e) {
      showToast(errorMessage(e, 'Não foi possível excluir.'), 'error');
    }
  };

  return (
    <SheetModal visible title={goal.name} onClose={onClose}>
      <View style={{ gap: 8 }}>
        <ProgressBar percent={goal.progress.percent} color={kind.color} />
        <Text style={{ fontSize: 14, color: colors.foreground }}>
          <Text style={{ fontWeight: '800' }}>{brl(goal.progress.savedCents)}</Text> de {brl(goal.targetCents)} ({goal.progress.percent}%)
          {goal.progress.remainingCents > 0 ? ` · faltam ${brl(goal.progress.remainingCents)}` : ''}
        </Text>
        {goal.initialCents > 0 && <Text style={{ fontSize: 12, color: colors.muted }}>Inclui {brl(goal.initialCents)} de valor inicial.</Text>}
        {goal.status === 'active' && <Text style={{ fontSize: 12, color: colors.muted }}>{projectionText(goal)}</Text>}
      </View>

      <View style={{ flexDirection: 'row', gap: 8 }}>
        {canSave && <View style={{ flex: 1 }}><PrimaryButton label="Guardar dinheiro" onPress={onContribute} /></View>}
        {goal.progress.savedCents > 0 && (
          <Pressable onPress={onWithdraw} style={({ pressed }) => [{ flex: 1, opacity: pressed ? 0.7 : 1, borderRadius: 12, padding: 14, alignItems: 'center', borderWidth: 1.5, borderColor: colors.tint }]}>
            <Text style={{ fontSize: 15, fontWeight: '700', color: colors.tint }}>Resgatar</Text>
          </Pressable>
        )}
      </View>

      {goal.status === 'active' && (
        <View>
          <SectionLabel label="Metas mensais" />
          {loading || !detail ? (
            <ActivityIndicator color={colors.tint} />
          ) : (
            detail.schedule.map((s) => (
              <Pressable key={s.competence} onPress={() => onTarget(s.competence)} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
                <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                  <Text style={{ width: 80, fontSize: 13, fontWeight: '600', color: colors.foreground }}>{monthShort(s.competence)}</Text>
                  <Text style={{ flex: 1, fontSize: 12, color: colors.muted }}>
                    {s.amountCents == null ? 'Sem meta' : s.source === 'month' ? 'Definida no mês' : s.source === 'planned' ? 'Aporte planejado' : 'Automática'}
                    {s.contributedCents !== 0 ? ` · guardado ${brl(s.contributedCents)}` : ''}
                  </Text>
                  <Text style={{ fontSize: 13, fontWeight: '700', color: colors.foreground }}>{s.amountCents == null ? '—' : brl(s.amountCents)}</Text>
                  <MaterialIcons name="edit" size={14} color={colors.muted} style={{ marginLeft: 6 }} />
                </View>
              </Pressable>
            ))
          )}
        </View>
      )}

      <View>
        <SectionLabel label="Aportes e resgates" />
        {loading || !detail ? (
          <ActivityIndicator color={colors.tint} />
        ) : detail.contributions.length === 0 ? (
          <Text style={{ fontSize: 13, color: colors.muted }}>Nenhum aporte ainda.</Text>
        ) : (
          detail.contributions.map((c) => (
            <View key={c.id} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: colors.border }}>
              <MaterialIcons name={c.amountCents > 0 ? 'south-west' : 'north-east'} size={16} color={c.amountCents > 0 ? '#22C55E' : '#F59E0B'} style={{ marginRight: 8 }} />
              <View style={{ flex: 1 }}>
                <Text style={{ fontSize: 13, color: colors.foreground }}>{c.amountCents > 0 ? 'Aporte' : 'Resgate'} · {dateBR(c.date)}</Text>
                {(!!c.note || c.fromBankId != null) && (
                  <Text style={{ fontSize: 11, color: colors.muted }}>{[c.fromBankId != null ? 'transferido entre contas' : null, c.note].filter(Boolean).join(' · ')}</Text>
                )}
              </View>
              <Text style={{ fontSize: 13, fontWeight: '700', color: c.amountCents > 0 ? '#22C55E' : '#F59E0B', marginRight: 10 }}>
                {c.amountCents > 0 ? '+' : '−'}{brl(Math.abs(c.amountCents))}
              </Text>
              <Pressable onPress={() => removeContribution(c.id)} hitSlop={8}>
                <MaterialIcons name={confirm === `c${c.id}` ? 'delete-forever' : 'delete-outline'} size={20} color={confirm === `c${c.id}` ? '#EF4444' : colors.muted} />
              </Pressable>
            </View>
          ))
        )}
        {confirm?.startsWith('c') && <Text style={{ fontSize: 11, color: '#EF4444', marginTop: 4 }}>Toque de novo para excluir. Transferências entre contas são desfeitas.</Text>}
      </View>

      <View style={{ flexDirection: 'row', gap: 16, justifyContent: 'center', marginTop: 4 }}>
        <Pressable onPress={onEdit} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, padding: 6 }]}>
          <Text style={{ fontSize: 14, fontWeight: '600', color: colors.tint }}>Editar meta</Text>
        </Pressable>
        {goal.status !== 'cancelled' && (
          <Pressable onPress={removeGoal} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1, padding: 6 }]}>
            <Text style={{ fontSize: 14, fontWeight: '600', color: '#EF4444' }}>{confirm === 'goal' ? 'Toque de novo para confirmar' : 'Excluir meta'}</Text>
          </Pressable>
        )}
      </View>
    </SheetModal>
  );
}

// ─── Tela ────────────────────────────────────────────────────────────────────

type ModalState =
  | { kind: 'form'; goalId: number | null }
  | { kind: 'detail'; goalId: number }
  | { kind: 'contribute' | 'withdraw'; goalId: number }
  | { kind: 'target'; goalId: number; competence: string }
  | null;

export default function GoalsScreen() {
  const router = useRouter();
  const colors = useColors();
  const { toast, show: showToast } = useToast();
  const [modal, setModal] = useState<ModalState>(null);
  const actions = useGoals(modal && modal.kind !== 'form' ? modal.goalId : null);
  const banks = trpc.bank.getAll.useQuery();
  const accounts: Account[] = banks.data ?? [];

  const list = actions.list;
  const goals = list?.goals ?? [];
  const current = goals.filter((g) => g.status === 'active' || g.status === 'paused');
  const finished = goals.filter((g) => g.status === 'done' || g.status === 'cancelled');
  const selected = modal && modal.kind !== 'form' ? goals.find((g) => g.id === modal.goalId) : undefined;
  const editing = modal?.kind === 'form' && modal.goalId != null ? goals.find((g) => g.id === modal.goalId) ?? null : null;
  const close = () => setModal(null);
  const backToDetail = () => (selected ? setModal({ kind: 'detail', goalId: selected.id }) : close());

  const alloc = list?.allocation;
  return (
    <ScreenContainer>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingTop: 12, paddingBottom: 8, gap: 8 }}>
        <Pressable onPress={() => router.back()} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 4 }]}>
          <MaterialIcons name="arrow-back" size={24} color={colors.foreground} />
        </Pressable>
        <Text style={{ flex: 1, fontSize: 22, fontWeight: '800', color: colors.foreground }}>Metas</Text>
        <Pressable onPress={() => setModal({ kind: 'form', goalId: null })} style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, padding: 4 }]} accessibilityLabel="Nova meta">
          <MaterialIcons name="add-circle" size={28} color={colors.tint} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={{ padding: 16, paddingBottom: 48 }}>
        {actions.loading ? (
          <View style={{ padding: 24, alignItems: 'center' }}><ActivityIndicator color={colors.tint} /></View>
        ) : actions.isError || !list || !alloc ? (
          <Card><Text style={{ padding: 16, color: colors.muted, fontSize: 13 }}>Não foi possível carregar as metas.</Text></Card>
        ) : (
          <>
            <SectionLabel label="Saldo e metas" />
            <Card>
              <View style={{ padding: 16, gap: 6 }}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 14, color: colors.foreground }}>Saldo nas contas</Text>
                  <Text style={{ fontSize: 14, fontWeight: '700', color: colors.foreground }}>{brl(alloc.availableCents)}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 14, color: colors.foreground }}>Guardado em metas</Text>
                  <Text style={{ fontSize: 14, fontWeight: '700', color: '#8B5CF6' }}>{brl(alloc.reservedCents)}</Text>
                </View>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text style={{ fontSize: 14, color: colors.foreground }}>Livre (fora das metas)</Text>
                  <Text style={{ fontSize: 14, fontWeight: '800', color: alloc.freeCents >= 0 ? '#22C55E' : '#EF4444' }}>{brl(alloc.freeCents)}</Text>
                </View>
                {alloc.overallocated && (
                  <Text style={{ fontSize: 12, color: '#EF4444', marginTop: 4 }}>
                    {alloc.accounts.filter((a) => a.overallocated).map((a) => `${a.name}: ${brl(a.reservedCents)} reservados com saldo de ${brl(a.balanceCents ?? 0)}. `).join('')}
                    {alloc.freeCents < 0 ? 'O valor guardado em metas é maior que o saldo das contas. ' : ''}
                    Resgate ou atualize o saldo.
                  </Text>
                )}
              </View>
            </Card>

            <SectionLabel label="Minhas metas" />
            <Card>
              {current.length === 0 ? (
                <View style={{ padding: 20, alignItems: 'center', gap: 10 }}>
                  <MaterialIcons name="savings" size={36} color={colors.muted} />
                  <Text style={{ fontSize: 13, color: colors.muted, textAlign: 'center' }}>
                    Crie metas para o carro, uma viagem, a reserva de emergência ou o que quiser, e acompanhe quanto falta.
                  </Text>
                  <Pressable onPress={() => setModal({ kind: 'form', goalId: null })} style={({ pressed }) => [{ opacity: pressed ? 0.8 : 1, backgroundColor: colors.tint, borderRadius: 12, paddingHorizontal: 18, paddingVertical: 10 }]}>
                    <Text style={{ color: '#fff', fontWeight: '700' }}>Criar meta</Text>
                  </Pressable>
                </View>
              ) : (
                current.map((g) => <GoalCard key={g.id} g={g} onPress={() => setModal({ kind: 'detail', goalId: g.id })} />)
              )}
            </Card>

            {finished.length > 0 && (
              <>
                <SectionLabel label="Concluídas e canceladas" />
                <Card>{finished.map((g) => <GoalCard key={g.id} g={g} onPress={() => setModal({ kind: 'detail', goalId: g.id })} />)}</Card>
              </>
            )}
          </>
        )}
      </ScrollView>

      {modal?.kind === 'form' && (
        <GoalForm goal={editing} accounts={accounts} actions={actions} onClose={editing ? () => setModal({ kind: 'detail', goalId: editing.id }) : close} showToast={showToast} />
      )}
      {modal?.kind === 'detail' && selected && (
        <GoalDetailSheet
          goal={selected}
          detail={actions.detail}
          loading={actions.detailLoading}
          actions={actions}
          onClose={close}
          onEdit={() => setModal({ kind: 'form', goalId: selected.id })}
          onContribute={() => setModal({ kind: 'contribute', goalId: selected.id })}
          onWithdraw={() => setModal({ kind: 'withdraw', goalId: selected.id })}
          onTarget={(competence) => setModal({ kind: 'target', goalId: selected.id, competence })}
          showToast={showToast}
        />
      )}
      {(modal?.kind === 'contribute' || modal?.kind === 'withdraw') && selected && (
        <ContributeForm goal={selected} withdraw={modal.kind === 'withdraw'} accounts={accounts} actions={actions} onClose={backToDetail} showToast={showToast} />
      )}
      {modal?.kind === 'target' && selected && (
        <MonthTargetForm
          goal={selected}
          competence={modal.competence}
          current={actions.detail?.schedule.find((s) => s.competence === modal.competence)}
          actions={actions}
          onClose={backToDetail}
          showToast={showToast}
        />
      )}
      <Toast {...toast} />
    </ScreenContainer>
  );
}
