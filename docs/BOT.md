# BOT — Bot Telegram de Raijin Shield

Cahier des charges : `docs/prompts/telegram-bot.md` (fait foi). Sources vérifiées : `docs/decisions.md`
(Bot API 10.5, grammY 1.48.0, 2026-11-26). Contrats : `libs/shared/contracts/src/lib/bot/`.

## 1. Rôle
Le bot vérifie le risque d'un token Solana et amène vers l'app. Il ne vend rien, ne recommande rien, ne
connecte aucun wallet, n'a aucun bouton d'achat. Emojis autorisés : 🛡 ⚠️ ⛔ • (`BOT_ALLOWED_EMOJIS`), jamais
🚀 💰 📈 ni « gem », « moon », « x10 ». Chaque réponse d'analyse se termine par « Analyse de risque, pas un
conseil en investissement. » / « Risk analysis, not investment advice. ».

## 2. Vue d'ensemble
```
Telegram ──HTTPS──> Traefik ──(Host api.raijinshield.com && Path /telegram/webhook)──> raijin-bot :3300
                                                                                      │
             réseau Docker interne (jamais Traefik), Bearer BOT_SERVICE_TOKEN          │
raijin-api :3000  <── /api/v1/internal/bot/* ──────────────────────────────────────────┘
   │  (quotas, cache 60 s, scoring, suivis, alertes, ProductEvent : tout reste dans l'API)
   └─ Postgres, Redis raijin:*                    raijin-bot ── Redis raijin-bot:* (anti-spam, file BullMQ)
```
- **Tranché** : le bot parle à l'API **uniquement par HTTP** (routes internes). Il n'importe aucune lib
  `scope:api` (frontière ESLint `scope:bot → scope:bot, scope:shared`), n'a ni `DATABASE_URL` ni clé
  Helius. Seuls points communs : les contrats Zod (`@raijin/shared-contracts`) et les fonctions pures de
  `@raijin/shared-util` (`extractSolanaAddress`, `truncateMiddle`, `formatCompactAmount`,
  `sanitizeUntrustedText`).
- Le verdict, la légende et l'image viennent du même `AnalysisResult` que l'app : aucune règle de score
  dans le bot.

## 3. Projets Nx (générés, vides)
| Projet | Chemin | Tags | Contenu |
|---|---|---|---|
| `bot` | `apps/bot` | `scope:bot`, `type:app` | Nest + grammY : config Zod, démarrage (polling / webhook / fake), contrôleur `POST /telegram/webhook`, `GET /health`. Aucune logique métier. |
| `bot-feature` | `libs/bot/feature` | `scope:bot`, `type:feature` | Composers grammY : commandes, analyse privé/groupe, callbacks, autoscan, anti-spam (politiques), liaison, `/lang`, `/alerts`, `/pro`, accueil de groupe, travailleur d'alertes, enregistrement `setMyCommands`. |
| `bot-data-access` | `libs/bot/data-access` | `scope:bot`, `type:data-access` | `RaijinApiClient` (routes internes, réponses parsées par Zod, délais, erreurs `{code}`), `BotStateStore` Redis (compteurs, verrous, cache admins, cache `file_id`), `TelegramSender` (limiteur, 429, 403), file BullMQ `telegram-alerts`. Ports + fausses implémentations pour les tests. |
| `bot-util` | `libs/bot/util` | `scope:bot`, `type:util` | Pur : échappement HTML Telegram, troncature (32), extraction d'adresse depuis un message (liste blanche dexscreener.com, pump.fun, solscan.io, birdeye.so, via `extractSolanaAddress`), légende d'analyse, liens UTM, données de callback (`w:<mint>`, `r:<mint>`, ≤ 64 octets), contrôle des emojis et mots interdits. |
| `bot-i18n` | `libs/bot/i18n` | `scope:bot`, `type:util` | `en.json`, `fr.json` (mêmes clés, test), `t(lang, key, params)` typé, paramètres échappés. Aucune dépendance i18n externe. |
| `api-bot` | `libs/api/bot` | `scope:api`, `type:feature` | Côté API : garde du jeton de service, routes internes, liaison depuis l'app, boîte d'envoi des alertes, redirection `go/pro`, carte admin (données). |

