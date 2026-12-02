import type { Alert, AlertButton } from "react-native";

/**
 * Web: o Alert.alert do react-native-web não mostra nada (nem chama os
 * botões). Sem botões ou com um botão: window.alert. Com "Cancelar" e uma
 * ação: window.confirm, e o OK chama a ação (o último botão que não é cancel).
 */
export const showAlert: typeof Alert.alert = (title, message, buttons) => {
  const text = message ? `${title}\n\n${message}` : title;
  const list: AlertButton[] = buttons ?? [];
  const actions = list.filter((b) => b.style !== "cancel");
  if (list.length <= 1) {
    window.alert(text);
    list[0]?.onPress?.();
    return;
  }
  if (window.confirm(text)) actions[actions.length - 1]?.onPress?.();
  else list.find((b) => b.style === "cancel")?.onPress?.();
};
