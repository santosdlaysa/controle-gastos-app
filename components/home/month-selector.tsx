import { Pressable, Text, View } from 'react-native';
import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { addMonths } from '@/shared/competence';
import { monthLong } from './home-card';

/**
 * Seletor de competência no topo da Home (fundo escuro). `max` é o último mês
 * que o resumo aceita; "Voltar para hoje" aparece fora do mês atual.
 */
export function MonthSelector({ month, current, max, onChange }: { month: string; current: string; max: string; onChange: (m: string) => void }) {
  const atMax = month >= max;
  return (
    <View style={{ marginTop: 18, gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', backgroundColor: 'rgba(255,255,255,0.08)', borderRadius: 16, paddingHorizontal: 6, paddingVertical: 4 }}>
        <Pressable
          onPress={() => onChange(addMonths(month, -1))}
          accessibilityRole="button"
          accessibilityLabel="Mês anterior"
          hitSlop={6}
          style={({ pressed }) => [{ opacity: pressed ? 0.5 : 1, padding: 6 }]}
        >
          <MaterialIcons name="chevron-left" size={26} color="rgba(255,255,255,0.75)" />
        </Pressable>
        <View style={{ alignItems: 'center' }}>
          <Text style={{ fontSize: 10, fontWeight: '600', color: 'rgba(255,255,255,0.5)', textTransform: 'uppercase', letterSpacing: 0.6 }}>Competência</Text>
          <Text style={{ fontSize: 15, fontWeight: '700', color: '#fff', textTransform: 'capitalize' }}>{monthLong(month)}</Text>
        </View>
        <Pressable
          onPress={() => !atMax && onChange(addMonths(month, 1))}
          disabled={atMax}
          accessibilityRole="button"
          accessibilityLabel="Próximo mês"
          hitSlop={6}
          style={({ pressed }) => [{ opacity: atMax ? 0.25 : pressed ? 0.5 : 1, padding: 6 }]}
        >
          <MaterialIcons name="chevron-right" size={26} color="rgba(255,255,255,0.75)" />
        </Pressable>
      </View>
      {month !== current && (
        <Pressable onPress={() => onChange(current)} accessibilityRole="button" style={({ pressed }) => [{ opacity: pressed ? 0.6 : 1, alignSelf: 'center' }]}>
          <Text style={{ fontSize: 12, fontWeight: '700', color: '#7DD3FC' }}>Voltar para o mês atual</Text>
        </Pressable>
      )}
    </View>
  );
}
