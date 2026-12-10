// Load environment variables with proper priority (system > .env)
import "./scripts/load-env.js";
import type { ExpoConfig } from "expo/config";

/**
 * Bundle ID rules:
 * - Only letters, numbers and dots
 * - Each segment must start with a letter (Android requirement)
 */


const rawIosBundleId = "com.orgenyx";
const rawAndroidPackage = "com.orgenyx.controlegastos";

const normalizeBundleId = (rawBundleId: string) =>
  rawBundleId
    .replace(/[-_]/g, ".")
    .replace(/[^a-zA-Z0-9.]/g, "")
    .replace(/\.+/g, ".")
    .replace(/^\.+|\.+$/g, "")
    .toLowerCase()
    .split(".")
    .map((segment) =>
      /^[a-zA-Z]/.test(segment) ? segment : "x" + segment
    )
    .join(".") || "space.manus.app";

const iosBundleId = normalizeBundleId(rawIosBundleId);
const androidPackage = normalizeBundleId(rawAndroidPackage);

// Deep link scheme baseado no timestamp final
const timestamp = iosBundleId.split(".").pop()?.replace(/^t/, "") ?? "";
const schemeFromBundleId = `manus${timestamp}`;

const config: ExpoConfig = {
  name: "Orgenyx",
  slug: "controle-gastos-app",

  // 🔢 Versão visível ao usuário
  version: "2.2.0",

  // 🔥 IMPORTANTE PARA EAS UPDATE (boa prática)
  runtimeVersion: {
    policy: "appVersion",
  },

  updates: {
    url: "https://u.expo.dev/fba3145b-33ac-45a7-97b9-beb3c022e06b",
  },

  extra: {
    eas: {
      projectId: "fba3145b-33ac-45a7-97b9-beb3c022e06b",
    },
  },

  orientation: "portrait",
  icon: "./assets/images/icon.png",
  scheme: schemeFromBundleId,
  userInterfaceStyle: "automatic",
  newArchEnabled: true,

  ios: {
    supportsTablet: true,
    bundleIdentifier: iosBundleId,
    buildNumber: "21",
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
    },
  },

  android: {
    package: androidPackage,

    // 🔢 OBRIGATÓRIO PARA PLAY STORE
    versionCode: 9,

    adaptiveIcon: {
      backgroundColor: "#E6F4FE",
      foregroundImage: "./assets/images/android-icon-foreground.png",
      backgroundImage: "./assets/images/android-icon-background.png",
      monochromeImage: "./assets/images/android-icon-monochrome.png",
    },

    edgeToEdgeEnabled: true,
    predictiveBackGestureEnabled: false,

    permissions: ["POST_NOTIFICATIONS"],

    intentFilters: [
      {
        action: "VIEW",
        autoVerify: true,
        data: [
          {
            scheme: schemeFromBundleId,
            host: "*",
          },
        ],
        category: ["BROWSABLE", "DEFAULT"],
      },
    ],
  },

  web: {
    bundler: "metro",
    output: "static",
    favicon: "./assets/images/favicon.png",
  },

  plugins: [
    "expo-router",

    [
      "react-native-google-mobile-ads",
      {
        // Keep native app IDs available while Expo evaluates app.config.ts.
        // EAS profile env values are loaded later in some config-resolution paths.
        androidAppId:
          process.env.EXPO_PUBLIC_ADMOB_ANDROID_APP_ID ??
          "ca-app-pub-6632812168210069~8756904139",
        iosAppId:
          process.env.EXPO_PUBLIC_ADMOB_IOS_APP_ID ??
          "ca-app-pub-6632812168210069~8921012511",
      },
    ],

    [
      "expo-splash-screen",
      {
        backgroundColor: "#ffffff",
        dark: {
          backgroundColor: "#000000",
        },
        ios: {
          backgroundColor: "#ffffff",
          dark: {
            backgroundColor: "#000000",
          },
        },
        android: {
          image: "./assets/images/splash-icon.png",
          imageWidth: 200,
          resizeMode: "contain",
          backgroundColor: "#ffffff",
          dark: {
            backgroundColor: "#000000",
          },
        },
      },
    ],

    [
      "expo-build-properties",
      {
        ios: {
          deploymentTarget: "16.4",
        },
        android: {
          buildArchs: ["armeabi-v7a", "arm64-v8a"],
          minSdkVersion: 24,
        },
      },
    ],
  ],

  experiments: {
    typedRoutes: true,
    reactCompiler: true,
  },
};

export default config;
