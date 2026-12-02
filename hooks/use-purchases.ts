import { useCallback, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Purchases, { CustomerInfo, LOG_LEVEL, PurchasesPackage } from "react-native-purchases";
import { Platform } from "react-native";
import { showAlert } from "@/lib/alert";

const REVENUECAT_API_KEY =
  Platform.OS === "ios"
    ? (process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY ?? "")
    : (process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY ?? "");
const ENTITLEMENT_ID = "premium";

/**
 * Chave única do estado da assinatura no React Query: todas as telas (Home,
 * Categorias, Configurações, banner e anúncio de abertura) leem o mesmo
 * cache, então uma compra/restauração reflete em todas ao mesmo tempo.
 */
const PREMIUM_QUERY_KEY = ["purchases", "premium"] as const;
const OFFERINGS_QUERY_KEY = ["purchases", "offerings"] as const;

let initialized = false;

export function initPurchases(userId?: string) {
  if (initialized) return;
  if (Platform.OS === "web" || !REVENUECAT_API_KEY) return;

  try {
    Purchases.setLogLevel(__DEV__ ? LOG_LEVEL.DEBUG : LOG_LEVEL.ERROR);
    Purchases.configure({ apiKey: REVENUECAT_API_KEY });
    if (userId) {
      Purchases.logIn(userId).catch(() => {});
    }
    initialized = true;
  } catch (e) {
    console.warn("RevenueCat init failed:", e);
  }
}

const hasActiveEntitlement = (info: CustomerInfo) => !!info.entitlements.active[ENTITLEMENT_ID];

async function fetchPremium(): Promise<boolean> {
  initPurchases();
  if (!initialized) return false; // web ou sem chave do RevenueCat
  try {
    return hasActiveEntitlement(await Purchases.getCustomerInfo());
  } catch {
    return false;
  }
}

async function fetchOfferings(): Promise<PurchasesPackage[]> {
  initPurchases();
  if (!initialized) return [];
  try {
    const offerings = await Purchases.getOfferings();
    return offerings.current?.availablePackages ?? [];
  } catch {
    return [];
  }
}

/** Estado da assinatura compartilhado. `resolved` fica true após a primeira verificação. */
export function usePremiumStatus() {
  const query = useQuery({ queryKey: PREMIUM_QUERY_KEY, queryFn: fetchPremium });
  return { isPremium: query.data === true, resolved: query.data !== undefined };
}

export function usePurchases() {
  const queryClient = useQueryClient();
  const { isPremium, resolved } = usePremiumStatus();
  const offeringsQuery = useQuery({ queryKey: OFFERINGS_QUERY_KEY, queryFn: fetchOfferings });
  const [purchasing, setPurchasing] = useState(false);

  const setPremium = useCallback(
    (active: boolean) => queryClient.setQueryData(PREMIUM_QUERY_KEY, active),
    [queryClient],
  );

  const purchase = useCallback(async (pkg: PurchasesPackage) => {
    setPurchasing(true);
    try {
      const { customerInfo } = await Purchases.purchasePackage(pkg);
      const active = hasActiveEntitlement(customerInfo);
      setPremium(active);
      if (active) {
        showAlert("Sucesso!", "Assinatura ativada! Anúncios removidos. Obrigado pelo apoio!");
      }
    } catch (e: any) {
      if (!e.userCancelled) {
        showAlert("Erro", "Não foi possível concluir a compra. Tente novamente.");
      }
    } finally {
      setPurchasing(false);
    }
  }, [setPremium]);

  const restore = useCallback(async () => {
    setPurchasing(true);
    try {
      const active = hasActiveEntitlement(await Purchases.restorePurchases());
      setPremium(active);
      if (active) {
        showAlert("Assinatura restaurada!", "Seus anúncios foram removidos.");
      } else {
        showAlert("Nenhuma compra encontrada", "Não encontramos nenhuma compra anterior.");
      }
    } catch {
      showAlert("Erro", "Não foi possível restaurar. Tente novamente.");
    } finally {
      setPurchasing(false);
    }
  }, [setPremium]);

  return {
    isPremium,
    packages: offeringsQuery.data ?? [],
    loading: !resolved || offeringsQuery.isLoading,
    purchasing,
    purchase,
    restore,
  };
}
