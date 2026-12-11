// src/components/AuthGate.tsx — Portail SSO Firebase Auth (propriétaire vérifié).

import { useEffect, useState, type ReactNode } from "react";
import { onAuthStateChanged, type User } from "firebase/auth";
import {
  getFirebaseServices,
  signInWithGoogle,
  signOutUser,
} from "@/src/services/firebaseClient";

export function AuthGate({ children }: { children: ReactNode }) {
  const services = getFirebaseServices();
  const [user, setUser] = useState<User | null>(null);
  const [ready, setReady] = useState(!services);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!services) return;
    const unsub = onAuthStateChanged(services.auth, (u) => {
      setUser(u);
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

  if (!user || !user.emailVerified) {
    async function handleSignIn() {
      setBusy(true);
      setError(null);
      try {
        await signInWithGoogle();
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
          {user && !user.emailVerified && (
            <p className="cl-message erreur" role="alert">
              Adresse courriel non vérifiée.
            </p>
          )}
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
            {user && (
              <button
                type="button"
                className="bouton-rafraichir touch-target"
                onClick={() => void signOutUser()}
              >
                Déconnexion
              </button>
            )}
          </div>
        </div>
      </main>
    );
  }

  return <>{children}</>;
}
