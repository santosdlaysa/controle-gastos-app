import { Alert } from "react-native";

/**
 * Alerta com a mesma assinatura do Alert.alert. No Android/iOS é o próprio
 * Alert.alert; na web (lib/alert.web.ts) usa window.alert/window.confirm,
 * porque o Alert do react-native-web não faz nada.
 */
export const showAlert: typeof Alert.alert = (...args) => Alert.alert(...args);
