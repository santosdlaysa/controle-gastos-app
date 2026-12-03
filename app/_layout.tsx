import "@/global.css";
import { QueryClient } from "@tanstack/react-query";
import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { createAsyncStoragePersister } from "@tanstack/query-async-storage-persister";
import {
  Stack,
  useRouter,
  useSegments,
  useRootNavigationState,
} from "expo-router";
import {
  ThemeProvider as NavThemeProvider,
  DefaultTheme,
  DarkTheme,
} from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import Constants from "expo-constants";
import type { ErrorBoundaryProps } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import "react-native-reanimated";
import { ActivityIndicator, Platform, Text, View } from "react-native";
import "@/lib/_core/nativewind-pressable";
import { useColors } from "@/hooks/use-colors";
import { useColorScheme } from "@/hooks/use-color-scheme";
import { ThemeProvider } from "@/lib/theme-provider";
import {
  SafeAreaFrameContext,
  SafeAreaInsetsContext,
  SafeAreaProvider,
  initialWindowMetrics,
} from "react-native-safe-area-context";
import type { EdgeInsets, Metrics, Rect } from "react-native-safe-area-context";

import { trpc, createTRPCClient } from "@/lib/trpc";
import {
  initManusRuntime,
  subscribeSafeAreaInsets,
} from "@/lib/_core/manus-runtime";
import { AuthProvider, useAuthContext } from "@/lib/auth-context";
import { useMigration } from "@/hooks/use-migration";
import {
  isUberFeatureUnconfigured,
  setUberFeatureEnabled,
} from "@/lib/uber-feature";
import AsyncStorage from "@react-native-async-storage/async-storage";
import { initPurchases } from "@/hooks/use-purchases";
import { useAppOpenAd } from "@/hooks/use-app-open-ad";

const DEFAULT_WEB_INSETS: EdgeInsets = {
  top: 0,
  right: 0,
  bottom: 0,
  left: 0,
};

const DEFAULT_WEB_FRAME: Rect = {
  x: 0,
  y: 0,
  width: 0,
  height: 0,
};

export const unstable_settings = {
  anchor: "(tabs)",
};

/** Chave do cache persistido (padrão do React Query). */
const QUERY_CACHE_KEY = "REACT_QUERY_OFFLINE_CACHE";

/** Muda a cada versão do app: o cache persistido da versão anterior é descartado ao abrir. */
const CACHE_BUSTER = `v${Constants.expoConfig?.version ?? "0"}`;

/**
 * Erro de renderização não tratado: em produção, sem isto, o app fecha.
 * Mostra uma tela com "Tentar de novo" e limpa o cache local das consultas.
 */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const onRetry = async () => {
    try {
      await AsyncStorage.removeItem(QUERY_CACHE_KEY);
    } catch {}
    retry();
  };
  return (
    <View style={{ flex: 1, alignItems: "center", justifyContent: "center", padding: 24, gap: 12, backgroundColor: "#fff" }}>
      <Text style={{ fontSize: 18, fontWeight: "700", color: "#111", textAlign: "center" }}>Algo deu errado nesta tela</Text>
      <Text style={{ fontSize: 13, color: "#666", textAlign: "center" }}>{error?.message ?? "Erro inesperado"}</Text>
      <Text
        onPress={onRetry}
        style={{ marginTop: 8, color: "#fff", backgroundColor: "#0a7ea4", paddingHorizontal: 20, paddingVertical: 12, borderRadius: 12, fontWeight: "700", overflow: "hidden" }}
      >
        Tentar de novo
      </Text>
    </View>
  );
}

function MigrationGate({ children }: { children: React.ReactNode }) {
  const { state, isNeeded, isDone, runMigration } = useMigration();

  useEffect(() => {
    if (isNeeded) {
      runMigration();
    }
  }, [isNeeded, runMigration]);

  if (isDone || state === "error") {
    return <>{children}</>;
  }

  return (
      <View
          style={{
            flex: 1,
            alignItems: "center",
            justifyContent: "center",
            padding: 24,
          }}
      >
        <ActivityIndicator size="large" />
        <Text
            style={{
              marginTop: 16,
              fontSize: 16,
              textAlign: "center",
              color: "#666",
            }}
        >
          {state === "checking"
              ? "Verificando dados..."
              : "Transferindo seus dados para o servidor..."}
        </Text>
      </View>
  );
}

