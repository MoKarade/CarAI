// src/services/firebaseClient.ts — Firebase Auth SSO, App Check & Firestore (`databases/carai`).

import { initializeApp, getApps, type FirebaseApp } from "firebase/app";
import {
  initializeAppCheck,
  ReCaptchaEnterpriseProvider,
  type AppCheck,
} from "firebase/app-check";
import {
  browserLocalPersistence,
  getAuth,
  getRedirectResult,
  GoogleAuthProvider,
  setPersistence,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type Auth,
  type User,
} from "firebase/auth";
import { getFirestore, type Firestore } from "firebase/firestore";

export const DEFAULT_FIRESTORE_DB_ID = "carai";

export interface FirebaseEnvConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket?: string;
  messagingSenderId?: string;
  appId: string;
  firestoreDbId: string;
  recaptchaSiteKey?: string;
}

export function readFirebaseEnvConfig(): FirebaseEnvConfig | null {
  const apiKey = (import.meta.env.VITE_FIREBASE_API_KEY ?? "").trim();
  const authDomain = (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN ?? "").trim();
  const projectId = (import.meta.env.VITE_FIREBASE_PROJECT_ID ?? "").trim();
  const appId = (import.meta.env.VITE_FIREBASE_APP_ID ?? "").trim();
  if (!apiKey || !authDomain || !projectId || !appId) return null;

  return {
    apiKey,
    authDomain,
    projectId,
    storageBucket: (import.meta.env.VITE_FIREBASE_STORAGE_BUCKET ?? "").trim() || undefined,
    messagingSenderId:
      (import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID ?? "").trim() || undefined,
    appId,
    firestoreDbId: (import.meta.env.VITE_FIRESTORE_DB_ID ?? DEFAULT_FIRESTORE_DB_ID).trim() || DEFAULT_FIRESTORE_DB_ID,
    recaptchaSiteKey: (import.meta.env.VITE_FIREBASE_RECAPTCHA_SITE_KEY ?? "").trim() || undefined,
  };
}

let cachedServices: {
  app: FirebaseApp;
  auth: Auth;
  db: Firestore;
  appCheck: AppCheck | null;
} | null = null;

export function getFirebaseServices() {
  if (cachedServices) return cachedServices;
  const cfg = readFirebaseEnvConfig();
  if (!cfg) return null;

  const app =
    getApps()[0] ??
    initializeApp({
      apiKey: cfg.apiKey,
      authDomain: cfg.authDomain,
      projectId: cfg.projectId,
      storageBucket: cfg.storageBucket,
      messagingSenderId: cfg.messagingSenderId,
      appId: cfg.appId,
    });

  let appCheck: AppCheck | null = null;
  if (cfg.recaptchaSiteKey && typeof window !== "undefined") {
    try {
      appCheck = initializeAppCheck(app, {
        provider: new ReCaptchaEnterpriseProvider(cfg.recaptchaSiteKey),
        isTokenAutoRefreshEnabled: true,
      });
    } catch {
      appCheck = null;
    }
  }

  const auth = getAuth(app);
  void setPersistence(auth, browserLocalPersistence).catch(() => {});
  if (typeof window !== "undefined") {
    void getRedirectResult(auth).catch(() => {});
  }
  const db = getFirestore(app, cfg.firestoreDbId);
  cachedServices = { app, auth, db, appCheck };
  return cachedServices;
}

export async function signInWithGoogle(): Promise<User | null> {
  const services = getFirebaseServices();
  if (!services) return null;
  const provider = new GoogleAuthProvider();
  try {
    const cred = await signInWithPopup(services.auth, provider);
    return cred.user;
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code ?? "";
    if (
      code === "auth/popup-blocked" ||
      code === "auth/operation-not-supported-in-this-environment" ||
      code === "auth/cancelled-popup-request" ||
      code === "auth/web-storage-unsupported"
    ) {
      await signInWithRedirect(services.auth, provider);
      return null;
    }
    throw err;
  }
}

export async function signOutUser(): Promise<void> {
  const services = getFirebaseServices();
  if (!services) return;
  await signOut(services.auth);
}

export async function getOwnerIdToken(): Promise<string | null> {
  const services = getFirebaseServices();
  const user = services?.auth.currentUser;
  if (!user) return null;
  return user.getIdToken();
}