Dépendances npm : **`grammy` seul** (1.48.x) ; BullMQ et ioredis déjà présents. Pas de plugin
`@grammyjs/*` (auto-retry, throttler, i18n) : le limiteur et la reprise sur 429 sont faits une fois dans
`TelegramSender`, l'i18n tient en 40 lignes. Toute autre dépendance passe par architect.

## 4. Routes internes de l'API (`/api/v1/internal/bot/*`)
Liste et schémas : `libs/shared/contracts/src/lib/bot/internal.ts`.
- **Authentification** : `Authorization: Bearer <BOT_SERVICE_TOKEN>`, comparaison à temps constant ; absent
  ou faux → 401 `UNAUTHORIZED`. Sans `BOT_SERVICE_TOKEN` configuré : 404 (routes désactivées).
- **Isolement réseau** (défense en profondeur) : (1) routeur Traefik prioritaire `PathPrefix(/api/v1/internal/)`
  sur `API_DOMAIN` et `APP_DOMAIN` avec un `ipAllowList` `127.0.0.1/32` → 403 pour tout l'extérieur ; (2) la
  garde refuse toute requête portant `X-Forwarded-For` ou `X-Forwarded-Host` (posés par Traefik) ; (3) le bot
  appelle `http://raijin-api:3000` sur le réseau interne.
- Pas de CSRF (pas de cookie), throttler dédié par `telegramUserId`, journaux sans contenu.
- `POST scans` : le bot envoie un mint déjà extrait. L'API applique le quota (lié → plan ; non lié → sujet
  `telegram`, `BOT_UNLINKED_ANALYSES_PER_DAY`), sert le cache de 60 s, écrit `bot_scan`.
- Image : le bot lit `GET /api/v1/og/<mint>.png` sur l'URL interne et l'envoie en `InputFile`
  (fonctionne sans domaine public) ; `file_id` mis en cache 10 min par (mint, ETag). Image absente → texte seul.

## 5. Commandes, textes et réponses
| Commande | Privé | Groupe |
|---|---|---|
| `/start` | Accueil court + bouton « Open Raijin Shield » (UTM) ; `link_<code>` → liaison ; `ref_<code>` → attribution ; non lié → liens Créer un compte / Se connecter (UTM). | Accueil 3 lignes si ajouté (`my_chat_member`). |
| `/scan <adresse ou lien>` | Analyse. | Analyse (`/scan@RaijinShieldBot`), anti-spam. |
| Adresse seule | Comme `/scan`. | Seulement si mention, réponse au bot, ou `/autoscan on` (bot admin ou mode confidentialité désactivé). |
| `/watch` `/unwatch` `/watchlist` | Compte lié requis, quotas de l'app. | Refus poli : « en privé seulement ». |
| `/alerts on|off` | Compte lié requis. | Privé seulement. |
| `/pro` | Plan Pro + essai 7 jours sans carte, bouton `go/pro` (UTM). | Idem. |
| `/lang en|fr` | Langue de l'utilisateur. | Admins du groupe seulement. |
| `/autoscan on|off` | — | Admins du groupe seulement (`getChatMember`, cache 5 min ; admin anonyme accepté). |
| `/unlink` | Délie le compte. | Privé seulement. |
| `/help` | Commandes + avertissement + mode d'emploi de l'autoscan. | Idem. |

- **Langue** : `fr` si `language_code` commence par « fr », sinon `en` ; `/lang` l'emporte (stocké par l'API).
  En groupe, langue du groupe. Tous les textes dans `libs/bot/i18n`, tutoiement en français, ton de BRAND.md.
- **Légende** (HTML, `parse_mode: "HTML"`, jamais MarkdownV2), ≤ 1024 caractères :
  ligne 1 `🛡 SAIN` / `⚠️ PRUDENCE` / `⛔ DANGER` (`SAFE` / `CAUTION` / `DANGER` en anglais) en gras ;
  ligne 2 `<nom> ($SYMBOLE) · 7xKX…9fQp` (nom et symbole échappés **puis** tronqués à 32 sans couper une entité ;
  adresse via `truncateMiddle`) ; 3 raisons au plus (`• …`, textes Raijin des contrôles) ;
  ligne `Liquidité 48k$ · Âge 6 h · Top10 41 %` ; mention « source X indisponible » si `degraded` ; avertissement.
