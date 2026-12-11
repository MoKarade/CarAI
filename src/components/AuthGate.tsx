// src/components/AuthGate.tsx — Portail SSO Firebase Auth (propriétaire vérifié).

import { useEffect, useRef, useState, type ReactNode } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  getFirebaseServices,
  signInWithGoogle,
  signOutUser,
} from "@/src/services/firebaseClient";

function getExpectedOwnerUid(): string {
  return (import.meta.env.VITE_OWNER_UID ?? "").trim();
}

function getUnauthorizedReason(u: User | null): string | null {
  if (!u) return null;
  if (!u.emailVerified) {
    return "Adresse courriel non vérifiée.";
  }
  const expectedUid = getExpectedOwnerUid();
  if (expectedUid && u.uid !== expectedUid) {
    return "Accès refusé : ce compte Google n’est pas autorisé.";
  }
  return null;
}

export function AuthGate({ children }: { children: ReactNode }) {
  const services = getFirebaseServices();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(!services);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const preservedErrorRef = useRef<string | null>(null);

  useEffect(() => {
    if (!services) return;
    const unsub = onAuthStateChanged(services.auth, (u) => {
      const reason = getUnauthorizedReason(u);
      if (u && reason) {
        preservedErrorRef.current = reason;
        setError(reason);
        setUser(null);
        setReady(true);
        void signOutUser().catch(() => {});
        return;
      }
      setUser(u);
      if (u) {
        preservedErrorRef.current = null;
        setError(null);
      } else if (preservedErrorRef.current) {
        setError(preservedErrorRef.current);
        preservedErrorRef.current = null;
      }
      setReady(true);
    });
    return unsub;
  }, [services]);

  if (!services) {
    return (
      <main className="shell">
        <div className="carte carte-large">
          <h1>CarAI</h1>
          <p className="hint statut-attention">
            Configuration Firebase absente (VITE_FIREBASE_API_KEY / PROJECT_ID / APP_ID).
          </p>
        </div>
      </main>
    );
  }

  if (!ready) {
    return (
      <main className="shell">
        <div className="carte carte-large" role="status">
          <p className="hint">Vérification de session…</p>
        </div>
      </main>
    );
  }

  const expectedUid = getExpectedOwnerUid();
  const ownerOk = Boolean(
    user && user.emailVerified && (!expectedUid || user.uid === expectedUid),
  );

  if (!ownerOk) {
    async function handleSignIn() {
      setBusy(true);
      preservedErrorRef.current = null;
      setError(null);
      try {
        const signedUser = await signInWithGoogle();
        const reason = getUnauthorizedReason(signedUser);
        if (signedUser && reason) {
          preservedErrorRef.current = reason;
          setError(reason);
          setUser(null);
          await signOutUser().catch(() => {});
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : "Connexion refusée.");
      } finally {
        setBusy(false);
      }
    }

    return (
      <main className="shell">
        <div className="carte" style={{ maxWidth: "420px", margin: "4rem auto" }}>
          <h1>CarAI</h1>
          <p className="hint">
            Espace privé du véhicule. Connecte-toi avec ton compte Google propriétaire.
          </p>
          {error && (
            <p className="cl-message erreur" role="alert">
              {error}
            </p>
          )}
          <div style={{ display: "flex", gap: "0.75rem", marginTop: "1rem" }}>
            <button
              type="button"
              className="bouton-rafraichir touch-target"
              disabled={busy}
              onClick={handleSignIn}
            >
              {busy ? "Connexion…" : "Se connecter avec Google"}
            </button>
          </div>
        </div>
      </main>
    );
  }

  return <>{children}</>;
}
