import { Text, View } from 'react-native';
import { useColors } from '@/hooks/use-colors';

/** Rótulo de seção (caixa alta, discreto) usado nas telas de lista. */
export function SectionLabel({ label }: { label: string }) {
  return (
    <Text style={{ fontSize: 11, fontWeight: '700', letterSpacing: 0.8, textTransform: 'uppercase', color: '#9BA1A6', marginBottom: 8, marginLeft: 4 }}>
      {label}
    </Text>
  );
}

/** Cartão de seção com borda, no padrão das telas de renda, dívidas, metas e planejamento. */
export function Card({ children }: { children: React.ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ backgroundColor: colors.surface, borderRadius: 16, overflow: 'hidden', borderWidth: 1, borderColor: colors.border, marginBottom: 24 }}>
      {children}
    </View>
  );
}
