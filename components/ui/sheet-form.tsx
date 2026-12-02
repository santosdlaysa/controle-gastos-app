import { ActivityIndicator, KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { useColors } from '@/hooks/use-colors';

/** Peças de formulário em folha (bottom sheet) usadas pela fatura do cartão, pelas metas e pelo simulador. */

/** Data local de hoje "YYYY-MM-DD" (sem Intl com fuso, que nem todo motor JS suporta). */
export const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
/** Chave de idempotência: uma por abertura do formulário. */
export const requestId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
export const errorMessage = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function Chip({ label, active, onPress, color }: { label: string; active: boolean; onPress: () => void; color: string }) {
  const colors = useColors();
  return (
    <Pressable onPress={onPress} style={({ pressed }) => [{ opacity: pressed ? 0.7 : 1 }]}>
      <View style={{ paddingHorizontal: 12, paddingVertical: 7, borderRadius: 20, borderWidth: 1.5, borderColor: active ? color : colors.border, backgroundColor: active ? color + '20' : 'transparent' }}>
        <Text style={{ fontSize: 12, fontWeight: '600', color: active ? color : colors.foreground }}>{label}</Text>
      </View>
    </Pressable>
  );
}

export function SheetModal({ visible, title, onClose, children }: { visible: boolean; title: string; onClose: () => void; children: React.ReactNode }) {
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

export function MoneyField({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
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

export function TextField({ label, hint, value, onChange, placeholder, keyboardType }: {
  label: string; hint?: string; value: string; onChange: (v: string) => void; placeholder?: string; keyboardType?: 'default' | 'number-pad' | 'decimal-pad';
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
        accessibilityLabel={label}
        style={{ borderWidth: 1.5, borderColor: colors.border, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 11, fontSize: 15, color: colors.foreground, backgroundColor: colors.surface }}
      />
      {!!hint && <Text style={{ fontSize: 11, color: colors.muted, marginTop: 4 }}>{hint}</Text>}
    </View>
  );
}

export function PrimaryButton({ label, onPress, loading, disabled }: { label: string; onPress: () => void; loading?: boolean; disabled?: boolean }) {
  const colors = useColors();
  return (
    <Pressable disabled={disabled || loading} onPress={onPress} style={({ pressed }) => [{ opacity: disabled ? 0.5 : pressed ? 0.7 : 1, backgroundColor: colors.tint, borderRadius: 12, padding: 14, alignItems: 'center' }]}>
      {loading ? <ActivityIndicator color="#fff" /> : <Text style={{ fontSize: 15, fontWeight: '700', color: '#fff' }}>{label}</Text>}
    </Pressable>
  );
}

export function ErrorText({ message }: { message: string | null }) {
  if (!message) return null;
  return <Text style={{ fontSize: 13, fontWeight: '600', color: '#EF4444' }}>{message}</Text>;
}
