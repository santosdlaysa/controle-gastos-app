import { useEffect, useRef } from "react";
import { Platform, AppState } from "react-native";
import {
  AppOpenAd,
  AdEventType,
  TestIds,
} from "react-native-google-mobile-ads";
import { usePremiumStatus } from "@/hooks/use-purchases";

const APP_OPEN_AD_UNIT_ID = Platform.select({
  android: process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_OPEN ?? TestIds.APP_OPEN,
  ios: process.env.EXPO_PUBLIC_ADMOB_IOS_APP_OPEN ?? TestIds.APP_OPEN,
  default: TestIds.APP_OPEN,
});

/**
 * Anúncio de abertura (ao abrir e ao voltar do segundo plano).
 * Não aparece para assinantes Premium: espera a verificação da assinatura e,
 * se o usuário virar Premium depois, desliga os anúncios na hora.
 */
export function useAppOpenAd() {
  const { isPremium, resolved } = usePremiumStatus();
  const appOpenAd = useRef<AppOpenAd | null>(null);
  const appState = useRef(AppState.currentState);
  const shouldShowOnLoad = useRef(true);

  useEffect(() => {
    if (Platform.OS === "web" || !resolved || isPremium) return;

    let unsubscribers: (() => void)[] = [];
    let active = true;

    function createAd() {
      unsubscribers.forEach((off) => off());
      const ad = AppOpenAd.createForAdRequest(APP_OPEN_AD_UNIT_ID);
      appOpenAd.current = ad;

      unsubscribers = [
        ad.addAdEventListener(AdEventType.LOADED, () => {
          if (active && shouldShowOnLoad.current) ad.show();
        }),
        ad.addAdEventListener(AdEventType.CLOSED, () => {
          // Pré-carrega o próximo sem exibir automaticamente
          shouldShowOnLoad.current = false;
          if (!active) return;
          createAd();
          appOpenAd.current?.load();
        }),
        ad.addAdEventListener(AdEventType.ERROR, (error) => {
          console.warn("[AppOpenAd] Error:", error);
        }),
      ];
    }

    // Carrega e exibe o primeiro anúncio na abertura
    shouldShowOnLoad.current = true;
    createAd();
    appOpenAd.current?.load();

    // Exibe ao voltar do segundo plano
    const subscription = AppState.addEventListener("change", (nextAppState) => {
      if (appState.current.match(/inactive|background/) && nextAppState === "active") {
        shouldShowOnLoad.current = true;
        appOpenAd.current?.load();
      }
      appState.current = nextAppState;
    });

    return () => {
      active = false;
      subscription.remove();
      unsubscribers.forEach((off) => off());
      appOpenAd.current = null;
    };
  }, [resolved, isPremium]);
}
