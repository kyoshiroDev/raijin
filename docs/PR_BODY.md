# Raijin Shield v1.1 — radar des nouveaux tokens et bot Telegram

Deux nouveautés au-dessus de la v1.0 déjà en production sur `main` : un **radar** purement informatif des tokens Solana récents (réservé au Pro et à l'essai) et un **bot Telegram** qui analyse un token directement dans Telegram. Lecture seule on-chain : aucune signature, aucun swap, aucune clé privée. **Pas un conseil en investissement.**

Relecture finale indépendante : **VALIDÉE au tour 3** (`docs/REVIEW.md`, commit `6cf0bd4`).

## Ce que contient la v1.1

- **Radar** (`/radar`, `libs/web/feature-radar`, `libs/api/radar`) : liste des tokens récents triée par date uniquement (jamais par « potentiel »), verdict Raijin et contrôles clés, filtre par verdict, 14 états d'écran documentés. Données DexScreener + RugCheck, **sans Helius**, avec cache mutualisé, plafonds et coupe-circuit `RADAR_ENABLED`. Mention « Données RugCheck et DexScreener » et lien « Voir sur RugCheck » sur chaque carte. Vocabulaire interdit vérifié automatiquement.
- **Bot Telegram** (`apps/bot`, `libs/bot/*`, `libs/api/bot`, grammY) : `/scan` (analyse ponctuelle), `/watch` · `/unwatch` · `/watchlist` (suivis), `/alerts`, `/lang`, `/forget`, mode groupe avec `/autoscan`, i18n FR/EN, anti-spam.
  - Liaison au compte Raijin depuis l'écran Compte, **avec confirmation par bouton** et e-mail masqué (`g•••@gmail.com`).
  - Alertes dans Telegram : immédiates pour le Pro, 10 min plus tard pour le Gratuit ; bot bloqué → alertes Telegram coupées.
  - Routes internes `/api/v1/internal/bot/*` protégées par jeton de service, jamais servies par Traefik.
- **Données personnelles** : export RGPD avec le compte Telegram, suppression du compte Telegram avec le compte Raijin, purge des comptes non liés inactifs depuis 90 jours.
- **Admin** : carte « Bot Telegram » dans l'écran Produit, compteurs du radar ; clics publics filtrés (robots d'aperçu) et dédoublonnés.
- **Landing** : radar dans l'offre Pro, section Telegram (accueil et FAQ), bouton vers le bot dès que son identifiant est configuré.
- **Infra** : service compose `raijin-bot` (lecture seule, utilisateur Redis dédié), contrôles des secrets du bot dans `deploy.sh` et `release.sh`. Postgres reste en 17.12 (la montée en 19 proposée par Dependabot cassait la pile, annulée) ; Dependabot ne propose plus les majeures de Postgres et Node.

## Vérifications (sur `6cf0bd4`)

| Contrôle | Résultat |
|---|---|
| lint · typecheck · test · build (52 projets affectés) | ✅ run 46188825563 |
| e2e (API 97, visuel 236, reste 242, parcours 43, responsive 425+424, banc 79) | ✅ run 46188925717 |
| Lighthouse mobile (médiane de 3) | ✅ /radar 97, autres pages 99–100 ; A11y/BP/SEO 100 |
| Images Docker de production (Postgres 17.12) | ✅ run 46172939938 (infra inchangée depuis) |
| Secrets (gitleaks) | ✅ aucune fuite |
| Audits de sécurité 8 à 11 | ✅ aucun critique ni important ; tous les mineurs corrigés |

## En attente (simulation testée, branchement documenté)

- **Bot réel** : créer le bot avec @BotFather (prod et dev), copier `TELEGRAM_BOT_TOKEN` dans `.env.prod` / `.env.dev`, `/setuserpic` avec `libs/brand/icons/mark-512.png`, puis génération des autres secrets du bot et `infra/deploy.sh --bot` (`docs/BOT.md` §12).
- **Bouton de la landing vers le bot** : actif dès que `TELEGRAM_BOT_USERNAME` est défini.
- **CGU RugCheck** : non lisibles le 2026-11-28 (certificat expiré), l'API ne publie aucune condition. Attribution et coupe-circuit en place ; relecture des CGU ou autorisation écrite à obtenir par l'éditeur avant d'ouvrir le radar au public (`docs/OPS-LOG.md`).
- **Décision produit** : le clic « Confirmer la liaison » compte aujourd'hui dans l'anti-spam (5/min).
- Points en attente de la v1.0 inchangés (Resend, B2, UptimeRobot, Sentry, VPS et secrets GitHub, médiateur et TVA).

## Pour mettre en ligne (par l'éditeur)

1. Fusionner cette PR dans `main` (Claude ne fusionne jamais).
2. Si le VPS est déjà installé : déployer comme pour la v1.0 ; le bot reste désactivé tant que son token n'est pas fourni.
3. Créer les bots Telegram (ci-dessus), puis `infra/deploy.sh --bot`.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
