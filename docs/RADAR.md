# Radar des nouveaux tokens Solana — v1.1

Conception d'architect (2026-11-26), branche `feat/radar-v1.1`. Fait foi pour les tâches R1 à R9 de
`docs/PROGRESS.md` (section « v1.1 — Radar »). Contrats : `libs/shared/contracts/src/lib/radar/`.

## 1. Objectif et règles produit (décisions de l'utilisateur, non négociables)

- Liste **purement informative** des tokens Solana récents, **triée par date de découverte décroissante**.
  Jamais de tri ni de mise en avant par prix, volume, variation, market cap ou « potentiel ». Le contrat ne
  transporte **aucun** prix, volume, market cap ni variation (seule la liquidité figure, comme contrôle de sécurité).
- Pour chaque token : verdict Raijin (Sain / Prudence / Danger, icône + mot) et contrôles clés (autorité de mint,
  autorité de freeze, liquidité et LP, concentration des holders, rapport RugCheck).
- **Pro et essai Pro uniquement**. Gratuit et visiteur : écran d'accroche vers le Pro, **sans aucune donnée**
  (l'API répond 403 `RADAR_PLAN_REQUIRED` ; la page n'appelle que `GET radar/access`).
- **Sans Helius** : découverte DexScreener, contrôles RugCheck, cache mutualisé. Helius reste réservé aux
  analyses à la demande. Aucun appel au RPC public Solana non plus (il sert de repli aux analyses sans clé).
- Verdict par `@raijin/shared-risk-engine` **inchangé** (déterministe), instance
  `createRiskEngine({ notEvaluated: RADAR_NOT_EVALUATED_CHECK_IDS })` (règle D3 existante). Un contrôle sans donnée
  est affiché « Non vérifié », jamais deviné.
- Un clic sur une ligne ouvre l'analyse complète existante `/analyse/<mint>` (quota normal, voie interactive).
- Lecture seule on-chain, aucune signature ni swap. Mention `RADAR_DISCLAIMER` visible (« … Pas un conseil en
  investissement. »). Vocabulaire interdit : `RADAR_FORBIDDEN_WORDS` (opportunité, top, acheter, achat, pépite,
  gem, moon, gain, rentable, hot, trending, tendance, meilleur…), vérifié par test (contrat + DOM).
  Conséquence : on écrit « 10 premiers holders », jamais « top 10 », dans tout texte du radar.

## 2. Sources et limites (vérifiées le 2026-11-26)

