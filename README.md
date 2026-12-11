# CarAI

Suivi complet d'un véhicule électrique (Toyota bZ XLE AWD 2026) : état de la batterie,
charge, position, odomètre, verrouillage, historique d'entretien, vue 3D Three.js et
suivi du bail.

Application unifiée de l'écosystème Firebase Hosting + Firestore (`databases/carai`) +
Cloud Run (`carai-proxy`).

## Architecture

- **Frontend SPA** (`src/`) : React 19 + Vite 8 + Tailwind 4 + Three.js (`VueVoiture3D`
  chargée en différé) + Firebase Auth SSO + App Check + lecture directe Firestore `carai`.
- **Proxy Cloud Run** (`cloudrun/proxy/`) : Node 24 (`node:24-alpine`, non-root, zéro
  dépendance npm runtime via `engines.bundle.mjs` et `mcp-core/`) gérant les webhooks
  Smartcar/Toyota OTP, les crons, Smartcar Connect, les exports chiffrés/CSV, les
  commandes véhicule et le serveur MCP OAuth 2.1 (6 outils composites).
- **Base Firestore (`carai`)** : `config/{key}`, `snapshotMonths/{AAAA-MM}`,
  `latestState/current`, `serviceHistory/{dedupeKey}`, `commandsLog/{id}`,
  `webhookDeliveries/{eventId}`, `pollRuns/{AAAA-MM}`, `geocodeCache/{lat4_lng4}`,
  `otpCodes/{id}`. Lecture croisée bail/kilométrage sur `financeai` et `driveai`.

## Honnêteté des données (No Fake Data)

- Distinction stricte `mesure` vs `estime` et `recordedAt` vs `receivedAt`.
- Aucune valeur inconnue remplacée par `0` (`null` reste `null`).
- Géolocalisation MCP anonymisée à ~1 km hors des lieux nommés enregistrés.
- Commandes MCP protégées par triple verrou (`MCP_ENABLE_COMMANDS=true`, scope
  `carai:command`, jeton de confirmation 120 s).

## Commandes

```bash
npm install
node cloudrun/proxy/build-engines.mjs
npm run typecheck
npm run lint
npm run test
npm run build
```
