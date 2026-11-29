# Variables d'environnement — Raijin Shield

## Où mettre quoi

| Fichier (à la racine du dépôt, jamais commité, droits 600) | Pour quoi | Envoyé où |
|---|---|---|
| `.env` | **ta machine** (développement local : `pnpm nx serve …`) | nulle part |
| `.env.dev` | **serveur dev** (dev.raijinshield.com) | sur le VPS, dans `/srv/raijin/dev/env/` |
| `.env.prod` | **serveur prod** (app.raijinshield.com, le banc) | sur le VPS, dans `/srv/raijin/prod/env/` |
| `.env.example` | modèle commité, valeurs factices | — |

Pour ranger ces fichiers (aucune valeur n'est affichée, seulement des noms) :

```bash
bash tools/env/organiser-env.sh            # sauvegarde .env (.env.bak-<date>), le range, crée/complète .env.dev et .env.prod
bash tools/env/organiser-env.sh --check    # n'écrit rien : liste les variables obligatoires encore vides
bash tools/env/organiser-env.sh --example  # régénère aussi .env.example
```

Chaque fichier est rangé en sections numérotées (base, sécurité, Helius, Google, Stripe, e-mails, bot, radar…,
réglages avancés à la fin), avec une ligne par variable : à quoi elle sert, si elle est obligatoire ou secrète, où
l'obtenir. Les valeurs existantes sont toutes gardées (variables inconnues comprises, dans « Autres (à vérifier) »).
Dans `.env.dev` / `.env.prod`, les clés communes (Helius, Stripe test, Google en prod…) sont reprises de `.env`, et
les secrets du serveur restent vides : ils sont **générés par l'installation du VPS**. Ensuite,
`bash infra/vps-install.sh` propose d'envoyer `.env.dev` et `.env.prod` : sur le VPS, les variables vides sont
complétées, une valeur différente n'est remplacée qu'après confirmation (ancienne version sauvegardée) et les secrets
générés sur le VPS ne sont jamais remplacés. Modèle de référence de toutes les variables : `tools/env/env-schema.mjs`.

Modèle du `.env.example` racine (valeurs **factices** uniquement).

> Le fichier `.env.example` n'a pas pu être créé par les agents : `.claude/settings.json`
> refuse tout accès à un chemin `.env.*` (règle `Read(./.env.*)`, appliquée aussi à l'écriture).
> Pour le créer : copie le bloc ci-dessous dans `.env.example` (commité), puis dans `.env`
> (jamais commité) avec les vraies valeurs.

Les secrets ne vivent que côté API. Le front ne reçoit aucune clé secrète
(seule la clé publique Stripe est tolérée côté client).

```dotenv
# =====================================================================
# Raijin Shield — variables d'environnement (VALEURS FACTICES)
# Copie ce fichier en .env (jamais commité) et remplace les valeurs.
# =====================================================================

# ---------------------------------------------------------------------
# URLs des apps
# ---------------------------------------------------------------------
NODE_ENV=development
# URL publique de l'app Angular (prod : https://app.raijinshield.com)
#   Aussi lue par la LANDING au build (liens vers l'inscription ; défaut https://app.raijinshield.com).
APP_URL=http://localhost:4200
# URL publique de la landing Astro (prod : https://raijinshield.com)
LANDING_URL=http://localhost:4321
# URL publique de l'API (prod : https://api.raijinshield.com)
API_URL=http://localhost:3100
# Port d'écoute de l'API en dev (3100 par défaut : 3000 est pris par d'autres projets sur la machine)
API_PORT=3100
# Origines autorisées par CORS (web + landing), séparées par des virgules
CORS_ORIGINS=http://localhost:4200,http://localhost:4321

# ---------------------------------------------------------------------
# PostgreSQL 17 (conteneur local docker-compose.dev.yml, port hôte 5433, puis raijin-postgres sur le VPS)
# ---------------------------------------------------------------------
# Mot de passe à générer : openssl rand -base64 32
POSTGRES_USER=raijin
POSTGRES_PASSWORD=changeme-factice
POSTGRES_DB=raijin
DATABASE_URL=postgresql://raijin:changeme-factice@localhost:5433/raijin?schema=public

# ---------------------------------------------------------------------
# Redis (conteneur local, port hôte 6380, puis raijin-redis sur le VPS) : stockage du rate limiting
# ---------------------------------------------------------------------
REDIS_URL=redis://localhost:6380
# Rate limiting par IP : toutes routes, et renforcé par route sensible de /auth (connexion, inscription, liens e-mail)
RATE_LIMIT_PER_MINUTE=120
# Vide = 10 en production, 60 en dev/test
RATE_LIMIT_AUTH_PER_MINUTE=

# ---------------------------------------------------------------------
# Auth : JWT et cookies httpOnly
# ---------------------------------------------------------------------
# À générer : openssl rand -base64 48
JWT_ACCESS_SECRET=changeme-access-secret-factice
# Durée de l'access token (JWT court, cookie httpOnly)
JWT_ACCESS_TTL=15m
# Durée du refresh token (opaque, haché en base, rotation à chaque usage : pas de secret JWT dédié)
JWT_REFRESH_TTL=30d
# À générer : openssl rand -base64 32 (signature HMAC des jetons CSRF double-submit)
COOKIE_SECRET=changeme-cookie-secret-factice
# Laisser vide : cookies liés à l'hôte de l'API (préfixes __Host- / __Secure- en prod), voir docs/ARCHITECTURE.md §8.4
COOKIE_DOMAIN=
# Cookies Secure + préfixes __Host-/__Secure- : true en prod (HTTPS) ; false en dev sur http://localhost (WebKit/Safari refuse sinon)
COOKIE_SECURE=false
# Durées de validité des liens envoyés par e-mail (jetons à usage unique, hachés en base)
EMAIL_VERIFY_TTL=24h
PASSWORD_RESET_TTL=30m
MAGIC_LINK_TTL=15m
# Verrouillage temporaire par adresse e-mail (compteur Redis, aussi pour les adresses sans compte) :
# nombre d'échecs (connexion ou confirmation par mot de passe), durée. Réponse toujours identique.
AUTH_LOCKOUT_THRESHOLD=5
AUTH_LOCKOUT_DURATION=15m
# Nombre de proxys de confiance devant l'API (OBLIGATOIRE en production, l'API refuse de démarrer sinon) :
#   1 derrière Traefik (VPS) : Express prend l'IP réelle dans X-Forwarded-For posé par Traefik, sinon
#   toutes les requêtes auraient l'IP de Traefik (rate limiting et verrouillage communs à tous) ;
#   0 si l'API est exposée sans proxy. Jamais plus que le nombre réel de proxys (IP falsifiable).
#   Vide en dev.
TRUST_PROXY=
# Secret partagé avec Traefik, posé par lui dans l'en-tête X-Raijin-Edge (docs/SECURITY.md §17). Prod : généré sur le
#   VPS (openssl rand -hex 32), jamais dans le dépôt ni dans GitHub. Défini : 403 sans en-tête valide (sauf /api/v1/health…
#   et /api/v1/internal/bot/…), X-Forwarded-For ignoré sans en-tête valide. Vide en local, en test et en dev.
EDGE_SHARED_SECRET=
# Raijin — clé AES-256-GCM des secrets TOTP de la 2FA admin (32 octets en base64). À générer : openssl rand -base64 32
#   OBLIGATOIRE en production (l'API refuse de démarrer si absente, factice ou ≠ 32 octets) ; vide en dev = clé éphémère
#   (2FA à réactiver après chaque redémarrage). La perdre en production = réactiver la 2FA :
#   pnpm nx run api:admin-reset-2fa --email=ton@email (docs/ARCHITECTURE.md §14.2).
TOTP_ENCRYPTION_KEY=changeme-cle-totp-factice

# ---------------------------------------------------------------------
# Helius (RPC Solana) — (optionnel en dev : simulation locale, RPC public + fixtures)
# ---------------------------------------------------------------------
# Helius — https://dashboard.helius.dev/api-keys (copiée par toi, jamais affichée ni journalisée)
HELIUS_API_KEY=
# Helius — débit réservé à ce processus (plan Free : 10 req/s RPC et 2 req/s DAS partagés avec le banc,
#   https://www.helius.dev/docs/billing/rate-limits). API Raijin 7 / 1,5 ; banc 3 / 0,5.
HELIUS_RPC_RPS=7
HELIUS_DAS_RPS=1.5
# Helius — crédits par jour UTC (plan Free : 1 M/mois ; RPC 1 crédit, DAS 10,
#   https://www.helius.dev/docs/billing/credits). API 22000, banc 10000. Au-delà : RPC public ou « indisponible ».
HELIUS_DAILY_CREDIT_BUDGET=22000
# Solana — RPC public de repli sans clé (https://solana.com/docs/references/clusters, ~1 req/s ; refuse getTokenLargestAccounts)
SOLANA_RPC_URL=https://api.mainnet-beta.solana.com
SOLANA_RPC_RPS=1
# URL de base des API publiques (https sans query string ; défauts du code, à ne changer que pour un proxy) :
#   DexScreener — https://docs.dexscreener.com/api/reference (300 req/min sur les routes paires/tokens)
DEXSCREENER_API_URL=https://api.dexscreener.com
#   GeckoTerminal — https://www.geckoterminal.com/dex-api (API publique ~10 appels/min)
GECKOTERMINAL_API_URL=https://api.geckoterminal.com/api/v2
#   Jupiter (devis seulement, sans clé : 0,5 req/s) — https://developers.jup.ag/docs/api-rate-limit
JUPITER_API_URL=https://lite-api.jup.ag/swap/v1
#   RugCheck (rapport public sans clé) — https://api.rugcheck.xyz/swagger/index.html
RUGCHECK_API_URL=https://api.rugcheck.xyz/v1
# RugCheck — clé API FACULTATIVE fournie par FluxRPC : https://fluxrpc.com → section RugCheck → créer une clé
#   (doc : https://fluxrpc.com/docs/rugcheck ; formule gratuite avec clé : 3 req/s, rapports en cache).
#   Vide = API publique sans clé (comportement par défaut). Copiée par toi, jamais affichée ni journalisée :
#   envoyée seulement dans l'en-tête X-API-KEY vers l'hôte de RUGCHECK_API_URL, jamais dans l'URL. Sert à
#   l'analyse à la demande et au radar. 16 à 256 caractères (lettres, chiffres, « - », « _ », « . »), sinon ignorée.
RUGCHECK_API_KEY=
# Helius — URL de base RPC/DAS (la clé est ajoutée par le code, jamais ici)
HELIUS_RPC_URL=https://mainnet.helius-rpc.com

# ---------------------------------------------------------------------
# Analyse de token (API Raijin, docs/ARCHITECTURE.md §9.5 à §9.7)
# ---------------------------------------------------------------------
# Raijin — clé HMAC de l'empreinte d'IP des visiteurs anonymes (quota ; l'IP n'est jamais stockée en clair).
#   OBLIGATOIRE en production (32 caractères min.). À générer : openssl rand -base64 48
IP_HASH_SECRET=changeme-ip-hash-secret-factice
# Raijin — analyses par jour UTC : visiteur anonyme (par empreinte d'IP), plan Gratuit, essai Pro 7 jours (Pro : illimité)
ANON_ANALYSIS_DAILY_LIMIT=3
FREE_ANALYSIS_DAILY_LIMIT=5
TRIAL_ANALYSIS_DAILY_LIMIT=50
# Raijin — analyses en échec (token inexistant…) remboursées par jour UTC et par sujet (utilisateur ou empreinte d'IP) ;
#   au-delà, l'échec reste décompté et le sujet reçoit 429 QUOTA_EXCEEDED jusqu'à minuit (protège les crédits Helius)
ANALYSIS_FAILED_DAILY_LIMIT=20
# Raijin — pannes des sources (503 UPSTREAM_UNAVAILABLE) remboursées par jour UTC et par sujet ; au-delà, l'analyse reste
#   décomptée (pas de refus : une panne n'est pas la faute de l'utilisateur, mais elle ne doit pas offrir d'analyses gratuites)
ANALYSIS_UPSTREAM_FAILED_DAILY_LIMIT=10
# Raijin — limite par IP et par minute sur POST /analyses, en plus du quota (vide = 10 en production, 60 en dev/test)
RATE_LIMIT_ANALYSIS_PER_MINUTE=
# Raijin — durée du cache Redis d'un résultat d'analyse, en secondes (avec clé Helius / sans clé, RPC public lent)
#   La même durée sert de fenêtre de déduplication du quota (même sujet + même mint : compté une fois tant
#   que le résultat est servi depuis le cache ; au-delà, une nouvelle collecte coûte des crédits et recompte).
ANALYSIS_CACHE_TTL_S=60
ANALYSIS_CACHE_TTL_NO_KEY_S=300
# Raijin — index.html du build web servi pour /t/<mint> avec les balises Open Graph injectées
#   (prod : volume en lecture seule ; build local : pnpm nx build web → dist/apps/web/browser/index.html).
#   Vide = HTML minimal avec un lien vers l'app.
WEB_INDEX_HTML_PATH=
# Raijin — dossier des polices WOFF de l'image OG (vide = assets/fonts du build de l'API, puis node_modules/@fontsource)
OG_FONTS_DIR=
# Raijin — sources simulées par des fixtures (tests e2e, démonstration locale sans réseau). 0 ou 1.
#   Refusé en production (l'API ne démarre pas). Rejoue les enregistrements de libs/api/solana/src/fixtures
#   (BONK, USDC, PYUSD, pump.fun récent, mint actif, honeypot, mint inexistant), sans clé Helius.
ANALYSIS_FIXTURES=0
# Raijin — dossier des fixtures rejouées (vide = libs/api/solana/src/fixtures depuis la racine du dépôt)
ANALYSIS_FIXTURES_DIR=

# ---------------------------------------------------------------------
# E-mails : Resend (prod) ou SMTP Mailpit (dev)
# ---------------------------------------------------------------------
# smtp (Mailpit en dev) ou resend (activé seulement si RESEND_API_KEY contient une vraie clé)
MAIL_PROVIDER=smtp
# Mailpit local (docker-compose.dev.yml) : SMTP sur le port hôte 1026, interface sur http://localhost:8026
SMTP_HOST=localhost
SMTP_PORT=1026
# Identifiants SMTP (vides pour Mailpit ; à renseigner seulement pour un relais SMTP authentifié)
SMTP_USER=
SMTP_PASSWORD=
# Resend — https://resend.com/api-keys — (optionnel en dev : simulation locale via Mailpit)
RESEND_API_KEY=re_factice
# Expéditeur (domaine vérifié sur https://resend.com/domains)
MAIL_FROM="Raijin <noreply@raijinshield.com>"
# Logo PNG de l'en-tête des e-mails (vide = APP_URL/icons/icon-192.png)
MAIL_LOGO_URL=

# ---------------------------------------------------------------------
# Stripe (mode test) — (optionnel en dev : simulation locale, BILLING_PROVIDER=fake)
# ---------------------------------------------------------------------
# fake (simulation locale : faux Checkout, webhooks signés localement ; REFUSÉ en production) ou stripe
#   (stripe sans clé valide : l'API démarre, paiement indisponible, 503 BILLING_NOT_CONFIGURED). docs/ARCHITECTURE.md §13.8
#   Vide = fake hors production, stripe en production. Une clé sk_live_ est refusée hors production (mode test seulement).
BILLING_PROVIDER=fake
# Stripe — https://dashboard.stripe.com/test/apikeys (clé secrète « sk_test_… », côté API uniquement, jamais journalisée)
STRIPE_SECRET_KEY=sk_test_factice
# Stripe — https://dashboard.stripe.com/test/webhooks (endpoint https://api.raijinshield.com/api/v1/billing/webhook,
#   événements : checkout.session.completed, customer.subscription.updated, customer.subscription.deleted,
#   invoice.payment_failed, invoice.paid ; version d'API de l'endpoint = STRIPE_API_VERSION de
#   libs/api/billing/src/lib/provider/stripe-billing.provider.ts ; puis « Signing secret » whsec_…).
# En local : la commande « stripe listen --forward-to localhost:3100/api/v1/billing/webhook » l'affiche.
# En simulation (BILLING_PROVIDER=fake), sert à signer les événements simulés ; vide = secret éphémère.
STRIPE_WEBHOOK_SECRET=whsec_factice
# Stripe — https://dashboard.stripe.com/test/apikeys (clé publiable « pk_test_… ») : NON utilisée (Checkout hébergé
#   par redirection) ; à laisser vide. Seule clé qui serait tolérée côté front.
STRIPE_PUBLISHABLE_KEY=
# Stripe — https://dashboard.stripe.com/test/products (produit « Raijin Pro », ID du prix récurrent mensuel 14,90 € TTC)
STRIPE_PRICE_PRO_MONTHLY=price_factice_mensuel
# Stripe — https://dashboard.stripe.com/test/products (même produit, ID du prix récurrent annuel 149 € TTC)
STRIPE_PRICE_PRO_YEARLY=price_factice_annuel
# Stripe — https://dashboard.stripe.com/test/settings/billing/portal (optionnel : ID « bpc_… » d'une configuration
#   du portail client ; vide = configuration par défaut du compte)
STRIPE_PORTAL_CONFIGURATION_ID=
# Raijin — prix affichés (centimes TTC, entiers) et devise ISO 4217 : doivent correspondre aux prix Stripe ci-dessus
#   (vérifiés au démarrage ; écart = paiement indisponible). Jamais en dur dans le front : servis par GET /billing/plans.
PRO_PRICE_MONTHLY_CENTS=1490
PRO_PRICE_YEARLY_CENTS=14900
BILLING_CURRENCY=EUR

# ---------------------------------------------------------------------
# Essai Pro sans carte (base de données uniquement, Stripe non utilisé ; docs/ARCHITECTURE.md §13)
# ---------------------------------------------------------------------
# Raijin — durée de l'essai Pro démarré à la vérification de l'e-mail, en jours
TRIAL_DAYS=7
# Raijin — job de fin d'essai et d'envoi des e-mails J+1 / J-2 (cron UTC, file BullMQ maintenance)
TRIAL_JOB_CRON="5 * * * *"
# Raijin — heure d'envoi des e-mails J+1 et J-2, heure de Paris (Europe/Paris) ; J0 part à la fin de l'essai
TRIAL_EMAIL_HOUR=10
# Raijin — conservation des empreintes d'essai (HMAC IP + user-agent), en jours (PROMPT.md : 90)
TRIAL_FINGERPRINT_RETENTION_DAYS=90
# Raijin — conservation des HMAC d'e-mails normalisés ayant eu un essai (un essai par e-mail, même après
#   suppression du compte), en jours : 730 = 24 mois
TRIAL_CLAIM_RETENTION_DAYS=730
# Raijin — un abonnement dans les N jours après la fin de l'essai compte comme une conversion
TRIAL_CONVERSION_WINDOW_DAYS=30
# Raijin — limite par utilisateur et par minute sur la création de sessions Checkout / portail (vide = 10)
RATE_LIMIT_BILLING_PER_MINUTE=

# ---------------------------------------------------------------------
# Push web (VAPID) — (optionnel en dev : sans clés, le push est indisponible, alertes par e-mail seulement)
# ---------------------------------------------------------------------
# VAPID — paire de clés générée localement, une fois par environnement (dev, prod), jamais commitée :
#   pnpm exec web-push generate-vapid-keys --json
#   (paquet web-push, docs : https://github.com/web-push-libs/web-push#command-line).
#   Copie publicKey → VAPID_PUBLIC_KEY et privateKey → VAPID_PRIVATE_KEY dans ton .env.
#   La clé privée reste côté API (jamais dans le front ni dans les logs) ; la clé publique est servie
#   par GET /api/v1/push/vapid-public-key. Changer de paire invalide tous les abonnements existants.
#   Sans clés en développement : paire éphémère générée à chaque démarrage (avertissement, abonnements perdus
#   au redémarrage) ; en production : push indisponible (jamais de génération).
VAPID_PUBLIC_KEY=
VAPID_PRIVATE_KEY=
# Contact VAPID exigé par les services push (mailto: ou https:)
VAPID_SUBJECT=mailto:support@raijinshield.com
# webpush (envoi réel) ou fake (tests e2e : notifications enregistrées en mémoire, aucun appel réseau ;
#   refusé en production)
PUSH_PROVIDER=webpush

# ---------------------------------------------------------------------
# Suivis, alertes et jobs (BullMQ sur Redis, docs/ARCHITECTURE.md §11)
# ---------------------------------------------------------------------
# Raijin — jobs programmés (réanalyse des suivis, envoi des alertes, purges). false dans les tests unitaires.
JOBS_ENABLED=true
# Raijin — préfixe des clés BullMQ dans Redis (le banc utilisera raijin-bench)
BULLMQ_PREFIX=raijin
# Raijin — route de déclenchement manuel des jobs pour les tests e2e (POST /api/v1/internal/jobs/:name/run,
#   POST /api/v1/internal/fixtures/:scenario avec ANALYSIS_FIXTURES=1, GET /api/v1/internal/push/outbox avec
#   PUSH_PROVIDER=fake). 0 ou 1. À 1, les planifications automatiques (planificateur, purge, résumé) sont retirées :
#   les tests déclenchent les jobs eux-mêmes. Refusé en production (l'API ne démarre pas).
JOBS_TEST_TRIGGER=0
# Raijin — suivis actifs par plan (Pro et essai : 50 ; Gratuit : 3), relus avec le plan en base à chaque requête
FREE_WATCH_LIMIT=3
PRO_WATCH_LIMIT=50
# Raijin — historique des alertes affiché, en jours (données conservées 90 jours pour tous)
FREE_ALERT_HISTORY_DAYS=30
PRO_ALERT_HISTORY_DAYS=90
# Raijin — période du planificateur des réanalyses, en secondes
WATCH_TICK_SECONDS=60
# Raijin — intervalles des passes par mint suivi, en minutes : rapide (autorités + pool, par lots),
#   holders (top 20), complète (verdict). Étirés automatiquement si le budget de crédits ne suffit pas.
WATCH_FAST_INTERVAL_MIN=5
WATCH_HOLDERS_INTERVAL_MIN=30
WATCH_FULL_INTERVAL_MIN=360
# Helius — part des crédits journaliers de l'API réservée aux suivis (≤ HELIUS_DAILY_CREDIT_BUDGET ;
#   https://www.helius.dev/docs/billing/credits). 12000 sur 22000 : les analyses à la demande gardent ≥ 10000.
WATCH_DAILY_CREDIT_BUDGET=12000
# Raijin — une alerte du même type pour le même mint au plus toutes les N minutes (sauf aggravation)
ALERT_COOLDOWN_MINUTES=360
# Raijin — délai de regroupement des alertes d'un utilisateur dans un seul e-mail, en secondes ; plafond par jour
ALERT_EMAIL_BATCH_DELAY_S=120
ALERT_EMAIL_DAILY_MAX=20
# Raijin — rétention (purge quotidienne) : analyses, événements produit, compteurs, alertes (empreintes d’essai : TRIAL_FINGERPRINT_RETENTION_DAYS)
RETENTION_DAYS=90
# Raijin — heure de la purge quotidienne (cron UTC)
PURGE_CRON="30 3 * * *"
# Raijin — URL de base des images des e-mails (Rai en PNG 2x) ; vide = APP_URL/email
MAIL_ASSETS_BASE_URL=
# Raijin — maintenance programmée : 1 = toutes les routes sauf /health répondent 503 MAINTENANCE
MAINTENANCE_MODE=0

# ---------------------------------------------------------------------
# Scan de wallet (lecture seule, Pro et essai Pro, docs/ARCHITECTURE.md §12)
# ---------------------------------------------------------------------
# Raijin — scans de wallet par jour (jour UTC) : Pro et essai Pro. Gratuit : aucun scan (403).
WALLET_SCAN_DAILY_LIMIT_PRO=20
WALLET_SCAN_DAILY_LIMIT_TRIAL=10
# Raijin — limite par utilisateur et par minute sur POST /wallet-scans, en plus du quota (vide = 5 en production, 60 en dev/test)
RATE_LIMIT_WALLET_SCAN_PER_MINUTE=
# Helius — part des crédits journaliers de l'API réservée aux scans de wallet
#   (https://www.helius.dev/docs/billing/credits ; WATCH_DAILY_CREDIT_BUDGET + WALLET_DAILY_CREDIT_BUDGET
#   ≤ HELIUS_DAILY_CREDIT_BUDGET). 3000 : ≈ 55 scans à froid par jour, les analyses gardent ≥ 7000.
WALLET_DAILY_CREDIT_BUDGET=3000
# Raijin — tokens analysés au plus par scan (les plus gros en valeur d'abord), avec et sans clé Helius
WALLET_SCAN_MAX_TOKENS=20
WALLET_SCAN_MAX_TOKENS_NO_KEY=8
# Raijin — au-delà de ce nombre de comptes de tokens, le scan est refusé (WALLET_TOO_LARGE)
WALLET_SCAN_MAX_ACCOUNTS=1000
# Raijin — prix demandés à DexScreener au plus par scan (lots de 30, gratuit) ; les autres tokens : valeur inconnue
WALLET_SCAN_PRICE_LOOKUP_MAX=150
# Raijin — en dessous de cette valeur (USD, prix connu), un token est « poussière » : listé, non analysé
WALLET_SCAN_DUST_USD=1
# Raijin — échéance globale d'un scan (ms) : au-delà, les tokens restants sont « indisponibles » (résultat partiel)
WALLET_SCAN_DEADLINE_MS=15000
# Raijin — cache du résultat d'un wallet (s), avec et sans clé Helius ; aucune adresse n'est stockée en base
WALLET_SCAN_CACHE_TTL_S=120
WALLET_SCAN_CACHE_TTL_NO_KEY_S=600
# Raijin — cache du verdict rapide par mint (s) ; une analyse complète plus récente que
#   WALLET_REUSE_ANALYSIS_MAX_AGE_S est réutilisée telle quelle
WALLET_TOKEN_VERDICT_TTL_S=3600
WALLET_REUSE_ANALYSIS_MAX_AGE_S=3600

# ---------------------------------------------------------------------
# Radar des nouveaux tokens (v1.1, Pro et essai Pro, docs/RADAR.md §6) : aucun secret
#   Sources publiques sans clé : DexScreener (https://docs.dexscreener.com/api/reference, 60 req/min sur
#   /token-profiles et /community-takeovers) et RugCheck (https://api.rugcheck.xyz/swagger/index.html).
#   Jamais Helius ni le RPC public. Toutes les variables sont facultatives : vide = valeur par défaut.
# ---------------------------------------------------------------------
# Raijin — drapeau unique du radar (décision D3, docs/DEPLOY.md A17) : seule la valeur 1 l'ouvre. Variable publique
#   (pas un secret). Sur le serveur : se règle dans infra/.env (/srv/raijin/<env>/env/.env), PAS dans .env.api (une
#   valeur de .env.api est ignorée) ; la même valeur est imposée à raijin-api et passée au build de la landing.
#   Défaut si absente : 0 en production, 1 sur le dev. Coupé : jobs radar arrêtés, GET radar → 404 RADAR_DISABLED,
#   radar absent de l'app et de la landing. Activation en production par toi seulement (A17 : accord ou CGU
#   RugCheck consignés dans docs/OPS-LOG.md, plus la variable GitHub RAIJIN_RADAR_ENABLED=1 pour la landing).
RADAR_ENABLED=1
# Raijin — période du job radar-discover (s, 60 à 3600) : 2 appels DexScreener par passe
RADAR_DISCOVER_SECONDS=120
# Raijin — période du job radar-check (s, 30 à 3600)
RADAR_CHECK_SECONDS=60
# Raijin — entrées contrôlées au plus par passe (1 rapport RugCheck chacune) ;
#   RADAR_CHECKS_PER_TICK × 60 / RADAR_CHECK_SECONDS ≤ RADAR_RUGCHECK_PER_MIN, sinon démarrage refusé
RADAR_CHECKS_PER_TICK=4
# Raijin — nouvelles entrées au plus par heure glissante (au-delà : ignorées, comptées dans JobRun.details.skipped)
RADAR_MAX_NEW_PER_HOUR=60
# Raijin — recontrôles après la découverte (minutes, croissants, 5 au plus, dans la fenêtre) : 3 contrôles par token au total
RADAR_RECHECK_AFTER_MINUTES=60,360
# Raijin — fenêtre affichée (heures, 1 à 72) ; au-delà, l'entrée passe en EXPIRED
RADAR_WINDOW_HOURS=24
# Raijin — fréquence de rafraîchissement annoncée à l'écran (minutes, 1 à 60)
RADAR_REFRESH_MINUTES=5
# RugCheck — débit maximal du radar (rapports par minute, 1 à 15 ; limite publique annoncée : 15) ;
#   s'ajoute au seau des analyses à la demande
RADAR_RUGCHECK_PER_MIN=6
# Raijin — rétention des entrées du radar (jours, 1 à 90 ; ≥ fenêtre), purge par le job radar-purge (PURGE_CRON)
RADAR_RETENTION_DAYS=7

# ---------------------------------------------------------------------
# Bot Telegram (docs/BOT.md) — service séparé apps/bot (conteneur raijin-bot) ; l'API n'a besoin que du
#   jeton de service et du nom du bot. Tout est facultatif tant que le bot n'existe pas : sans
#   TELEGRAM_BOT_TOKEN, le bot ne démarre qu'en BOT_TRANSPORT=fake en local, et en mode désactivé en
#   production (santé seule, aucun appel sortant) ; sans BOT_SERVICE_TOKEN côté API, les routes
#   /api/v1/internal/bot/* répondent 404 et le bouton « Connecter Telegram » est masqué.
#   VPS : section « Bot Telegram » de infra/.env (bloc « Production (VPS) » plus bas) + BOT_SERVICE_TOKEN et
#   TELEGRAM_BOT_USERNAME dans infra/.env.api.
# ---------------------------------------------------------------------
# Telegram — SECRET, jamais lu ni affiché par Claude : https://t.me/BotFather → /newbot (ou /mybots →
#   ton bot → API Token). Lu par apps/bot uniquement.
TELEGRAM_BOT_TOKEN=
# Telegram — SECRET envoyé par Telegram dans l'en-tête X-Telegram-Bot-Api-Secret-Token de chaque webhook
#   (1 à 256 caractères A-Z a-z 0-9 _ -, https://core.telegram.org/bots/api#setwebhook). À générer :
#   openssl rand -hex 32. Lu par apps/bot uniquement (vide = webhook refusé, mode polling seulement en dev).
TELEGRAM_WEBHOOK_SECRET=
# Telegram — identifiant public du bot, sans @ (deep links https://t.me/<identifiant>?start=link_…).
#   Lu par apps/bot, apps/api et la LANDING au build (vide = bloc Telegram masqué sur la landing).
TELEGRAM_BOT_USERNAME=RaijinShieldBot
# Raijin — SECRET partagé bot → API (Authorization: Bearer …, routes /api/v1/internal/bot/*), à générer :
#   openssl rand -hex 32. Même valeur dans l'env de apps/api et de apps/bot. 32 caractères au moins : une valeur
#   factice ou plus courte bloque le démarrage de l'API en production (ignorée avec un avertissement en dev).
BOT_SERVICE_TOKEN=
# Raijin — SECRET de hachage des identifiants de chat dans les journaux du bot (HMAC-SHA256), à générer :
#   openssl rand -hex 32. Lu par apps/bot uniquement.
BOT_LOG_SALT=
# Raijin — réception des mises à jour : polling (dev, aucun tunnel), webhook (production), fake (faux
#   serveur Bot API local, sans compte Telegram : tests et démonstration). Vide = polling en dev, webhook en prod.
BOT_TRANSPORT=
# Raijin — URL publique du webhook (production uniquement ; routée par Traefik vers raijin-bot)
BOT_WEBHOOK_URL=https://api.raijinshield.com/telegram/webhook
# Raijin — racine de l'API Bot (vide = https://api.telegram.org ; mode fake : http://localhost:8081 ;
#   refusée en production si différente de la valeur officielle)
TELEGRAM_API_ROOT=
# Raijin — port d'écoute du bot (webhook + /health), jamais publié sur l'hôte en production
BOT_PORT=3300
# Raijin — URL interne de l'API vue par le bot (prod : http://raijin-api:3000/api/v1, réseau Docker interne)
RAIJIN_API_INTERNAL_URL=http://localhost:3100/api/v1
# Raijin — Redis du bot (anti-spam, verrous, file d'envoi BullMQ) ; prod : utilisateur ACL raijin-bot
#   (REDIS_BOT_PASSWORD, clés raijin-bot:* seulement). Dev : base 4 du Redis local.
BOT_REDIS_URL=redis://localhost:6380/4
BOT_BULLMQ_PREFIX=raijin-bot
# Raijin — analyses par jour d'un utilisateur Telegram non lié (lu par apps/api ; vide = 5)
BOT_UNLINKED_ANALYSES_PER_DAY=5
# Raijin — retard des alertes Telegram du plan Gratuit, en secondes, de 0 à 3600 (lu par apps/api ; vide = 600 ;
#   Pro et essai : 0 ; au-delà de 3600 l'API refuse de démarrer)
BOT_FREE_ALERT_DELAY_SECONDS=600
# Raijin — requêtes internes du bot par minute et par utilisateur ou chat Telegram (lu par apps/api ; vide = 30).
#   Le bot appelle l'API depuis une seule IP : la limite globale par IP ne s'applique pas à /internal/bot/*.
BOT_RATE_LIMIT_PER_SUBJECT_PER_MINUTE=
# Raijin — analyses maximales par heure et par groupe (lu par apps/bot ; vide = 20)
BOT_GROUP_ANALYSES_PER_HOUR=20
# Raijin — période de réclamation des alertes dues auprès de l'API (s, 5 à 120 ; vide = 10)
BOT_ALERT_POLL_SECONDS=10
# Raijin — travailleur d'alertes Telegram (on | off ; vide = on). Une seule instance active à la fois (bail Redis).
BOT_ALERT_WORKER=on

# ---------------------------------------------------------------------
# Google — (optionnel en dev : simulation locale, intégrations désactivées si vide ; docs/ARCHITECTURE.md §14.6)
# ---------------------------------------------------------------------
# GA4 — https://analytics.google.com/ → Administration → Flux de données → ton flux web (« G-XXXXXXX »)
#   Lu par la LANDING au build (valeur publique) ; vide = ni GA4 ni bannière de consentement sur la landing.
GA4_MEASUREMENT_ID=
# GA4 — https://analytics.google.com/ → Administration → Paramètres de la propriété (« ID de propriété », numérique)
#   Lu par l'API (écrans Trafic, Vue d'ensemble, Acquisition de l'admin).
GA4_PROPERTY_ID=
# Google Cloud — https://console.cloud.google.com/iam-admin/serviceaccounts → compte de service → Clés → JSON
#   APIs à activer : https://console.cloud.google.com/apis/library/analyticsdata.googleapis.com
#                    https://console.cloud.google.com/apis/library/searchconsole.googleapis.com
#   Accès en LECTURE seule : GA4 → Administration → Gestion des accès à la propriété → e-mail du compte de service,
#   rôle « Lecteur » ; Search Console → Paramètres → Utilisateurs et autorisations → « Restreint ».
#   Portées demandées par l'API : analytics.readonly et webmasters.readonly (rien d'autre).
#   Colle le JSON sur une seule ligne (ou en base64 : base64 -w0 cle.json). Jamais commité, jamais journalisé.
GOOGLE_SERVICE_ACCOUNT_JSON=
# Search Console — https://search.google.com/search-console (propriété, ex. sc-domain:raijinshield.com)
SEARCH_CONSOLE_SITE_URL=
# Search Console — https://search.google.com/search-console → Ajouter une propriété → Balise HTML (valeur de content)
#   Lu par la LANDING au build (balise meta google-site-verification) ; inutile avec une propriété de domaine (DNS).
GOOGLE_SITE_VERIFICATION=
# Raijin — google (lecture réelle, si GOOGLE_SERVICE_ACCOUNT_JSON est fourni) ou fake (données simulées déterministes,
#   dev et tests e2e ; REFUSÉ en production). Vide = google si le JSON est fourni, sinon « Non connecté ».
ANALYTICS_PROVIDER=
# Raijin — durée du cache Redis des réponses Google, en secondes (PROMPT.md §4.7 : 1 h) ; erreurs gardées 5 min
ANALYTICS_CACHE_TTL_S=3600

# ---------------------------------------------------------------------
# Espace admin (rôle ADMIN par CLI, 2FA TOTP, agrégats, alertes ; docs/ARCHITECTURE.md §14)
# ---------------------------------------------------------------------
# Raijin — rôle ADMIN : jamais depuis l'interface. pnpm nx run api:make-admin --email=ton@email (--revoke pour retirer)
# Raijin — session admin : expiration après N minutes sans activité admin, et durée maximale après la saisie du code
ADMIN_SESSION_IDLE_MINUTES=30
ADMIN_SESSION_MAX_HOURS=8
# Raijin — nom affiché dans l'application d'authentification (Google Authenticator, 1Password, Aegis…)
ADMIN_TOTP_ISSUER="Raijin Shield"
# Raijin — codes 2FA faux tolérés avant blocage temporaire (compteur Redis par compte), durée du blocage
ADMIN_TOTP_MAX_ATTEMPTS=5
ADMIN_TOTP_LOCKOUT_MINUTES=15
# Raijin — requêtes par minute et par compte admin sur les routes admin/* (throttler « admin », en plus de la limite globale)
RATE_LIMIT_ADMIN_PER_MINUTE=120
# Raijin — agrégats nocturnes DailyMetric (cron UTC, file maintenance) : AVANT la purge (PURGE_CRON), qui ne supprime
#   les événements d'un jour qu'une fois ce jour agrégé
METRICS_CRON="15 2 * * *"
# Raijin — vérification des alertes admin (cron UTC) : job en échec N fois de suite, quota au-delà du ratio
ADMIN_ALERTS_CRON="*/10 * * * *"
ADMIN_ALERT_JOB_FAILURES=3
ADMIN_ALERT_QUOTA_RATIO=0.8
# Jupiter — plafond d'appels de devis par jour UTC pour le calcul du ratio (sans clé : 0,5 req/s,
#   https://developers.jup.ag/docs/api-rate-limit) ; vide = appels comptés sans ratio ni alerte
JUPITER_DAILY_CALL_BUDGET=40000
# RugCheck — plafond d'appels par jour UTC (limite publique non documentée, https://api.rugcheck.xyz/swagger/index.html) ;
#   vide = appels comptés sans ratio ni alerte
RUGCHECK_DAILY_CALL_BUDGET=
# Raijin — conservation du journal d'audit (AuditLog), en jours
AUDIT_LOG_RETENTION_DAYS=365

# ---------------------------------------------------------------------
# Seed de développement (pnpm nx run api-prisma:seed) — optionnel
# ---------------------------------------------------------------------
# Mot de passe du compte local dev@raijin.local (12 caractères min.) ; vide = généré et affiché une fois
SEED_USER_PASSWORD=

# ---------------------------------------------------------------------
# Sentry — (optionnel en dev : désactivé si vide)
# ---------------------------------------------------------------------
# Sentry — https://sentry.io/settings/projects/ → ton projet → Client Keys (DSN)
SENTRY_DSN_API=
SENTRY_DSN_WEB=
SENTRY_ENVIRONMENT=development
```

## Validation au démarrage (`libs/api/core`, `loadConfig`)

- **Production** (`NODE_ENV=production`) : l'API refuse de démarrer si `JWT_ACCESS_SECRET`,
  `COOKIE_SECRET` ou `IP_HASH_SECRET` est absente, factice (`changeme…`, `…factice`) ou plus courte que 32 caractères,
  si `DATABASE_URL`, `REDIS_URL` ou `TRUST_PROXY` manque, si `COOKIE_SECURE` n'est pas `true`, si une origine
  n'est pas en HTTPS, si `MAIL_PROVIDER=resend` sans vraie `RESEND_API_KEY`, ou si
  `ANALYSIS_FIXTURES` est activé, si `JOBS_TEST_TRIGGER=1` ou `PUSH_PROVIDER=fake`, si une seule des deux clés
  VAPID est fournie (les deux ou aucune : sans clés, push indisponible), ou si `WATCH_DAILY_CREDIT_BUDGET`
  dépasse `HELIUS_DAILY_CREDIT_BUDGET`, ou `WATCH_DAILY_CREDIT_BUDGET + WALLET_DAILY_CREDIT_BUDGET` aussi (phase 5), ou si
  `BILLING_PROVIDER=fake` (phase 6, `loadBillingConfig` de `libs/api/billing` ; `stripe` sans clé valide démarre en mode
  paiement indisponible ; hors production, une clé `sk_live_` est refusée) (ou si `PURGE_CRON` n'est pas un cron à 5 champs, `VAPID_SUBJECT` ni
  `mailto:` ni `https:`). Toujours (tous environnements), le démarrage est refusé si une variable `RADAR_*` sort de ses
  bornes, si `RADAR_CHECKS_PER_TICK × 60 / RADAR_CHECK_SECONDS` dépasse `RADAR_RUGCHECK_PER_MIN`, si un recontrôle de
  `RADAR_RECHECK_AFTER_MINUTES` tombe hors de `RADAR_WINDOW_HOURS`, ou si `RADAR_RETENTION_DAYS` ne couvre pas la fenêtre (v1.1). Les messages
  citent le nom de la variable, jamais sa valeur.
- **Développement / test** : valeurs de repli non secrètes (ports locaux 5433 / 6380 / 1026) ; les
  secrets absents ou factices sont générés aléatoirement à chaque démarrage, avec un avertissement
  (les sessions ne survivent donc pas à un redémarrage tant qu'aucun secret n'est fourni).
- Tests e2e de l'API (`pnpm nx e2e api-e2e`) : l'API construite est lancée par Jest (`apps/api-e2e/src/support/
  api-server.ts`) sur le port 3200 avec `ANALYSIS_FIXTURES=1`, `JOBS_TEST_TRIGGER=1`, `PUSH_PROVIDER=fake`,
  `ALERT_EMAIL_BATCH_DELAY_S=1`, `ALERT_COOLDOWN_MINUTES=0`, `ANALYTICS_PROVIDER=fake` (Google simulé, phase 6 bis), `BULLMQ_PREFIX=raijin-e2e` ; journal dans
  `dist/api-e2e/api.log`.
- Phase 6 bis : en production, l'API refuse aussi de démarrer si `TOTP_ENCRYPTION_KEY` est absente, factice ou ne
  décode pas 32 octets, ou si `ANALYTICS_PROVIDER=fake`. Un `GOOGLE_SERVICE_ACCOUNT_JSON` illisible ne bloque pas le
  démarrage : l'admin affiche l'erreur `auth_failed`.
- L'état `configured` / `not_configured` des services (ex-`GET /api/v1/health/config`, public) n'est plus servi que
  par `GET /api/v1/admin/health` (champ `services`), sans aucune valeur (phase 6 bis, mineur M3).


## Production (VPS) — phase 8

Sur le VPS, **deux** fichiers (trois avec le banc), dans `infra/` du dépôt cloné (ignorés par Git, droits `chmod 600`) ; procédure
complète dans `docs/DEPLOY.md`, partie A. En déploiement continu (partie C), les mêmes fichiers sont dans
`/srv/raijin/prod/env/` (`.env`, `.env.api`, `.env.bench-api`) :

| Fichier | Lu par | Contenu |
|---|---|---|
| `infra/.env` | `docker compose` (interpolation de `infra/docker-compose.yml`) et les scripts `infra/*.sh` | domaines, Traefik, mots de passe Postgres/Redis, basicAuth du banc, variables publiques du build de la landing, sauvegardes, veille, section « Bot Telegram » (secrets transmis au seul conteneur `raijin-bot`) |
| `infra/.env.api` | conteneur `raijin-api` (`env_file`) | variables applicatives : blocs ci-dessus (secrets JWT, cookies, Resend, Stripe, Helius, VAPID, Google…) |
| `infra/.env.bench-api` | conteneur `raijin-bench-api` (`infra/deploy.sh --bench`) | variables du banc : bloc « Banc » ci-dessous |

**En-tête secret de Traefik** (`EDGE_SHARED_SECRET`, docs/SECURITY.md §17, condition (a) de l'option B du réseau du
dev) : **générée sur le VPS** pour la production (`openssl rand -hex 32`, jamais dans le dépôt ni dans GitHub), fournie
au conteneur `raijin-api` et à Traefik, qui pose la même valeur dans l'en-tête **`X-Raijin-Edge`** de chaque requête
relayée (câblage : `infra/` et `docs/DEPLOY.md`). Comportement de l'API (`libs/api/core/src/lib/http/edge-guard.ts`,
premier middleware) :
- définie : toute requête sans en-tête valide reçoit **403** `{ code: "FORBIDDEN", message: "Accès refusé." }`
  (`no-store`), sauf **`/api/v1/health`** et **`/api/v1/health/…`** (healthcheck Docker de l'image et healthcheck du
  load balancer Traefik, qui n'appliquent pas les middlewares) et le préfixe **`/api/v1/internal/bot/…`** (appels
  internes du bot, protégés par leur propre jeton de service ; exemption par préfixe, que ces routes existent ou non) ;
- sans en-tête valide (routes exemptées comprises), `X-Forwarded-For`, `X-Forwarded-Host/Proto/Port`, `X-Real-IP` et
  `Forwarded` sont **supprimés** : l'IP retenue (rate limiting, verrouillage, plafond de l'espace admin, empreinte
  anonyme, journal d'audit) est celle de la socket, même avec `TRUST_PROXY=1` ;
- comparaison à temps constant sur l'empreinte SHA-256 ; l'en-tête est retiré de la requête après contrôle (jamais
  journalisé ni renvoyé) ;
- absente, vide ou factice : contrôle **désactivé** (local, tests, dev) ; en production, le démarrage reste autorisé
  (ne casse pas un déploiement existant) avec un **avertissement** au démarrage ; définie : 32 à 256 caractères
  ASCII visibles, sinon refus de démarrer.

**Imposées par `infra/docker-compose.yml`** (inutile de les mettre dans `infra/.env.api`, elles seraient ignorées) :
`NODE_ENV=production`, `API_PORT=3000`, `APP_URL`, `LANDING_URL`, `API_URL`, `CORS_ORIGINS` (calculées depuis les
domaines), `DATABASE_URL`, `REDIS_URL`, `BULLMQ_PREFIX=raijin`, `TRUST_PROXY=1` (un seul proxy : Traefik),
`COOKIE_SECURE=true`, `COOKIE_DOMAIN` vide, `WEB_INDEX_HTML_PATH=/app/web/index.html` (copié du build web du même
commit), `ANALYSIS_FIXTURES=0`, `JOBS_TEST_TRIGGER=0`. `REDIS_URL` utilise l'utilisateur ACL Redis `raijin-api`
(`redis://raijin-api:<REDIS_PASSWORD>@raijin-redis:6379`), limité aux clés et canaux `raijin:*`.

Modèle de `infra/.env` (valeurs **factices**) :

```dotenv
# ---------------------------------------------------------------------
# Traefik existant (NE PAS le modifier : on ne fait que s'y raccorder)
# ---------------------------------------------------------------------
# Nom exact du réseau Docker de Traefik : docker network ls (docs/DEPLOY.md A2)
TRAEFIK_NETWORK=traefik_factice
# Nom de l'entrypoint HTTPS de Traefik (souvent websecure) : docker inspect <conteneur traefik> (A2)
TRAEFIK_ENTRYPOINT=websecure
# Nom du certresolver Let's Encrypt déjà configuré (souvent letsencrypt ou le) (A2)
TRAEFIK_CERTRESOLVER=letsencrypt

# ---------------------------------------------------------------------
# Domaines (OVH, enregistrements A/AAAA vers le VPS : docs/DEPLOY.md A3)
# ---------------------------------------------------------------------
LANDING_DOMAIN=raijinshield.com
APP_DOMAIN=app.raijinshield.com
API_DOMAIN=api.raijinshield.com
BENCH_DOMAIN=banc.raijinshield.com

# ---------------------------------------------------------------------
# Déploiement continu (fichier /srv/raijin/prod/env/.env seulement, docs/DEPLOY.md C3 et C5) : activation de la prod
# (vérification du jeton OIDC des dépôts et de la tête de main). Valeurs publiques.
# ---------------------------------------------------------------------
DEPLOY_GITHUB_REPOSITORY=compte-factice/raijin
DEPLOY_GIT_REMOTE=git@github.com:compte-factice/raijin.git

# ---------------------------------------------------------------------
# Postgres et Redis (réseau interne, jamais exposés). À générer : openssl rand -hex 32 (une valeur par variable)
# Hexadécimal uniquement (insérés tels quels dans DATABASE_URL / REDIS_URL).
# Changer RAIJIN_DB_PASSWORD / BENCH_DB_PASSWORD : appliqué au déploiement suivant (ALTER ROLE).
# POSTGRES_SUPERUSER_PASSWORD : fixé à la création du volume ; le changer ensuite n'a plus d'effet.
# ---------------------------------------------------------------------
POSTGRES_SUPERUSER_PASSWORD=changeme-factice-hex
RAIJIN_DB_PASSWORD=changeme-factice-hex
BENCH_DB_PASSWORD=changeme-factice-hex
# Redis : ACL par application (docs/ARCHITECTURE.md §17.5), utilisateur « default » désactivé.
#   REDIS_PASSWORD       → utilisateur raijin-api   (clés raijin:*, API Raijin et ses files BullMQ « raijin »)
#   REDIS_BENCH_PASSWORD → utilisateur raijin-bench (clés raijin-bench:*, banc) ; vide = utilisateur désactivé.
#     Obligatoire pour infra/deploy.sh --bench, différent de REDIS_PASSWORD. Changer l'un des deux : appliqué au
#     déploiement suivant (raijin-redis redémarre, les données restent dans le volume).
REDIS_PASSWORD=changeme-factice-hex
REDIS_BENCH_PASSWORD=
#   REDIS_BOT_PASSWORD   → utilisateur raijin-bot (clés raijin-bot:*, bot Telegram, docs/BOT.md §10) ; vide = désactivé.
#     Obligatoire pour infra/deploy.sh --bot, différent des deux autres. Injecté dans BOT_REDIS_URL par le compose.
#     Déploiement continu : renseigné = raijin-bot démarré (si son image est livrée, docs/DEPLOY.md A16).
REDIS_BOT_PASSWORD=
# En-tête X-Raijin-Edge posé par Traefik vers raijin-api et raijin-bench-api (option B du dev, docs/SECURITY.md §17) :
#   64 hex, généré par infra/vps-setup.sh (openssl rand -hex 32), PROD seulement (vide ou absent dans le dev, sinon refus).
EDGE_SHARED_SECRET=changeme-factice-hex

# ---------------------------------------------------------------------
# Bot Telegram (conteneur raijin-bot, docs/DEPLOY.md A16). Seules ces variables sont transmises au bot.
# Imposées par le compose (inutile de les écrire) : NODE_ENV, BOT_PORT=3300, BOT_TRANSPORT=webhook,
#   TELEGRAM_API_ROOT (officielle), BOT_WEBHOOK_URL=https://<API_DOMAIN>/telegram/webhook,
#   RAIJIN_API_INTERNAL_URL=http://raijin-api:3000/api/v1 (réseau interne), BOT_REDIS_URL, BOT_BULLMQ_PREFIX, URLs.
# Sans TELEGRAM_BOT_TOKEN : mode désactivé (santé 200, webhook 401, aucun appel sortant).
# ---------------------------------------------------------------------
# Telegram — SECRET : https://t.me/BotFather → /newbot (prod : RaijinShieldBot ; dev : un AUTRE bot, ex. RaijinShieldDevBot)
TELEGRAM_BOT_TOKEN=
# Telegram — SECRET du webhook (en-tête X-Telegram-Bot-Api-Secret-Token) : openssl rand -hex 32
TELEGRAM_WEBHOOK_SECRET=
# Telegram — identifiant public du bot, sans @ (le même dans infra/.env.api)
TELEGRAM_BOT_USERNAME=RaijinShieldBot
# Raijin — SECRET partagé bot → API : openssl rand -hex 32, MÊME valeur que BOT_SERVICE_TOKEN de infra/.env.api
BOT_SERVICE_TOKEN=
# Raijin — SECRET de hachage des identifiants de chat dans les journaux du bot : openssl rand -hex 32
BOT_LOG_SALT=
# Réglages facultatifs (vides = défauts du bloc « Bot Telegram » plus haut)
BOT_GROUP_ANALYSES_PER_HOUR=
BOT_ALERT_POLL_SECONDS=
BOT_ALERT_WORKER=

# ---------------------------------------------------------------------
# Landing : valeurs PUBLIQUES lues au build (exportées par infra/deploy.sh ; APP_URL = https://APP_DOMAIN)
# ---------------------------------------------------------------------
# GA4 — https://analytics.google.com/ → Administration → Flux de données (« G-XXXXXXXXXX ») ; vide = pas de GA4
GA4_MEASUREMENT_ID=
# Search Console — valeur content de la balise HTML ; vide si la propriété est vérifiée par DNS
GOOGLE_SITE_VERIFICATION=

# ---------------------------------------------------------------------
# Banc (phase 8 bis) : basicAuth Traefik en amont de banc.raijinshield.com
# Hash bcrypt : htpasswd -nBC 12 kyoshiro (paquet apache2-utils, coût bcrypt 12). ENTRE APOSTROPHES (le hash contient des $).
# ---------------------------------------------------------------------
BENCH_BASIC_AUTH_USERS='kyoshiro:$2y$05$hash-bcrypt-factice'

# ---------------------------------------------------------------------
# Sauvegardes (infra/backup.sh, docs/DEPLOY.md A9)
# ---------------------------------------------------------------------
BACKUP_DIR=/var/backups/raijin
BACKUP_RETENTION_DAYS=7
# Remote rclone chiffré vers le bucket B2 dédié (rclone config ; vide = pas de copie hors site)
#   B2 — https://secure.backblaze.com/b2_buckets.htm (bucket privé raijin-backups) et
#   https://secure.backblaze.com/app_keys.htm (clé limitée à ce bucket)
BACKUP_RCLONE_REMOTE=raijin-b2-crypt:postgres

# ---------------------------------------------------------------------
# Veille (infra/watchdog.sh, docs/DEPLOY.md A11). E-mail envoyé avec RESEND_API_KEY et MAIL_FROM de infra/.env.api
# ---------------------------------------------------------------------
WATCHDOG_ALERT_EMAIL=toi@exemple.invalid
WATCHDOG_FAILS_BEFORE_ALERT=2
WATCHDOG_REMIND_HOURS=6
WATCHDOG_DISK_PCT=85
WATCHDOG_MIN_MEM_MB=200
WATCHDOG_EXTERNAL=1
```

Valeurs de `infra/.env.api` propres à la production (le reste : blocs ci-dessus, avec de vraies valeurs) :
`MAIL_PROVIDER=resend`, `RESEND_API_KEY`, `BILLING_PROVIDER=stripe`, `PUSH_PROVIDER=webpush`, `VAPID_PUBLIC_KEY` /
`VAPID_PRIVATE_KEY` (paire **de production**, distincte de celle de dev), `TOTP_ENCRYPTION_KEY`, `IP_HASH_SECRET`,
`JWT_ACCESS_SECRET`, `COOKIE_SECRET`, `SENTRY_ENVIRONMENT=production`. Les blocs « Seed de développement » et les
variables `SMTP_*` sont inutiles en production.

## Dev (VPS) — environnement dev.raijinshield.com

Projet Compose `raijin-dev` à côté de la production (docs/DEPLOY.md, partie C). Mêmes noms de variables que le bloc
« Production (VPS) », avec des **valeurs propres au dev** (aucun mot de passe, clé ou secret commun avec la prod).
En déploiement continu, les fichiers sont dans `/srv/raijin/dev/env/` (`.env`, `.env.api`, droits 600) ; dans un
dépôt cloné, `infra/.env.dev` et `infra/.env.dev.api` (`infra/deploy.sh --env dev`).

Modèle de `/srv/raijin/dev/env/.env` (valeurs **factices** ; fichier `root:deploy-dev` 640, édité par `sudo nano`,
docs/DEPLOY.md C3) :

```dotenv
# Préfixe de tous les noms Docker du dev (conteneurs, images, routeurs Traefik, réseau, volumes) : ne pas changer
RAIJIN_NAME=raijin-dev
# Réseau d'entrée du dev (docs/DEPLOY.md C2, ta décision) :
#   traefik-shared (défaut, option B) : TRAEFIK_NETWORK = réseau du Traefik existant, le MÊME que la prod (A2) ;
#     le conteneur Traefik (créé par MTC) n'est pas modifié ;
#   dedicated (option A) : TRAEFIK_NETWORK=raijin-dev-edge, rejoint par Traefik (docker network connect).
RAIJIN_DEV_EDGE=traefik-shared
TRAEFIK_NETWORK=traefik_factice
# Entrypoint et certresolver : les MÊMES valeurs que la production (docs/DEPLOY.md A2)
TRAEFIK_ENTRYPOINT=websecure
TRAEFIK_CERTRESOLVER=letsencrypt
# Domaines du dev (enregistrements A : docs/DEPLOY.md A3) : chacun commence par « dev. » ou « …-dev. » (contrôlé)
LANDING_DOMAIN=landing-dev.raijinshield.com
APP_DOMAIN=dev.raijinshield.com
API_DOMAIN=api-dev.raijinshield.com
# Postgres et Redis DU DEV : openssl rand -hex 32, une valeur par variable, différentes de la prod
POSTGRES_SUPERUSER_PASSWORD=changeme-factice-hex
RAIJIN_DB_PASSWORD=changeme-factice-hex
# Base raijin_bench créée par le script d'init commun (inutilisée en dev) : une valeur quand même
BENCH_DB_PASSWORD=changeme-factice-hex
REDIS_PASSWORD=changeme-factice-hex
# Bot Telegram du dev (docs/DEPLOY.md A16) : utilisateur Redis raijin-bot du dev ; vide = bot non démarré
REDIS_BOT_PASSWORD=
# basicAuth Traefik devant tout le dev (app, landing, API) et mot de passe de Mailpit (MP_UI_AUTH) :
# htpasswd -nBC 12 <utilisateur>, UN SEUL utilisateur
# ENTRE APOSTROPHES (le hash contient des $). Mot de passe distinct de celui du banc.
DEV_BASIC_AUTH_USERS='kyoshiro:$2y$12$hash-bcrypt-factice'
# GA4 et Search Console : jamais en dev (forcés à vide par deploy.sh et par le workflow de déploiement)
```

`/srv/raijin/dev/env/.env.api` : même bloc que la production, avec :
- secrets **régénérés** pour le dev (`JWT_ACCESS_SECRET`, `COOKIE_SECRET`, `IP_HASH_SECRET`, `TOTP_ENCRYPTION_KEY`) ;
- Stripe **en mode test seulement** (`sk_test_…`, prix de test, `STRIPE_WEBHOOK_SECRET` de l'endpoint
  `https://api-dev.raijinshield.com/api/v1/billing/webhook`) : une clé `sk_live_` / `rk_live_` est refusée par
  `infra/deploy.sh --env dev` ;
- e-mails : rien à configurer, ils sont **toujours** capturés par Mailpit (`MAIL_PROVIDER=smtp`, `SMTP_HOST`,
  `RESEND_API_KEY` vide : imposés par `infra/docker-compose.env-dev.yml`) ; Mailpit est sur le réseau interne du dev seulement, à lire par
  tunnel SSH (docs/DEPLOY.md C3, « Lire les e-mails du dev ») ;
- paire VAPID **propre au dev** ; `SENTRY_ENVIRONMENT=dev` ;
- Helius : de préférence une clé distincte (offre gratuite) et des budgets bas (`HELIUS_DAILY_CREDIT_BUDGET`,
  `WATCH_DAILY_CREDIT_BUDGET`, `WALLET_DAILY_CREDIT_BUDGET`) ; `JOBS_ENABLED=false` tant que tu ne testes pas les alertes ;
- Google (GA4 Data API, Search Console, compte de service) : à laisser vide.

Bot Telegram du dev (facultatif) : même section « Bot Telegram » que la production dans `/srv/raijin/dev/env/.env`, avec
un **bot distinct** (`TELEGRAM_BOT_USERNAME=RaijinShieldDevBot` par exemple, son propre token) et des secrets propres au
dev ; sans `REDIS_BOT_PASSWORD`, le bot du dev n'est pas démarré ; sans token, il reste désactivé.

Imposées en plus par la surcouche dev : limites mémoire réduites (Postgres 256 Mo, Redis 96 Mo avec
`REDIS_MAXMEMORY=48mb`, API 384 Mo, Mailpit 64 Mo), `X-Robots-Tag: noindex, nofollow` et `robots.txt`
`Disallow: /` sur tous les noms du dev.

## Banc (`infra/.env.bench-api`) — phase 8 bis

Fichier lu par le seul conteneur `raijin-bench-api` (`chmod 600`, jamais commité). `infra/deploy.sh --bench` refuse
de continuer s'il est absent, si `BENCH_OWNER_EMAIL` est vide ou si `BENCH_MODE` n'est pas `shadow` / `primary` ;
l'API du banc refuse de démarrer si un secret manque ou est factice (message citant le nom, jamais la valeur).
Le conteneur du banc ne reçoit aucune variable de Raijin (fichier distinct) ; ses secrets sont propres au banc.

**Imposées par `infra/docker-compose.yml`** (inutile de les écrire ici, elles seraient ignorées) : `NODE_ENV=production`,
`API_PORT=3000`, `BENCH_ALLOWED_ORIGINS=https://<BENCH_DOMAIN>`, `BENCH_DATABASE_URL` (utilisateur `raijin_bench`, base
`raijin_bench`), `BENCH_REDIS_URL` (utilisateur ACL `raijin-bench`, mot de passe `REDIS_BENCH_PASSWORD` de `infra/.env`),
`BULLMQ_PREFIX=raijin-bench` (clés `raijin-bench:<file>:*`), `TRUST_PROXY=1`, `COOKIE_SECURE=true`.
Les migrations (`raijin-bench-migrate`, profil `tools`) reçoivent la même `BENCH_DATABASE_URL`.

**En-tête secret de Traefik** (`EDGE_SHARED_SECRET`, docs/SECURITY.md §17, option B du réseau du dev) : même
variable et même règle que l'API de Raijin, fournie au conteneur du banc par `infra/` (même valeur que celle que
Traefik pose dans l'en-tête `X-Raijin-Edge`). Si elle est définie, toute requête sans en-tête valide reçoit un 403
neutre (`{ code: "UNAUTHORIZED" }`), sauf `GET`/`HEAD /api/health` (sondes) ; sans en-tête valide, `X-Forwarded-*`
est ignoré (IP de la socket, même avec `TRUST_PROXY=1`). Comparaison à temps constant sur l'empreinte SHA-256 ; la
valeur n'est jamais journalisée ni renvoyée (l'en-tête est retiré de la requête après contrôle). Absente ou vide :
contrôle désactivé ; en production, simple **avertissement** au démarrage. Définie en production : 32 à 256
caractères ASCII visibles, non factice (`openssl rand -hex 32`), sinon refus de démarrer. La session et le TOTP du
banc ne changent pas : l'en-tête ne remplace aucune authentification.