| Source | Endpoint | Débit officiel | Usage radar | Remarques |
|---|---|---|---|---|
| DexScreener | `GET /token-profiles/latest/v1` | 60 req/min | Découverte (30 derniers profils, toutes chaînes ; ≈ 25 Solana par appel) | Aucune date dans la réponse ; les profils (« Enhanced Token Info ») sont **payés par les projets** : couverture **partielle et biaisée**, à dire à l'écran (§9). `Cache-Control: max-age=60`. |
| DexScreener | `GET /community-takeovers/latest/v1` | 60 req/min | Découverte (reprises communautaires, ≈ 12 Solana) | Champ `claimDate`. |
| DexScreener | `GET /tokens/v1/solana/{≤30 mints}` | 300 req/min | Paire principale : `dexId`, `pairAddress`, `pairCreatedAt`, `liquidity.usd` | Courbe pump.fun (`dexId: pumpfun`) : `liquidity.usd` absent (normal). |
| DexScreener | `/token-boosts/*`, `/ads/latest/v1` | — | **Exclus** | Promotions payantes : contraires à la neutralité. |
| RugCheck | `GET /v1/tokens/{mint}/report` (sans clé) | `x-rate-limit-limit: 15` par fenêtre d'**≈ 1 s** (mesuré, voir §2 bis) | Contrôles : `token.mintAuthority`, `token.freezeAuthority`, `tokenProgram`, `token_extensions` (permanentDelegate, transferHook, nonTransferable, transferFeeConfig), `tokenMeta.mutable`, `topHolders` (20, `owner`, `pct`, `insider`), `markets[].lp.lpLockedPct`, `creator`, `creatorTokens`, `score_normalised`, `risks`, `rugged`, `detectedAt` | Rapport ≈ 20 Ko pour un token récent ; repli `report/summary` déjà codé si trop gros. |
| RugCheck | `GET /v1/stats/new_tokens` | idem | Non utilisé en v1.1 (10 mints bruts sans liquidité) | Piste si la couverture DexScreener est jugée trop faible (point ouvert O2). |
| RugCheck | `POST /v1/bulk/tokens/*` | — | Non utilisé | Exige une clé API (compte RugCheck) : « À brancher » éventuel. |
| GeckoTerminal | `new_pools` | 10 req/min, **déjà consommés** par les analyses | Exclu | — |
| Jupiter | devis de vente | — | Exclu (contrôle `sell_simulation` = « Non vérifié · fait par l'analyse complète ») | Point ouvert O3. |

### 2 bis. Mesure de la limite RugCheck (O5, 2026-11-26, solana-data)

Protocole prudent, **9 requêtes au total** sur `GET /v1/tokens/{mint}/report/summary` (BONK), jamais de rafale :
3 requêtes espacées de 6 s, puis des paires espacées de 1,5 s, 0,3 s et 3 s (≈ 8 s entre les séries).

| Écart avec la requête précédente | `x-rate-limit-remaining` |
|---|---|
| premier appel, 6 s, 6 s | 14, 14, 14 |
| 1,85 s | 14 |
| 0,65 s | **13** |
| 3,2 s | 14 |

Conclusion : 15 requêtes par fenêtre d'environ **1 seconde** (fenêtre glissante ou fixe d'1 s, par IP), aucune
en-tête de reset ni de `Retry-After` observée hors 429. Aucun quota journalier n'est annoncé, mais rien ne l'exclut.
Décision : `RADAR_RUGCHECK_PER_MIN` reste à **6** (0,1 req/s, moins de 1 % de la limite mesurée, la file
`UpstreamGate` des analyses restant à 1 req/s), le radar cédant la place si cette file n'est pas vide. Constantes :
`RADAR_RUGCHECK_PER_MIN_DEFAULT`, `RADAR_DEXSCREENER_PER_MIN_DEFAULT` (`libs/api/solana/src/lib/radar/rate-limiter.ts`).
Le rapport complet pour un token récent pèse 12 à 14 Ko ; un token trop récent peut répondre `400 « unable to
generate report »` (traité comme « donnée absente », pas comme une panne).
Fixtures du radar : `node libs/api/solana/scripts/record-radar-fixtures.mjs` (manuel, jamais en CI ; 3 appels
DexScreener espacés de 2 s et 6 rapports RugCheck espacés de 4 s, aucun 429 observé).

CGU : DexScreener (API Terms) autorise l'usage commercial, licence révocable, interdit de **mettre l'API à
disposition de tiers** : le radar n'expose que des données dérivées (verdict, contrôles) à des utilisateurs
connectés, jamais un flux brut ni une API publique. CGU RugCheck : vérifiées par ops-chrome le 2026-11-28
(docs/OPS-LOG.md, section « 2026-11-28 — CGU RugCheck ») : conclusion **« non précisé »** (certificat de rugcheck.xyz
expiré, API sans conditions publiées). En attendant : attribution « Données RugCheck » + lien par token sur le radar
(`3298054`, `0fe4137`) et coupe-circuit `RADAR_ENABLED`. Relecture du 2026-11-29 (docs/OPS-LOG.md, section
« 2026-11-29 — CGU RugCheck (suite) ») : pas de CGU propres à rugcheck.xyz, API commercialisée par FluxRPC dont les
CGU n'interdisent pas l'usage commercial, intégration dans un produit explicitement proposée.

