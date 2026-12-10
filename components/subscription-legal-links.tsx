import { Linking, Pressable, Text, View } from "react-native";
import { useColors } from "@/hooks/use-colors";

const PRIVACY_POLICY_URL =
  "https://site-controle-de-gastos.vercel.app/politica-de-privacidade";
const TERMS_OF_USE_URL =
  "https://www.apple.com/legal/internet-services/itunes/dev/stdeula/";

export function SubscriptionLegalLinks() {
  const colors = useColors();

  const openLink = (url: string) => {
    void Linking.openURL(url).catch((error) => {
      console.warn("Unable to open subscription legal link:", error);
    });
  };

  return (
    <View style={{ paddingHorizontal: 16, paddingBottom: 18, gap: 8 }}>
      <Text style={{ color: colors.muted, fontSize: 11, lineHeight: 16, textAlign: "center" }}>
        Assinatura mensal com renovação automática. O pagamento é cobrado pela loja e o cancelamento pode ser feito nas configurações da conta. / Monthly auto-renewable subscription. Billed to your store account; cancel in account settings.
      </Text>
      <View
        style={{
          flexDirection: "row",
          flexWrap: "wrap",
          justifyContent: "center",
          alignItems: "center",
          columnGap: 6,
          rowGap: 4,
        }}
      >
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Termos de Uso (EULA) / Terms of Use"
          onPress={() => openLink(TERMS_OF_USE_URL)}
          hitSlop={6}
        >
          <Text style={{ color: colors.tint, fontSize: 12, textDecorationLine: "underline" }}>
            Termos de Uso (EULA) / Terms of Use
          </Text>
        </Pressable>
        <Text style={{ color: colors.muted, fontSize: 12 }}>·</Text>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel="Política de Privacidade / Privacy Policy"
          onPress={() => openLink(PRIVACY_POLICY_URL)}
          hitSlop={6}
        >
          <Text style={{ color: colors.tint, fontSize: 12, textDecorationLine: "underline" }}>
            Política de Privacidade / Privacy Policy
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