### Socle : compte, sessions, mode, notifications (T6)

```dotenv
# ---------------------------------------------------------------------
# Mode (docs/ARCHITECTURE.md §17.6) : shadow = collecte et jobs actifs, aucune notification ni position paper
#   automatique (à garder jusqu'à la bascule, docs/BENCH.md) ; primary = après bascule.
# ---------------------------------------------------------------------
BENCH_MODE=shadow
# Jobs programmés du banc (BullMQ). 0 seulement pour un diagnostic.
BENCH_JOBS_ENABLED=1
# Espace alloué à la base raijin_bench, en octets (alertes de taille à 80 % / 95 %, GET /api/status). Vide = 2 Gio
#   (2147483648) ; de 64 Mio à 1 Tio. Place libre du disque du VPS : df -B1 /var/lib/docker
BENCH_DB_ALLOCATED_BYTES=

# ---------------------------------------------------------------------
# Compte unique (pas d'inscription ni de réinitialisation par e-mail) : ton adresse, celle d'exemple est refusée.
#   Mot de passe, TOTP et 10 codes de secours posés par la CLI du conteneur, jamais ici :
#   docker compose -f infra/docker-compose.yml --profile bench exec raijin-bench-api node dist/apps/raijin-banc-de-test-api/cli.js create-owner
#   (puis set-password pour changer le mot de passe, reset-2fa pour un nouveau TOTP ; alias enroll-totp, reset-totp).
#   Changer cette adresse ferme les sessions ; relancer ensuite set-password pour la reporter sur le compte.
# ---------------------------------------------------------------------
BENCH_OWNER_EMAIL=toi@exemple.invalid

# ---------------------------------------------------------------------
# Secrets du banc, DISTINCTS de ceux de Raijin (un cookie Raijin vaut 401 côté banc). Une commande par valeur :
# ---------------------------------------------------------------------
# Signature des jetons de session __Host-rjb_session (HMAC en base), du CSRF __Host-rjb_csrf et des empreintes d'IP
#   (32 caractères au moins) : openssl rand -base64 48   — le changer ferme toutes les sessions.
BENCH_SESSION_SECRET=factice-a-remplacer
# Chiffrement AES-256-GCM du secret TOTP (32 octets en base64) : openssl rand -base64 32
#   Accepte aussi 64 caractères hexadécimaux (openssl rand -hex 32). La perdre = réenrôler le TOTP (CLI reset-2fa) ;
#   les codes de secours en sont dérivés (HKDF, contexte propre au banc) et changent avec elle.
BENCH_TOTP_ENCRYPTION_KEY=factice-a-remplacer

# ---------------------------------------------------------------------
# Notifications push du banc : paire VAPID PROPRE au banc (pas celle de Raijin) :
#   pnpm exec web-push generate-vapid-keys --json   (sur ton PC, dans le dépôt ; docs/DEPLOY.md A6)
#   publicKey → BENCH_VAPID_PUBLIC_KEY, privateKey → BENCH_VAPID_PRIVATE_KEY (la clé privée ne va nulle part ailleurs)
# ---------------------------------------------------------------------
BENCH_VAPID_PUBLIC_KEY=
BENCH_VAPID_PRIVATE_KEY=
BENCH_VAPID_SUBJECT=mailto:support@raijinshield.com
```