**Radar coupé par défaut en production (décision D3 du relecteur, docs/REVIEW.md).** Un seul drapeau,
`RADAR_ENABLED`, lu strictement : seule la valeur `1` ouvre le radar (`isRadarFlagOn`,
`libs/shared/contracts/src/lib/radar/radar-flag.ts`) ; vide, `0`, `true` ou toute autre valeur le coupent. Sans
valeur : **coupé en production** (et en test), ouvert en développement (`loadConfig`, `libs/api/core`). Radar coupé :
- jobs `radar-discover` / `radar-check` non planifiés et sans effet s'ils tournent encore : **aucun appel** RugCheck
  ni DexScreener (collecteur indisponible) ; la purge continue ;
- `GET radar` → 404 `RADAR_DISABLED` (message neutre), vérifié **avant** la session et le plan (`RadarEnabledGuard`,
  puis `RadarAccessService.requireAccess`) : aucun instantané servi, un Pro ne lit jamais « fait partie du plan Pro » ;
- `GET radar/access` → `enabled: false`, `allowed: false` ;
- droit `radar` retiré des droits effectifs des 4 origines (Gratuit, essai, abonnement, Pro offert) par
  `withRadarAvailability` dans `planPolicyLimits` : `GET billing/plans` et `GET billing/subscription` le suivent ;
  aucun prix ne change ;
- la landing (même variable, au build) retire la ligne et la FAQ du radar.

Condition d'activation de D3 (accord écrit de RugCheck **ou** CGU lues compatibles, consignés dans docs/OPS-LOG.md) :
**remplie** d'après docs/OPS-LOG.md du 2026-11-29. L'activation reste une décision de l'utilisateur :
`RADAR_ENABLED=1` dans `infra/.env` du VPS (API et landing), puis la variable GitHub `RAIJIN_RADAR_ENABLED=1` pour
la landing construite en CI (docs/DEPLOY.md A17). Toute réponse externe reste **hostile** (ARCHITECTURE §9.8) :
Zod tolérant (`lenientArray`), textes nettoyés (`sanitizeUntrustedText`), URLs reconstruites côté serveur à partir
du mint/de la paire validés (jamais copiées d'une réponse), aucune image affichée (les champs `icon`, `header`,
`openGraph`, `links`, `description` de DexScreener sont **ignorés**).

## 3. Couverture des 9 contrôles sans Helius

| Contrôle | Donnée | Source | Si absente |
|---|---|---|---|
| Autorité de mint / freeze | `token.mintAuthority` / `freezeAuthority` (+ `token_extensions` si Token-2022) | RugCheck | `mintAccount: null` → règle D1 : **pas de verdict** (`assessment.status: pending`) |
| Liquidité | `liquidity.usd` (DexScreener) + `lpLockedPct` du marché principal, courbe pump.fun = 100 % | DexScreener + RugCheck (`digestRugCheckReport` existant) | « Non vérifié · source indisponible » |
| Concentration des holders | `topHolders` hors pools, coffres et comptes connus (exclusions existantes) | RugCheck | idem |
| Métadonnées modifiables | `tokenMeta.mutable` | RugCheck | idem |
| Âge | `poolCreatedAt` = `pairCreatedAt` ; `tokenCreatedAt: null` (exigerait Helius) | DexScreener | idem |
| Historique du créateur | `creator`, `creatorTokens` (même logique que `FactsCollector.creator`) | RugCheck | idem |
| Rapport RugCheck | score, `rugged`, risques | RugCheck | idem |
| Revente possible | — | — | « Non vérifié · vérifié par l'analyse complète » (`not_in_radar`, D3) |

Mint/freeze ne sont **jamais** déduits d'un champ absent : seule une clé présente à `null` vaut « révoquée ».
Token-2022 sans objet `token_extensions` → `mintAccount: null` (pas de verdict). Les tokens très récents
déclenchent presque toujours `POOL_VERY_NEW` (Prudence) : c'est le comportement honnête attendu, documenté à l'écran.

## 4. Flux de données

