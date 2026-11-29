# Raijin Shield v1.1 — radar des nouveaux tokens et bot Telegram

Deux nouveautés au-dessus de la v1.0 déjà dans `main` : un **radar** purement informatif des tokens Solana récents (réservé au Pro et à l'essai, **coupé par défaut en production**) et un **bot Telegram** qui analyse un token directement dans Telegram. Lecture seule on-chain : aucune signature, aucun swap, aucune clé privée. **Pas un conseil en investissement.**

Relecture finale indépendante : **VALIDÉE au tour 6** (`docs/REVIEW.md`, commit `97d6038`), après application des décisions du relecteur du 2026-11-29 (Dependabot, anti-spam de la liaison, radar coupé en prod).

## Ce que contient la v1.1

- **Radar** (`/radar`) : tokens récents triés par date uniquement, verdict Raijin et contrôles clés, filtre par verdict. Données DexScreener + RugCheck, **sans Helius**, cache mutualisé, plafonds. Mention « Données RugCheck et DexScreener » et lien « Voir sur RugCheck » sur chaque carte.
  - **Drapeau unique `RADAR_ENABLED`** (seule la valeur `1` ouvre) : coupé, l'API répond 404 `RADAR_DISABLED`, les jobs ne collectent rien, l'app masque l'entrée et redirige `/radar` vers `/analyse`, la landing ne le mentionne nulle part (tarifs, FAQ, CGU) ; aucun prix ne change.
  - Garde-fou de déploiement : la prod refuse de se déployer si la landing et l'API n'ont pas la même valeur.
- **Bot Telegram** (grammY) : `/scan`, `/watch` · `/unwatch` · `/watchlist`, `/alerts`, `/lang`, `/forget`, mode groupe avec `/autoscan`, FR/EN, anti-spam.
  - Liaison au compte depuis l'écran Compte avec **confirmation par bouton** (e-mail masqué `g•••@gmail.com`) ; jeton à usage unique, 5 min ; un clic valide ne compte pas dans l'anti-spam, les faux appuis sont plafonnés.
  - Alertes Telegram : immédiates pour le Pro, 10 min plus tard pour le Gratuit ; bot bloqué → alertes coupées.
  - Routes internes `/api/v1/internal/bot/*` protégées par jeton de service, jamais servies par Traefik.
- **Clé API RugCheck facultative** `RUGCHECK_API_KEY` (FluxRPC) : envoyée seulement en en-tête `X-API-KEY`, en HTTPS, vers l'hôte RugCheck ; jamais dans les URL, journaux ou erreurs.
- **Données personnelles** : export RGPD avec le compte Telegram, suppression avec le compte Raijin, purge des comptes non liés inactifs depuis 90 jours.
- **Admin** : carte « Bot Telegram » dans l'écran Produit, compteurs du radar ; clics publics filtrés et dédoublonnés ; message « session expirée » fiable même avec des requêtes simultanées.
- **Infra et dépendances** : service `raijin-bot` ; Postgres reste en 17.12 (la montée en 19 cassait la pile, annulée) ; Redis 8.12.0 (PR #3) et 7 actions GitHub à jour (PR #5, SHA vérifiés contre les tags officiels) ; Dependabot ne propose plus les majeures de Postgres et Node (PR #4 fermée).

## Vérifications (sur `97d6038`)

| Contrôle | Résultat |
|---|---|
| lint · typecheck · test · build (52 projets) | ✅ run 46286431220 |
| e2e (API 100, web, responsive, visuel, parcours, banc) | ✅ 3 runs consécutifs sans test instable : 46275074554, 46277019567, 46286431220 |
| Lighthouse mobile (médiane de 3) | ✅ 97 à 100 (/radar 99) ; A11y/BP/SEO 100 |
| Images Docker de production (radar coupé vérifié dans la pile) | ✅ |
| Secrets (gitleaks, détections affichées masquées) | ✅ aucune fuite (2 faux positifs de test documentés) |
| Audits de sécurité 8 à 13 | ✅ aucun critique ni important ; mineurs corrigés |

## En attente (action de l'éditeur)

- **Bot réel** : créer les bots avec @BotFather (prod et dev), `TELEGRAM_BOT_TOKEN` dans `.env.prod` / `.env.dev`, `/setuserpic` (`libs/brand/icons/mark-512.png`), puis génération des autres secrets et `infra/deploy.sh --bot` (`docs/BOT.md` §12). Le mode simulé est testé.
- **Bouton de la landing vers le bot** : apparaît dès que `TELEGRAM_BOT_USERNAME` est fourni au build.
- **Radar** : coupé en production. Pour l'ouvrir : `RADAR_ENABLED=1` dans `infra/.env` du VPS **et** variable GitHub `RAIJIN_RADAR_ENABLED=1` (`docs/DEPLOY.md` A17). CGU lues le 2026-11-29 (`docs/OPS-LOG.md`) : aucune interdiction d'usage commercial ; une confirmation écrite de RugCheck reste recommandée avant de l'ouvrir aux payants.
- **`RUGCHECK_API_KEY`** : facultative, dans `.env.prod` / `.env.dev` et `env/.env.api` du VPS.
- **Après le déploiement de dev** : contrôler les ACL Redis 8.12 et les files BullMQ (alertes, radar, anti-spam du bot).
- Points en attente de la v1.0 inchangés : Resend, B2, UptimeRobot, Sentry, Google après la mise en ligne, secrets du VPS, médiateur et TVA.

## Pour mettre en ligne (par l'éditeur)

1. Fusionner cette PR dans `main` (Claude ne fusionne jamais).
2. Installer le VPS si ce n'est pas fait (`bash infra/vps-install.sh --check`, puis sans `--check`), secrets GitHub et `DEPLOY_HOST`, puis activation de la prod (`docs/DEPLOY.md`).
3. Créer les bots Telegram, puis `infra/deploy.sh --bot`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