Clés VAPID vides : push indisponible (`GET /api/status` → `push: not_configured`), le sujet seul est ignoré. En mode
`shadow`, aucun push ni e-mail ne part, même avec des clés (`BenchNotifier`).

Fixés dans le code (pas de variable) : session 2 h d'inactivité et 12 h au plus ; verrouillage de la connexion après
5 échecs pendant 15 min (`raijin-bench:auth:fail:owner`) ; 10 connexions/min et 240 requêtes/min par IP (Redis
`raijin-bench:`) ; 8 flux SSE simultanés.

**En dev** (`pnpm nx serve raijin-banc-de-test-api`, port 3300), sans aucune variable : base `raijin_bench_dev` du
Postgres de `docker-compose.dev.yml` (5433, valeur factice de `libs/bench/prisma/prisma.config.ts`), Redis 6380 (clés
sous `raijin-bench:`, `REDIS_URL=none` pour s'en passer : jobs coupés), `BENCH_OWNER_EMAIL=proprietaire@banc.invalid`,
secrets de dev factices, cookies `rjb_*` sans `Secure`, origine `http://localhost:4300`. Compte de dev :
`pnpm bench:create-owner` (même CLI). `BENCH_DATABASE_URL` / `DATABASE_URL` doivent viser une base `raijin_bench*`
(`raijin_bench` seule en production) : la base de Raijin est refusée au démarrage.

Noms lus par `bench-core` (`libs/bench/core/src/lib/config/bench-config.ts`) : toute variable ajoutée ou renommée
(e-mails d'alerte de T7 compris) est reportée ici, dans `infra/ci/fake-env.sh` et dans `docs/DEPLOY.md` A14.

### Helius et sources Solana (T4)

Lues par `@raijin/bench-solana` (`loadBenchSolanaSettings`, `libs/bench/solana`). Seules les variables `BENCH_*`
ci-dessous sont lues : la clé de Raijin (`HELIUS_API_KEY`) n'est jamais vue par le banc. Les valeurs ne peuvent que
**baisser** les plafonds (au-delà : refus de démarrer, message citant le nom de la variable, jamais sa valeur).
Débits vers DexScreener, GeckoTerminal, Jupiter, RugCheck et le RPC public : moitié de ceux de Raijin (même IP sur
le VPS), fixés dans le code, avec arrêt sur 429 et recul exponentiel (30 s, 60 s… 15 min ; BENCH.md §9 P6).
Compteurs et cache dans Redis sous `raijin-bench:` (`raijin-bench:helius:credits:<jour>`,
`raijin-bench:helius:credits:wallet:<jour>`, `raijin-bench:solana:*`).

```dotenv
# ---------------------------------------------------------------------
# Helius du banc — clé distincte de celle de Raijin : https://dashboard.helius.dev/api-keys
#   (copiée par toi dans infra/.env.bench-api, jamais affichée ni journalisée). Vide = RPC public + « indisponible ».
# ---------------------------------------------------------------------
BENCH_HELIUS_API_KEY=factice-a-remplacer
# Débits réservés au banc (plan Free : 10 req/s RPC et 2 req/s DAS partagés avec Raijin 7 / 1,5,
#   https://www.helius.dev/docs/billing/rate-limits). Défauts et maximums : 3 et 0.5.
BENCH_HELIUS_RPC_RPS=3
BENCH_HELIUS_DAS_RPS=0.5
# Crédits Helius par jour UTC (https://www.helius.dev/docs/billing/credits). Défaut et maximum : 10000
#   (Raijin 22000 ; ~1 M/mois au total). Au-delà : plus d'appel Helius, contrôles « indisponible ».
BENCH_HELIUS_DAILY_CREDIT_BUDGET=10000
# Part journalière de wallet-study (étude des premiers acheteurs, getTransactionsForAddress, 10 crédits la page
#   de 100 transactions : https://www.helius.dev/docs/rpc/gettransactionsforaddress), comprise dans le budget
#   ci-dessus (les verdicts gardent le reste). Défaut 2000 ; 0 = étude désactivée. Si l'offre Helius ne propose pas
#   la méthode, l'étude se désactive jusqu'au lendemain et GET /api/status l'indique (wallet_study.state).
BENCH_WALLET_STUDY_DAILY_CREDITS=2000
```

### Collecte portée, verdicts et e-mails d'alerte (T7)

Lues par `bench-core` (`legacyEnv`, `bench-config.ts`) et `bench-quality`. Les anciens secrets Edge `JUP_API_*`,
`MIN_*`, `SCAN_KEYWORDS` deviennent des `BENCH_*` (le code porté garde ses noms, docs/BENCH.md §6) ; `JUP_API_KEY` de
Raijin n'est jamais lue par le banc. Tout est facultatif : valeurs par défaut = comportement de l'ancien banc.

```dotenv
# ---------------------------------------------------------------------
# Scan porté (ex-secrets de l'Edge Function scan-tokens / enrich-tokens / paper-engine)
# ---------------------------------------------------------------------
# Jupiter : vide = lite-api.jup.ag sans clé (débit public). Clé du banc (distincte de Raijin) : https://portal.jup.ag
#   (hôtes Jupiter seulement, la clé ne part vers aucun autre hôte).
BENCH_JUP_API_BASE=
BENCH_JUP_API_KEY=
# Filtres du scan (défauts de l'ancien banc : 50000 et 10000 USD).
BENCH_MIN_MARKET_CAP=50000
BENCH_MIN_LIQUIDITY=10000
# Mots-clés de recherche DexScreener (séparés par des virgules, 40 caractères max chacun ; vide = aucune recherche par
#   mot-clé, comme l’ancien banc sans SCAN_KEYWORDS). Doc : https://docs.dexscreener.com/api/reference
BENCH_SCAN_KEYWORDS=

# ---------------------------------------------------------------------
# Mesure des verdicts (ARCHITECTURE §16) : verdicts du moteur publié enregistrés par passage de verdict-follow-up
#   (toutes les 15 min). ≈ 14 crédits Helius par verdict, pris dans BENCH_HELIUS_DAILY_CREDIT_BUDGET. Défaut 6, max 20.
#   Crédits : https://www.helius.dev/docs/billing/credits
# ---------------------------------------------------------------------
BENCH_VERDICTS_PER_RUN=6

# ---------------------------------------------------------------------
# E-mails d'alerte du banc (taille de base 80 % / 95 %) : désactivés par défaut. Aucun e-mail en mode shadow.
#   none (défaut) | resend | smtp
# ---------------------------------------------------------------------
BENCH_MAIL_TRANSPORT=none
# Expéditeur (domaine vérifié chez Resend : https://resend.com/domains).
BENCH_MAIL_FROM=Raijin banc <banc@raijinshield.com>
# Destinataire : vide = BENCH_OWNER_EMAIL.
BENCH_ALERT_EMAIL=
# resend : clé PROPRE au banc (droit « Sending access » seul) : https://resend.com/api-keys
BENCH_RESEND_API_KEY=
# smtp : smtp://utilisateur:motdepasse@hôte:587 ou smtps://…:465. En dev : smtp://localhost:1026 (Mailpit,
#   interface http://localhost:8026, docker-compose.dev.yml).
BENCH_SMTP_URL=
```

`BENCH_MAIL_TRANSPORT=resend` exige `BENCH_RESEND_API_KEY` (refus de démarrer sinon, valeur factice refusée en
production) ; `smtp` exige `BENCH_SMTP_URL`. Le statut (`GET /api/status`) affiche `email: up` dès qu'un transport est
configuré. Fixés dans le code : relève 24 h / 72 h / 7 j (tolérances 6 h / 12 h / 24 h), rétention (snapshots 30 j,
verdicts 365 j, `job_runs` 30 j), purge à 03:15 UTC après les agrégats de 03:05.