```
job radar-discover (BullMQ, toutes les RADAR_DISCOVER_SECONDS)
  DexScreener profiles + takeovers → filtre chainId=solana, mint valide, pas déjà connu
  → plafond RADAR_MAX_NEW_PER_HOUR → INSERT RadarEntry (discoveredAt = now, status=NEW)
job radar-check (toutes les RADAR_CHECK_SECONDS, concurrence 1)
  sélectionne ≤ RADAR_CHECKS_PER_TICK entrées dues (NEW, puis recontrôles +1 h et +6 h), plus anciennes d'abord
  → DexScreener tokens/v1 par lots de 30 → RugCheck report (débit radar dédié)
  → RadarFactsCollector (api-solana) → RiskFacts → evaluateRadar (risk-engine, notEvaluated)
  → UPDATE RadarEntry (facts, assessment, engineVersion, nextCheckAt) → reconstruit l'instantané
instantané : Redis raijin:radar:snapshot:v1 (liste triée, TTL 2 × période) + ETag
GET /api/v1/radar → droits (resolvePlanPolicy) → Redis, sinon Postgres → page par curseur
```

Aucune action utilisateur ne déclenche d'appel externe : la route ne fait que lire.

## 5. Modèle de données et cache

- **Postgres** (migration unique, nestjs-api) : table `RadarEntry` { `mint` (PK), `discoveredAt` (index desc),
  `discoverySource`, `status` (NEW | CHECKED | PENDING | EXPIRED), `pairAddress`, `dexId`, `poolCreatedAt`,
  `liquidityUsd`, `name`, `symbol` (nettoyés), `facts` Json (RiskFacts, rejouables par le banc), `assessment` Json,
  `engineVersion`, `checkCount`, `lastCheckedAt`, `nextCheckAt` (index), `lastErrorCode` }. Purge quotidienne
  (job `maintenance` existant) des entrées de plus de `RADAR_RETENTION_DAYS` (7). Aucune donnée personnelle.
- **Redis** (préfixe `raijin:` posé par la connexion) : `radar:snapshot:v1` (JSON validé par
  `radarListResponseSchema` sans pagination, TTL 600 s), `radar:lock:check` et `radar:lock:discover`
  (`SET NX PX`), `radar:rl:rugcheck:<minute>` et `radar:rl:dexscreener:<minute>` (compteurs, TTL 120 s),
  `radar:breaker:<source>` (ouvert jusqu'à, TTL), `radar:seen:<mint>` inutile (la PK Postgres déduplique).
- Curseur opaque base64url de `discoveredAt|mint` (comme `pageCursorSchema`).

## 6. Jobs et fréquences (valeurs par défaut, configuration Zod `RADAR_*`)

| Variable | Défaut | Rôle |
|---|---|---|
| `RADAR_ENABLED` | vide : coupé en production et en test, ouvert en développement ; seule `1` ouvre | Drapeau D3 (§2) : coupé → jobs non planifiés, `GET radar` 404 `RADAR_DISABLED`, droit `radar` retiré |
| `RADAR_DISCOVER_SECONDS` | 120 | 2 appels DexScreener par passe (≈ 1/min, limite 60/min) |
| `RADAR_CHECK_SECONDS` | 60 | Passe de contrôle |
| `RADAR_CHECKS_PER_TICK` | 4 | RugCheck au plus 4/min pour le radar |
| `RADAR_MAX_NEW_PER_HOUR` | 60 | Plafond d'entrées (au-delà : ignorées, compteur `JobRun.details.skipped`) |
| `RADAR_RECHECK_AFTER_MINUTES` | `60,360` | Recontrôles (autorités, holders, LP) |
| `RADAR_WINDOW_HOURS` | 24 | Fenêtre affichée (puis `EXPIRED`) |
| `RADAR_REFRESH_MINUTES` | 5 | Fréquence annoncée à l'écran |
| `RADAR_RUGCHECK_PER_MIN` | 6 | Débit radar maximal vers RugCheck (en plus du seau existant des analyses) |
| `RADAR_RETENTION_DAYS` | 7 | Purge |

Files : nouvelle file `radar` (`radar-discover`, `radar-check`) dans le runtime BullMQ existant
(`libs/api/alerts/src/lib/jobs`), concurrence 1, `jobId` déterministe par créneau, journal `JobRun`.
Volume maximal : 60 nouvelles entrées/h × 3 contrôles = 180 rapports RugCheck/h (3/min), DexScreener < 5 appels/min.

## 7. Contrat d'API (`/api/v1`, contrats `radar/`)

- `GET radar/access` (session facultative) → `RadarAccessResponse` { `enabled`, `allowed`, `windowHours`, `refreshMinutes` } (`allowed` toujours `false` si `enabled` est `false`).
- `GET radar?cursor&limit&verdict` (session obligatoire ; `radarListQuerySchema` strict, **aucun paramètre de tri**)
  → `RadarListResponse` { `items` (≤ 50, triés `discoveredAt` desc puis `mint`), `nextCursor`, `meta` { `status`
  ok | degraded | paused, `refreshedAt`, `nextRefreshAt`, `windowHours`, `refreshMinutes`, `sources[]` } }.
  Radar coupé → 404 `RADAR_DISABLED` (avant tout autre contrôle) ; Gratuit → 403 `RADAR_PLAN_REQUIRED`. Throttler par utilisateur (60/min) ; en-tête `Cache-Control: private, no-store` (aucune donnée Pro gardée par le navigateur ; rafraîchissement piloté par `meta.nextRefreshAt`).
- Droits : `resolvePlanPolicy` (Pro, essai Pro actif, cadeau admin) relu à chaque requête ; aucune règle dupliquée.
- Le radar ne consomme aucun quota d'analyse ; le clic vers `/analyse/<mint>` consomme le quota normal.

## 8. Garde-fous de coût et de quota

1. **0 crédit Helius** : le collecteur radar n'a pas accès aux clients Helius ni RPC (injection limitée à
   `DexScreenerClient` et `RugCheckClient`) ; test qui échoue si un client RPC est appelé.