function NavLayout() {
  const { isAuthenticated, loading } = useAuthContext();
  const segments = useSegments();
  const router = useRouter();
  const navigationState = useRootNavigationState();

  const hasNavigatedRef = useRef(false);
  const utils = trpc.useUtils();

  // Retorna null se não conseguir consultar (mantém o fluxo padrão).
  const fetchExistingUserData = useCallback(async () => {
    try {
      const year = new Date().getFullYear();
      const years = [String(year), String(year - 1)];
      const [banks, income, expensesByYear, uberByYear] = await Promise.all([
        utils.bank.getAll.fetch(),
        utils.income.get.fetch(),
        Promise.all(years.map((y) => utils.expense.getByYear.fetch({ year: y }))),
        Promise.all(
            years.map((y) => utils.uberEarnings.getByYear.fetch({ year: y }))
        ),
      ]);
      const hasUberEarnings = uberByYear.some((list) => list.length > 0);
      const hasData =
          banks.length > 0 ||
          income != null ||
          expensesByYear.some((list) => list.length > 0) ||
          hasUberEarnings;
      return { hasData, hasUberEarnings };
    } catch (error) {
      console.warn("[Nav] Falha ao verificar dados existentes:", error);
      return null;
    }
  }, [utils]);

  useAppOpenAd();

  useEffect(() => {
    hasNavigatedRef.current = false;
  }, [isAuthenticated]);

  useEffect(() => {
    if (loading) return;
    if (!navigationState?.key) return;

    const onLoginScreen = segments[0] === "login";
    const onForgotPassword = segments[0] === "forgot-password";

    if (!isAuthenticated && !onLoginScreen && !onForgotPassword) {
      router.replace("/login");
    } else if (
        isAuthenticated &&
        onLoginScreen &&
        !hasNavigatedRef.current
    ) {
      hasNavigatedRef.current = true;

      (async () => {
        let unconfigured = await isUberFeatureUnconfigured();
        let onboardingDone = await AsyncStorage.getItem(
            "onboarding_checklist_dismissed"
        );

        // Essas flags ficam só no aparelho. Em instalação nova (ou outro
        // aparelho), um usuário que já tem dados no servidor não deve passar
        // pela configuração inicial de novo.
        if (unconfigured || onboardingDone !== "true") {
          const existing = await fetchExistingUserData();
          if (existing?.hasData) {
            await AsyncStorage.setItem("onboarding_checklist_dismissed", "true");
            onboardingDone = "true";
            if (unconfigured) {
              await setUberFeatureEnabled(existing.hasUberEarnings);
              unconfigured = false;
            }
          }
        }

        if (unconfigured) {
          router.replace("/mode-select");
        } else if (onboardingDone !== "true") {
          router.replace("/onboarding");
        } else {
          router.replace("/(tabs)");
        }
      })();
    }
  }, [
    isAuthenticated,
    loading,
    segments,
    router,
    navigationState?.key,
  ]);

  if (loading) {
    return (
        <View
            style={{
              flex: 1,
              alignItems: "center",
              justifyContent: "center",
            }}
        >
          <ActivityIndicator size="large" />
        </View>
    );
  }

  if (!isAuthenticated) {
    return (
        <>
          <Stack screenOptions={{ headerShown: false }}>
            <Stack.Screen
                name="login"
                options={{ presentation: "fullScreenModal" }}
            />
            <Stack.Screen name="forgot-password" />
            <Stack.Screen name="oauth/callback" />
            <Stack.Screen name="mode-select" />
            <Stack.Screen name="(tabs)" />
          </Stack>
          <StatusBar style="auto" />
        </>
    );
  }

  return (
      <MigrationGate>
        <Stack screenOptions={{ headerShown: false }}>
          <Stack.Screen
              name="login"
              options={{ presentation: "fullScreenModal" }}
          />
          <Stack.Screen name="oauth/callback" />
          <Stack.Screen name="mode-select" />
          <Stack.Screen name="onboarding" />
          <Stack.Screen name="bank-select" />
          <Stack.Screen name="bank/[id]" />
          <Stack.Screen name="income" />
          <Stack.Screen name="debts" />
          <Stack.Screen name="goals" />
          <Stack.Screen name="planning" />
          <Stack.Screen name="simulator" />
          <Stack.Screen name="forgot-password" />
          <Stack.Screen name="(tabs)" />
        </Stack>
        <StatusBar style="auto" />
      </MigrationGate>
  );
}