- **Boutons** : « Full analysis » → `APP_URL/t/<mint>?utm_source=telegram&utm_medium=bot&utm_campaign=<private|group>`
  (URL construite par Raijin depuis le mint validé, jamais depuis des métadonnées) · « Watch » (callback
  `w:<mint>`) · « Rescan » (callback `r:<mint>`, 1/min/token).
- **Latence** : action `typing` immédiate ; si l'API n'a pas répondu en 1 s, message « Analyse en cours… »
  puis une seule édition (photo : suppression + envoi, ou texte : `editMessageText`). Objectif < 3 s.
- **Erreurs** : `MINT_INVALID` → explication + exemple ; `TOKEN_NOT_FOUND` → « Aucune donnée pour cette adresse,
  vérifie qu'il s'agit bien d'un token Solana. » ; `QUOTA_EXCEEDED` → reste du jour + lien de liaison/Pro ;
  panne API → message neutre, jamais de crash (le middleware d'erreur grammY journalise et répond).

## 6. Liaison de compte et quotas
1. App, écran Compte : « Connecter Telegram » → `POST /api/v1/telegram/link-code` → deep link
   `https://t.me/<TELEGRAM_BOT_USERNAME>?start=link_<code>` (32 car. base64url, 192 bits, haché SHA-256 en base,
   usage unique, 10 min, lié à l'utilisateur ; un nouveau code invalide le précédent).
2. Bot : `/start link_<code>` → `POST internal/bot/links/preview` (code **non consommé** ; réponse
   `botLinkPreviewResponseSchema` : `maskedEmail` de longueur fixe : première lettre + `•••`, domaine en clair pour un fournisseur public
   (`BOT_PUBLIC_EMAIL_DOMAINS` : gmail.com, outlook.fr, orange.fr…), sinon masqué à son tour avec l'extension
   (`g•••@gmail.com`, `g•••@r•••.com`) ; `expiresAt`) → message « Relier ce compte Telegram au
   compte Raijin g•••@gmail.com ? », suivi d'une ligne « Ce n'est pas ton adresse ? Appuie sur Annuler. » (EN :
   « Not your address? Tap Cancel. », clé i18n `link.confirm`, gabarit de confiance, seul l'e-mail est un paramètre
   échappé) avec deux boutons « Confirmer la liaison à g•••@gmail.com » (`l:<jeton>`) et « Annuler »
   (`n:<jeton>`). Le jeton (16 octets aléatoires) n'est valable que pour l'utilisateur et le chat privé qui ont ouvert
   le lien, une seule fois, 5 min au plus (`BOT_LINK_CONFIRM_TTL_SECONDS`, jamais au-delà de l'expiration du code) ;
   l'état Redis (`raijin-bot:link:confirm:<empreinte>`) est scellé en AES-256-GCM par une clé dérivée du jeton : ni le
   code ni le jeton n'y sont en clair. « Confirmer » → `POST internal/bot/links` (code consommé, réponse
   `botLinkResponseSchema` avec `maskedEmail`) → le message devient la confirmation de liaison (rappel de `/unlink`).
   Parade à la liaison forcée (lien d'un autre compte qu'on ferait ouvrir à l'utilisateur ; audits B13 et v1.1).
   L'e-mail masqué est nettoyé, tronqué, échappé (message) ou nettoyé et tronqué à 32 caractères (bouton), ni mis en
   cache ni journalisé. Code invalide/expiré/utilisé : même message. Telegram déjà lié à un autre compte →
   `BOT_ACCOUNT_ALREADY_LINKED` dès l'aperçu, sans boutons.
3. Un compte Raijin ↔ un compte Telegram (unicité des deux côtés). Délier : app (`DELETE telegram/link`) ou `/unlink` ;
   sans choix de langue explicite (`/lang`), la ligne `TelegramAccount` est alors supprimée (rien d'utile ne reste).
   Cache du compte côté bot (`raijin-bot:acct:<tg>`, 120 s, surtout pour la langue) : tout affichage de l'état de
   liaison relit l'API (`/start`, `/unlink`, quota épuisé) et une réponse `BOT_ACCOUNT_NOT_LINKED` (`/watch`,
   `/watchlist`, `/alerts`, bouton « Watch ») retire l'entrée : une déliaison depuis l'app est vue aussitôt.
   `/forget` (privé) → `DELETE internal/bot/accounts/:telegramUserId` : compte Telegram, langue, parrainage, liaison et
   livraisons d'alertes effacés (le compteur de quota du jour reste : `/forget` ne remet pas le quota à zéro).
   Comptes non liés sans activité depuis 90 jours : job `telegram-account-purge` (`PURGE_CRON`). Suppression du compte
   Raijin : compte Telegram lié supprimé dans la même transaction (`UsersService.deleteAccount`,
   `BotAccountsService.forgetRaijinUser`).
   Alertes on/off : app (`PATCH telegram/link` `{ alertsEnabled }`) ou `/alerts on|off` ; réactiver efface `blockedAt`.
4. Quotas : non lié 5 analyses/jour par `telegramUserId` (configurable) ; lié = quotas de son plan (Gratuit,
   Essai, Pro), partagés avec l'app.
5. Suivis via le bot = mêmes routes de service que l'app (limites du plan, e-mail vérifié requis).

## 7. Alertes dans Telegram
- Mêmes alertes que l'app (`verdict_degraded`, `lp_removed`, `mint_reactivated`, `freeze_reactivated`,
  `holder_sold`), tokens suivis seulement, compte lié et `alertsEnabled`. Aucune alerte « opportunité ».
- **Délai décidé par l'API** (règle de plan centralisée) : à la création d'une `Alert`, l'API crée une
  `TelegramAlertDelivery` disponible à `createdAt + 600 s` (Gratuit) ou immédiatement (Pro, essai, Pro offert).
- Le bot réclame les livraisons dues toutes les `BOT_ALERT_POLL_SECONDS` (bail de 5 min, pas de doublon), les met
  dans la file BullMQ `telegram-alerts` (préfixe `raijin-bot`), envoie, puis rend le résultat :
  `sent` ; 403 → `blocked` (l'API coupe les alertes du compte) ; 429 → `retry` avec `retry_after` ; échecs répétés → `failed`.
- Gratuit : le message ajoute « Pro users got this 10 min earlier » / « Les Pro l'ont reçue 10 min plus tôt » et un bouton `/pro`.
- Travailleur (`AlertDeliveryWorker`, `libs/bot/feature`, `BOT_ALERT_WORKER=on|off`) : démarré par `BotRuntime` quand le
  bot est prêt, arrêté avant la fermeture de Redis. Une seule instance active (bail Redis `raijin-bot:lock:alert-worker`,
  prolongé à chaque relève). Lots de 25, relève rapprochée (2 s) seulement si le lot est plein. API indisponible :
  repli exponentiel jusqu'à 5 min (ou `Retry-After`), résultats non rendus gardés et rendus à la relève suivante ;
  livraison envoyée marquée 24 h (`alert:sent:<id>`) pour ne jamais l'envoyer deux fois après un bail expiré ;
  5 `retry` → `failed`. Journaux : compteurs, type d'alerte et plan seulement (ni identifiant, ni mint).
- Pourquoi une boîte d'envoi en base plutôt qu'une file Redis partagée : les utilisateurs ACL Redis restent
  séparés (`raijin:*` pour l'API, `raijin-bot:*` pour le bot), la frontière HTTP est la seule, et une livraison
  survit à un redémarrage du bot.

## 8. Groupes et anti-spam
- Mode confidentialité conservé : commandes adressées, mentions, réponses au bot.
- `/autoscan on` : réponse à toute adresse collée, effective seulement si le bot est admin ou si le mode
  confidentialité est désactivé dans BotFather (le dire dans `/help` et dans la réponse à `/autoscan on`).
- Anti-spam (Redis du bot, clés `raijin-bot:spam:*`, TTL) :
  même token dans ce groupe il y a < 10 min → « Déjà analysé il y a X min », en **réponse** au message
  précédent (`reply_parameters`, valable dans tous les types de groupe ; lien `t.me/c/…` en supergroupe) ;
  20 analyses/heure/groupe (configurable, `BotChat.analysesPerHour`) ; utilisateur au-delà de 5 demandes
  en 1 min → ignoré 10 min (aucune réponse), y compris `/start link_<code>` (avant l'aperçu). Un appui sur
  « Confirmer » ou « Annuler » avec un jeton valide n'est ni compté ni bloqué par ce silence : il a déjà été compté
  au `/start link_<code>` qui l'a créé (un jeton par `/start`, usage unique, 5 min). Un jeton inconnu, expiré, déjà
  utilisé ou d'un autre utilisateur est compté et peut déclencher le silence (réponse vide s'il est déjà actif).
  Avant toute recherche du jeton, chaque appui sur un bouton de liaison passe par un plafond dédié de 10 appuis/min
  par utilisateur (`raijin-bot:spam:linkcb:<tg>:<minute>`, TTL 60 s) : au-delà, réponse vide sans lecture de la
  confirmation dans Redis. Une rafale de faux rappels, silence actif ou non, coûte donc au plus 10 recherches par
  minute ; ce plafond n'entre pas dans les 5 demandes/min et ne déclenche pas le silence (un utilisateur normal fait
  1 ou 2 appuis) ; Rescan 1/min/token.
- Limites d'envoi Telegram (docs/decisions.md) : 1 msg/s par chat privé, 20/min par groupe, 25/s global.

## 9. Mesures
`ProductEvent` : `bot_start`, `bot_scan` (privé/groupe, verdict, issue), `bot_group_added`, `bot_group_removed`,
`bot_link`, `bot_click_full_analysis` (page `/t/<mint>` servie par l'API avec `utm_source=telegram&utm_medium=bot`),
`bot_pro_click` (redirection fixe `GET /api/v1/go/pro?c=…` → `LANDING_URL/tarifs?utm_…`). Schémas :
`bot/events.ts`. Carte admin « Telegram » : `GET /api/v1/admin/telegram?days=` → `AdminTelegramStats`
(utilisateurs actifs, groupes actifs, analyses par jour privé/groupe, part privé, comptes liés, essais et Pro
venus du bot). Détail à ajouter dans docs/ANALYTICS.md (admin-analytics).

## 10. Sécurité
- Webhook : en-tête `X-Telegram-Bot-Api-Secret-Token` comparé à temps constant ; absent/faux → 401, rien n'est
  traité ni journalisé hors « rejet ». Corps limité (64 ko), JSON seulement, `allowed_updates` restreint.
- Entrées : adresse base58 32–44 (`isSolanaAddress`), liens sur liste blanche, payloads `/start` par regex,
  callback data parsées (préfixe + mint valide, ou `l:`/`n:` + jeton de 22 caractères), texte ≤ 4096 lu une fois puis jeté.
- Doublons : `update_id` réservé dans Redis (`raijin-bot:update:<id>`, `SET NX EX 3600`) avant tout traitement,
  repli en mémoire (4 096 derniers) si Redis ne répond pas ; le dispatcher du webhook écarte aussi les renvois vus par
  le processus. Erreur d'une commande (API en 5xx, envoi Telegram en échec…) : rattrapée par `errorBoundary`
  (réponse neutre, 200 au webhook), réservation **gardée**. Seule une erreur qui échappe au boundary (middleware de
  requête, Redis…) annule la réservation (`releaseUpdate`), et seulement si aucune écriture n'a abouti côté API
  (`ctx.raijin.committed` : analyse décomptée du quota, suivi, liaison, réglage…) : un renvoi ne rejoue jamais une
  commande à moitié faite. Portée de `releaseUpdate` : en webhook, le dispatcher répond 200 dès l'acceptation (avant
  le traitement) et garde l'`update_id` dans sa mémoire (`seen`) ; en polling, l'offset avance. Telegram ne renvoie
  donc pratiquement jamais une mise à jour en échec : la libération ne vaut que pour un renvoi après crash ou
  redémarrage du bot (mise à jour non acquittée relivrée à un nouveau processus). Livraison des alertes : « au moins une fois » (voir docs/SECURITY.md §18).
- Données hostiles : nom, symbole, raisons issues de sources, titre de groupe, prénom de l'utilisateur ne sont
  **jamais** insérés sans échappement HTML ; aucun lien construit depuis des métadonnées de token ; le titre
  du groupe n'est pas stocké.
- Journaux : type de commande, `chatHash` (HMAC-SHA256 avec `BOT_LOG_SALT`), durée, résultat. Jamais le texte
  d'un message privé, jamais le token (URL `api.telegram.org/bot<token>/…` jamais journalisée, erreurs grammY
  nettoyées avant log).
- Secrets : `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `BOT_SERVICE_TOKEN`, `BOT_LOG_SALT`,
  `REDIS_BOT_PASSWORD` : jamais lus par Claude, jamais dans le code ni les logs (docs/SECRETS-CHECKLIST.md).
- Production : refus de démarrer si `TELEGRAM_API_ROOT` ≠ officiel, si `BOT_TRANSPORT=fake`, si un secret manque.

## 11. Déploiement
Procédure complète : docs/DEPLOY.md A16 (et C3, C5, C8 pour le déploiement continu).
- Service `raijin-bot` dans `infra/docker-compose.yml`, **profil `bot`**, lancé par `infra/deploy.sh --bot` (manuel) ou
  par `release.sh` (déploiement continu) si l'image `raijin(-dev)/bot:<commit>` est livrée (variable GitHub
  `RAIJIN_BOT_IMAGE=1`) et que `REDIS_BOT_PASSWORD` est renseigné. Secrets : section « Bot Telegram » de `infra/.env`
  (interpolation : la porte n'accepte pas de nouvel `env_file`), seules variables transmises au conteneur. Image : cible `bot` du Dockerfile commun (`check-externals`,
  utilisateur `node`, aucun `VOLUME` ni label). `mem_limit` 256 Mo (dev 192 Mo), 0,5 CPU, `pids_limit` 100,
  `read_only`, `cap_drop: ALL`, journaux plafonnés, healthcheck `GET /health` (local), réseaux interne + Traefik
  (webhook entrant, sortie vers api.telegram.org). Aucun port publié.
- **Sans `TELEGRAM_BOT_TOKEN`** (production) : mode désactivé (`apps/bot/src/app/disabled.ts`) : santé 200, webhook 401,
  aucun appel sortant, pas de boucle de redémarrage.
- Traefik : routeur `raijin-bot-webhook` `Host(API_DOMAIN) && Path(/telegram/webhook)` priorité 200 (le bot répond 405
  hors POST, 401 sans secret) ; aucun nouveau nom DNS. Routeurs de refus `raijin-api-internal-deny` /
  `raijin-app-internal-deny` (``PathRegexp(`(?i)^/api/v1/internal/`)``, insensible à la casse, priorité 900, sur API_DOMAIN et APP_DOMAIN) qui
  réécrivent le chemin vers une route inexistante (404) : `ipAllowList` n'est pas un middleware admis par
  `infra/lib/deploy_policy.py`. La garde de l'API (en-têtes de proxy, jeton) reste la barrière principale.
- Redis : utilisateur ACL `raijin-bot` (`REDIS_BOT_PASSWORD`), clés et canaux `raijin-bot:*`.
- Dev : un bot **distinct** (autre token), webhook `api-dev…/telegram/webhook` hors basicAuth. En local :
  `nx serve bot` en polling (token requis) ou `BOT_TRANSPORT=fake` + `nx run bot:fake-telegram`, sans aucun compte.
- CI (job `images`) : image construite, service démarré en mode désactivé derrière le Traefik factice
  (`check-stack.sh` : santé, webhook 401/405, routes internes 404, ACL Redis), application complète en webhook sans
  réseau (`check-bot-offline.sh`), bot du dev livré par la porte (`check-stack-dev.sh`).

## 12. Ce que fait l'utilisateur (au moment voulu, en tête de PROGRESS)
1. @BotFather → `/newbot` → nom « Raijin Shield » → identifiant `RaijinShieldBot` (sinon `RaijinShield_bot`
   ou `RaijinShieldAppBot` : le dire, `TELEGRAM_BOT_USERNAME` et les liens suivent).
2. Copier le token dans son `.env` seulement (`TELEGRAM_BOT_TOKEN`).
3. `/setuserpic` : `libs/brand/icons/mark-512.png`.
4. Dire « bot créé ».

## 13. Plan de tests
- **Unitaires** (`bot-util`, `bot-i18n`) : extraction (texte libre, 4 domaines, sous-domaines piégés
  `dexscreener.com.evil.io`, schémas non https), échappement et troncature (`<script>`, `<a href>`, `&amp;`,
  emojis et ZWJ, RTL U+202E, 500 caractères, entité non coupée), légende ≤ 1024, emojis autorisés seulement,
  mots interdits absents de en.json/fr.json, clés identiques en/fr, `botLangFromLanguageCode`.
- **Unitaires** (`bot-feature`, `bot-data-access`) : anti-spam (10 min, 20/h, mute, rescan), quotas affichés,
  délai Gratuit/Pro (libellé et bouton), limiteur, 429 (`retry_after`) et 403, client API (401, réponses invalides rejetées).
- **Intégration** (`apps/bot`, faux Bot API par transformer grammY + faux `RaijinApiClient`) : update privé →
  photo + légende + 3 boutons ; groupe avec et sans mention ; autoscan on/off, non-admin refusé ; callbacks
  Watch/Rescan ; liaison complète ; `/start ref_` ; ajout/retrait de groupe ; 429 puis succès ; 403 → `blocked`.
- **Sécurité** : `POST /telegram/webhook` sans en-tête ou faux → 401 (supertest) ; routes internes sans jeton,
  jeton faux, ou avec `X-Forwarded-For` → 401/403 (`api-e2e`, base séparée `raijin_bot`).
- **API e2e** (`apps/api-e2e/bot.e2e.spec.ts`, `DATABASE_URL=…/raijin_bot`, jamais la base de dev ni
  `migrate reset`) : link-code → links → scans (quota 5 non lié puis plan) → watches → alerte Gratuit
  disponible à +600 s, Pro immédiate → claim/result.
- **Web/landing** : section Telegram du Compte (5 largeurs, axe, captures), bloc landing et FAQ, Lighthouse ≥ 95.

## 14. Critères d'acceptation
1. `pnpm nx run-many -t lint typecheck test build --parallel=1` vert, aucune violation de frontière ; `nx graph`
   montre `bot` → `bot-*` → `shared-*` seulement.
2. Tous les tests du §13 verts ; aucune requête réseau réelle dans les tests.
3. Aucun texte en dur hors `libs/bot/i18n` ; aucun emoji hors liste ; aucun bouton d'achat ni lien de wallet.
4. Démonstration locale en mode `fake` : privé, groupe, autoscan, liaison, alerte Gratuit retardée.
5. docs : BOT.md, ENV.md, SECRETS-CHECKLIST.md, ANALYTICS.md, DEPLOY.md (section bot), PROGRESS « À brancher ».

## 15. Décisions à trancher (valeurs par défaut appliquées, réversibles)
- **D1 Parrainage** : aucun programme de parrainage n'existe. Défaut : `/start ref_<code>` est validé et enregistré
  dans `bot_start` (`payload: ref`) et comme `utm_campaign=ref_<code>` du lien d'inscription ; pas de paramètre `ref`
  sur « Full analysis » tant qu'un programme n'existe pas.
- **D2 Page d'aide de la landing** : la landing n'a pas de `/help`. Défaut : section « Bot Telegram » dans `/faq`
  (ancre `#telegram`) + bloc sur l'accueil, affichés seulement si `TELEGRAM_BOT_USERNAME` est fourni au build.
- **D3 Alertes Telegram par défaut** : activées à la liaison (l'utilisateur vient de relier son compte), message
  de confirmation avec `/alerts off`.
- **D4 Délai Gratuit** : calculé par l'API depuis `resolvePlanPolicy` (champ serveur `telegramAlertDelaySeconds`
  de la politique, pas de nouveau droit public dans `entitlementsSchema`).
- **D5 Libellés des verdicts en anglais** : SAFE / CAUTION / DANGER.