2. **Débit dédié et partagé** : compteurs Redis par minute (`RADAR_RUGCHECK_PER_MIN`, DexScreener ≤ 30/min) en plus
   des `UpstreamGate` en mémoire ; le radar cède la place : passe sautée si la file RugCheck des analyses n'est pas vide.
   Redis configuré mais en panne : aucun appel (plafond refusé, coupe-circuit considéré ouvert) ; le repli mémoire par
   processus est réservé au développement et aux tests sans Redis.
3. **Coupe-circuit** par source (`radar:breaker:<source>`) : 3 échecs ou un 429 → ouvert 10 min (respect de
   `Retry-After`), entrées marquées `pending: source_unavailable`, `meta.status: degraded`.
4. **Plafonds** : entrées par heure, contrôles par passe, fenêtre 24 h, 3 contrôles par token au total.
5. **Dégradé propre** : source en panne → dernier instantané servi (`degraded`), jamais d'erreur 5xx pour une
   source externe ; Redis absent → lecture Postgres ; radar coupé (`RADAR_ENABLED` différent de `1`) → 404 `RADAR_DISABLED` (§2, décision D3).
6. **Observabilité** : `JobRun.details` { découverts, ignorés (plafond), contrôlés, en attente, codes d'erreur }, page
   Santé de l'admin (statut des jobs radar), alerte admin si aucun rafraîchissement réussi depuis 30 min.

## 9. Écrans et états UI (`libs/web/feature-radar`, route `/radar`)

Mobile first 320 → 1440, tokens `libs/brand` uniquement, composants `web-ui` (VerdictBadge, Skeleton…).
- **En-tête** : titre « Radar des nouveaux tokens », `RADAR_DISCLAIMER`, « Mis à jour il y a N min », phrase de
  couverture : « Tokens Solana récents ayant publié un profil sur DexScreener. La liste n'est pas exhaustive. »
- **Ligne** : nom et symbole (avec mention non fiable comme ailleurs), adresse tronquée, « découvert il y a … »,
  DEX, VerdictBadge (ou « Contrôles en attente »), 5 puces de contrôles clés (icône + mot, « Non vérifié » avec
  motif), lien vers `/analyse/<mint>` (« Voir l'analyse complète »), lien de source (page publique). Filtre par
  verdict facultatif (chips). Pas de tri, pas de prix, pas de graphe.
- **États** : chargement (squelettes de 5 lignes), vide (« Aucun nouveau token dans les dernières 24 h »), erreur
  réseau (message `web-data-access`, bouton Réessayer), dégradé (bandeau `meta.status: degraded`, sources en
  cause), en pause (bandeau neutre), Gratuit/visiteur (écran d'accroche : Rai, ce que montre le radar, bouton essai
  ou Pro, `trialOfferText`, **aucune ligne factice**), fin de liste (« Plus ancien que 24 h : hors du radar »).
- Navigation : entrée « Radar » dans la barre (badge « Pro »), ordre décidé par ui-mobile-first.
- Sain affiché avec `SAFE_VERDICT_REMINDER` et « 8 contrôles sur 9 ».

## 10. Conformité

- Vocabulaire : `findForbiddenRadarWords` sur tous les textes du radar (contrat, app, landing, e-mails) + test DOM.
- Mention visible en haut et en bas ; aucune urgence (« vite », compte à rebours), aucune notification push radar en v1.1.
- Landing et tarifs (seo-astro) : une ligne « Radar des nouveaux tokens (informatif) » dans la liste Pro, même ton.
- RGPD : aucune donnée utilisateur stockée par le radar ; mesure d'audience : compteurs internes agrégés `radar_views` et `radar_teaser_views` (comptés côté serveur sur `GET radar/access`, sans utilisateur, mint ni cookie), affichés dans l'admin Produit ; pas de GA4 dans l'app (GA4 réservé à la landing).

## 11. Plan de tests

- **Contrats** (fait) : tri, motif « non vérifié », liste blanche des liens, pas de paramètre de tri, vocabulaire.
- **solana-data** (Jest, fixtures enregistrées) : parsing profils/takeovers/tokens/rapport (réponses tronquées,
  champs absents, textes hostiles), construction des RiskFacts (clé absente ≠ `null`, Token-2022 sans extensions →
  pas de verdict), 0 appel RPC/Helius, verdict identique au moteur pour des faits donnés (déterminisme).
- **nestjs-api** (Jest + api-e2e avec `JOBS_TEST_TRIGGER=1`, base `raijin_radar`, Redis base 3, `BULLMQ_PREFIX=raijin-radar`) :
  Gratuit 403, Pro et essai 200, pagination stable, plafonds, coupe-circuit, dégradé, purge, aucune requête externe
  sur `GET radar`.
- **test-e2e** (Playwright) : 320/375/768/1024/1440, axe sans violation, états (chargement, vide, erreur, dégradé,
  Gratuit), clic → `/analyse/<mint>`, recherche des mots interdits dans le DOM, captures `docs/screenshots/v1.1/`,
  Lighthouse mobile ≥ 95 sur `/radar` (route lazy, pas d'ajout au bundle initial).
- **security-reviewer** : SSRF, textes hostiles, liens, droits, absence de fuite de données vers le Gratuit, débits.

## 12. Critères d'acceptation

1. `pnpm nx run-many -t lint typecheck test build --parallel=1` vert ; api-e2e et web-e2e radar verts.
2. Gratuit : aucune donnée de token dans le réseau ni le DOM ; Pro/essai : liste triée par date.
3. Compteurs Helius inchangés après 1 h de radar (test e2e avec horloge et faux clients).
4. Source coupée : liste servie, bandeau dégradé, aucun 5xx.
5. Aucun mot de `RADAR_FORBIDDEN_WORDS` dans l'app, la landing et les e-mails liés au radar.
6. Captures 320 et 1440 pour chaque état ; Lighthouse mobile `/radar` ≥ 95.

## 13. Environnement de dev (worktree)

Migration testée **uniquement** sur `raijin_radar` (même serveur Postgres, port 5433) en passant `DATABASE_URL`
dans la commande (jamais en modifiant `.env`) ; Redis : `REDIS_URL=redis://localhost:6380/3` et
`BULLMQ_PREFIX=raijin-radar`. `NX_DAEMON=false`, `--parallel=1`.