function RootLayoutInner() {
  const initialInsets =
      initialWindowMetrics?.insets ?? DEFAULT_WEB_INSETS;

  const initialFrame =
      initialWindowMetrics?.frame ?? DEFAULT_WEB_FRAME;

  const [insets, setInsets] = useState<EdgeInsets>(initialInsets);
  const [frame, setFrame] = useState<Rect>(initialFrame);

  const colors = useColors();
  const scheme = useColorScheme();

  const navTheme = {
    ...(scheme === "dark" ? DarkTheme : DefaultTheme),
    colors: {
      ...(scheme === "dark" ? DarkTheme : DefaultTheme).colors,
      background: colors.background,
    },
  };

  useEffect(() => {
    initManusRuntime();
  }, []);

  useEffect(() => {
    try {
      initPurchases();
    } catch (e) {
      console.warn("RevenueCat init error:", e);
    }
  }, []);

  const handleSafeAreaUpdate = useCallback((metrics: Metrics) => {
    setInsets(metrics.insets);
    setFrame(metrics.frame);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "web") return;
    const unsubscribe = subscribeSafeAreaInsets(handleSafeAreaUpdate);
    return () => unsubscribe();
  }, [handleSafeAreaUpdate]);

  const [queryClient] = useState(
      () =>
          new QueryClient({
            defaultOptions: {
              queries: {
                refetchOnWindowFocus: false,
                retry: 1,
                // Considera os dados "frescos" por 5 min: evita refetch a cada
                // navegação de tela. Mantém em cache por 24h para persistência.
                staleTime: 5 * 60 * 1000,
                gcTime: 24 * 60 * 60 * 1000,
              },
            },
          })
  );

  // Persiste o cache do react-query no AsyncStorage. Assim, ao reabrir o app,
  // os dados aparecem instantaneamente (do cache) enquanto atualizam em
  // segundo plano — sem tela vazia esperando o backend (que pode estar frio).
  const [persister] = useState(() =>
      createAsyncStoragePersister({ storage: AsyncStorage, key: QUERY_CACHE_KEY }),
  );

  const [trpcClient] = useState(() => createTRPCClient());

  const providerInitialMetrics = useMemo(() => {
    const metrics =
        initialWindowMetrics ?? {
          insets: initialInsets,
          frame: initialFrame,
        };

    return {
      ...metrics,
      insets: {
        ...metrics.insets,
        top: Math.max(metrics.insets.top, 16),
        bottom: Math.max(metrics.insets.bottom, 12),
      },
    };
  }, [initialInsets, initialFrame]);

  const content = (
      <GestureHandlerRootView style={{ flex: 1 }}>
        <trpc.Provider client={trpcClient} queryClient={queryClient}>
          <PersistQueryClientProvider
            client={queryClient}
            // buster: cache salvo por outra versão do app é descartado (formato das respostas pode ter mudado)
            persistOptions={{ persister, maxAge: 24 * 60 * 60 * 1000, buster: CACHE_BUSTER }}
          >
            <AuthProvider>
              <NavLayout />
            </AuthProvider>
          </PersistQueryClientProvider>
        </trpc.Provider>
      </GestureHandlerRootView>
  );

  const shouldOverrideSafeArea = Platform.OS === "web";

  return (
      <NavThemeProvider value={navTheme}>
        {shouldOverrideSafeArea ? (
            <SafeAreaProvider initialMetrics={providerInitialMetrics}>
              <SafeAreaFrameContext.Provider value={frame}>
                <SafeAreaInsetsContext.Provider value={insets}>
                  {content}
                </SafeAreaInsetsContext.Provider>
              </SafeAreaFrameContext.Provider>
            </SafeAreaProvider>
        ) : (
            <SafeAreaProvider initialMetrics={providerInitialMetrics}>
              {content}
            </SafeAreaProvider>
        )}
      </NavThemeProvider>
  );
}

export default function RootLayout() {
  return (
      <ThemeProvider>
        <RootLayoutInner />
      </ThemeProvider>
  );
}