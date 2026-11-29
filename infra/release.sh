#!/usr/bin/env bash
# =====================================================================================================
# Mise en service d'une version livrée (déploiement continu, docs/DEPLOY.md partie C). Copie FIGÉE dans
# /opt/raijin-deploy/infra/ (root), lancée EN ROOT par infra/docker-priv.sh (sudo depuis deploy-dev / deploy-prod),
# sur une version importée dans /var/lib/raijin-deploy/<env>/releases/ (copie racine, hors de portée de l'utilisateur). N'utilise QUE la configuration résolue de la version (<version>/compose.resolved.json, produite et
# contrôlée par la porte) : aucune interpolation, environnement vidé (env -i), politique rejouée avant chaque up / run,
# `--pull never` et `--no-build` partout.
#
#   release.sh deploy  <env> <dossier de version>   bases, migrations Prisma (migrate deploy), démarrage, santé, routage
#   release.sh recover <env> <dossier de version>   remet en service cette version (retour arrière), sans migration
#
# Jamais : docker compose down, suppression de volume ou de réseau, prisma migrate reset, conteneur hors raijin-….
# =====================================================================================================
set -Eeuo pipefail
RAIJIN_SCRIPT=release
mode="${1:-}" env="${2:-}" rel="${3:-}"
[[ "$mode" == deploy || "$mode" == recover ]] || { echo "usage : release.sh deploy|recover <env> <dossier>" >&2; exit 2; }
[[ "$env" == dev || "$env" == prod ]] || { echo "release.sh : environnement dev ou prod." >&2; exit 2; }
rel="$(cd "$rel" && pwd)"
RAIJIN_ENV="$env"
# Lancé depuis une session SSH (par la porte) : seules les valeurs figées comptent, sauf tests de la CI (comme la porte).
if [[ -n "${SSH_ORIGINAL_COMMAND+x}" ]] && ! [[ "${GITHUB_ACTIONS:-}" == true && "${RAIJIN_GATE_TEST:-}" == 1 && -z "${SSH_CONNECTION:-}" ]]; then
  unset RAIJIN_DEPLOY_BASE RAIJIN_PRIV_BASE RAIJIN_TRAEFIK_ADDR RAIJIN_ENV_FILE RAIJIN_API_ENV_FILE RAIJIN_BENCH_API_ENV_FILE RAIJIN_PG_CONTAINER RAIJIN_COMPOSE_DIR
fi
DEPLOY_BASE="${RAIJIN_DEPLOY_BASE:-/srv/raijin}"
base="$DEPLOY_BASE/$env"
# Zone racine (versions importées, scripts d'init, historique) : /var/lib/raijin-deploy/<env> (docker-priv.sh).
pbase="${RAIJIN_PRIV_BASE:-/var/lib/raijin-deploy}/$env"
for f in "$base/env/.env" "$base/env/.env.api" "$base/env/.env.bench-api"; do
  [[ ! -L "$f" ]] || { echo "release.sh : $f est un lien symbolique : refusé." >&2; exit 2; }
done
RAIJIN_ENV_FILE="$base/env/.env" RAIJIN_API_ENV_FILE="$base/env/.env.api" RAIJIN_BENCH_API_ENV_FILE="$base/env/.env.bench-api"
# shellcheck source=infra/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"
POLICY="$(dirname "${BASH_SOURCE[0]}")/lib/deploy_policy.py"

resolved="$rel/compose.resolved.json"
[[ -f "$resolved" && ! -L "$resolved" ]] || die "$resolved absent."
tag="$(cat "$rel/SHA")"
[[ "$tag" =~ ^[0-9a-f]{40}$ ]] || die "$rel/SHA invalide."
[[ -r "$RAIJIN_ENV_FILE" ]] || die "$RAIJIN_ENV_FILE absent."

TRAEFIK_NETWORK="$(env_get "$RAIJIN_ENV_FILE" TRAEFIK_NETWORK)"
ENTRYPOINT="$(env_get "$RAIJIN_ENV_FILE" TRAEFIK_ENTRYPOINT)"; ENTRYPOINT="${ENTRYPOINT:-websecure}"
CERTRESOLVER="$(env_get "$RAIJIN_ENV_FILE" TRAEFIK_CERTRESOLVER)"
APP_DOMAIN="$(env_get "$RAIJIN_ENV_FILE" APP_DOMAIN)"
API_DOMAIN="$(env_get "$RAIJIN_ENV_FILE" API_DOMAIN)"
LANDING_DOMAIN="$(env_get "$RAIJIN_ENV_FILE" LANDING_DOMAIN)"
hosts="$APP_DOMAIN,$API_DOMAIN,$LANDING_DOMAIN"
EDGE=()
if [[ "$env" == dev ]]; then
  # .env du dev : root, 640 (docs/DEPLOY.md C3) ; réseau de référence du Traefik écrit par root (C2, option B).
  [[ -f "$RAIJIN_ENV_FILE" && "$(stat -c '%u %a' -- "$RAIJIN_ENV_FILE")" == "0 640" ]] \
    || die "$RAIJIN_ENV_FILE doit appartenir à root, droits 640 (docs/DEPLOY.md C3)."
  ref_file="${RAIJIN_PRIV_BASE:-/var/lib/raijin-deploy}/traefik-network"
  ref=''
  [[ -f "$ref_file" && ! -L "$ref_file" ]] && ref="$(head -n 1 -- "$ref_file" | tr -d '[:space:]')"
  EDGE=(--edge "$(env_get "$RAIJIN_ENV_FILE" RAIJIN_DEV_EDGE)" --traefik-network "$ref")
fi
if [[ "$env" == prod ]]; then
  bench_domain="$(env_get "$RAIJIN_ENV_FILE" BENCH_DOMAIN)"
  hosts+=",www.$LANDING_DOMAIN,${bench_domain:-banc.raijinshield.com}"
fi
CLEAN_PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# Politique complète sur la configuration résolue (rejouée avant chaque up / run).
check() {
  python3 "$POLICY" compose "$resolved" --name "$RAIJIN_NAME" --root "$pbase/infra-stable" --network "$TRAEFIK_NETWORK" \
    --entrypoint "$ENTRYPOINT" --certresolver "$CERTRESOLVER" --tag "$tag" --hosts "$hosts" "${EDGE[@]}" >/dev/null \
    || die "configuration résolue refusée par la politique : arrêt sans démarrer."
}
# docker compose sur la SEULE configuration résolue, environnement vidé, sans fichier .env.
rc() {
  env -i PATH="$CLEAN_PATH" HOME="$HOME" docker compose --project-name "$RAIJIN_PROJECT" --env-file /dev/null \
    --project-directory "$pbase/infra-stable" -f "$resolved" "$@"
}

docker compose run --help 2>/dev/null | grep -q -- '--pull' || die "docker compose run --pull absent : mets Docker Compose à jour (2.24 minimum, A1)."
docker network inspect "$TRAEFIK_NETWORK" >/dev/null 2>&1 || die "réseau d'entrée « $TRAEFIK_NETWORK » introuvable (docs/DEPLOY.md C2)."
if ! traefik_on_network "$TRAEFIK_NETWORK"; then
  [[ "$env" == dev ]] && die "aucun conteneur Traefik sur le réseau d'entrée « $TRAEFIK_NETWORK » (docs/DEPLOY.md C2)."
  warn "aucun conteneur dont l'image contient « traefik » sur « $TRAEFIK_NETWORK » : vérifie A2 (le contrôle de routage tranchera)."
fi
# Fuite possible de X-Raijin-Edge (EDGE_SHARED_SECRET, en clair dans la configuration de Traefik) : api.insecure,
# log.level DEBUG, en-têtes gardés au journal d'accès (docs/SECURITY.md §17). Lecture seule, Traefik jamais modifié.
# Prod : avertissement ; dev : refus (ses conteneurs joignent Traefik ; contrôle impossible = refus aussi).
traefik_expo=0
traefik_exposure "$TRAEFIK_NETWORK" || traefik_expo=$?
if [[ "$env" == dev && "$traefik_expo" != 0 ]]; then
  die "dev refusé : le Traefik de « $TRAEFIK_NETWORK » exposerait l'en-tête X-Raijin-Edge de la prod (ou contrôle impossible) ; corrige Traefik (docs/DEPLOY.md C2), puis relance la livraison."
fi

check
# Images tierces (officielles, épinglées par empreinte) : téléchargées ici, puisque up / run ne téléchargent jamais.
while read -r img; do
  docker image inspect "$img" >/dev/null 2>&1 || docker pull -q "$img" >/dev/null
done < <(python3 "$POLICY" thirdparty "$resolved")

services=(raijin-api raijin-web raijin-landing)
[[ "$env" == dev ]] && services+=(raijin-mailpit)
bench=0
if [[ "$env" == prod && -r "$RAIJIN_BENCH_API_ENV_FILE" ]] && docker image inspect "raijin/bench-api:$tag" >/dev/null 2>&1; then
  bench=1
  services+=(raijin-bench-api raijin-bench-web)
fi
# Bot Telegram (docs/DEPLOY.md A16) : seulement si son image est livrée ET que REDIS_BOT_PASSWORD est renseigné (section
# « Bot Telegram » de env/.env). Une configuration du bot incomplète ne bloque jamais Raijin : le bot est alors laissé de
# côté (avertissement), le reste est déployé. Valeurs comparées, jamais affichées.
bot=0
bot_config_ok() {
  local redis
  redis="$(env_get "$RAIJIN_ENV_FILE" REDIS_BOT_PASSWORD)"
  [[ -n "$redis" ]] || return 1
  # Même contrôle que deploy.sh --bot : le démarrage de raijin-redis refuse deux mots de passe égaux (Redis et l'API
  # tomberaient au prochain redémarrage).
  if ! [[ "$redis" =~ ^[A-Za-z0-9_-]{24,}$ ]] || [[ "$redis" == "$(env_get "$RAIJIN_ENV_FILE" REDIS_PASSWORD)" ]] \
    || [[ "$redis" == "$(env_get "$RAIJIN_ENV_FILE" REDIS_BENCH_PASSWORD)" ]]; then
    warn "bot : REDIS_BOT_PASSWORD trop court ou égal à REDIS_PASSWORD ou à REDIS_BENCH_PASSWORD dans $RAIJIN_ENV_FILE : raijin-bot non démarré."
    return 1
  fi
  if [[ -z "$(env_get "$RAIJIN_ENV_FILE" TELEGRAM_BOT_TOKEN)" ]]; then
    log "bot : TELEGRAM_BOT_TOKEN vide : raijin-bot démarre en mode désactivé (santé seule)."
  elif ! [[ "$(env_get "$RAIJIN_ENV_FILE" TELEGRAM_WEBHOOK_SECRET)" =~ ^[A-Za-z0-9_-]{32,256}$ ]]; then
    warn "bot : TELEGRAM_WEBHOOK_SECRET absent ou mal formé (32 à 256 caractères parmi A-Z a-z 0-9 _ -) : raijin-bot non démarré."
    return 1
  elif [[ "$(env_get "$RAIJIN_ENV_FILE" BOT_SERVICE_TOKEN)" != "$(env_get "$RAIJIN_API_ENV_FILE" BOT_SERVICE_TOKEN)" ]]; then
    warn "bot : BOT_SERVICE_TOKEN diffère entre .env et .env.api : raijin-bot non démarré."
    return 1
  fi
  return 0
}
if docker image inspect "$RAIJIN_NAME/bot:$tag" >/dev/null 2>&1 && bot_config_ok; then
  bot=1
  services+=(raijin-bot)
fi
images=(api web landing migrate)
[[ "$bench" == 1 ]] && images+=(bench-api bench-web bench-migrate)
[[ "$bot" == 1 ]] && images+=(bot)
for img in "${images[@]}"; do
  docker image inspect "$RAIJIN_NAME/$img:$tag" >/dev/null 2>&1 || die "image $RAIJIN_NAME/$img:$tag absente."
done
# Radar (décision D3, docs/DEPLOY.md A17) : label com.raijinshield.radar de l'image landing (valeur de son build)
# comparé à RADAR_ENABLED de env/.env, avant tout démarrage. Prod (deploy) : refus ; dev et recover : avertissement
# (un retour arrière n'est jamais bloqué).
radar_built="$(docker image inspect -f '{{index .Config.Labels "com.raijinshield.radar"}}' "$RAIJIN_NAME/landing:$tag" 2>/dev/null || true)"
if ! radar_msg="$(radar_alignment "$radar_built" "$(radar_api_value "$RAIJIN_ENV_FILE" "$env")" "$env" "$RAIJIN_ENV_FILE")"; then
  [[ "$env" == prod && "$mode" == deploy ]] && die "$radar_msg Rien n'a été démarré."
  warn "$radar_msg"
fi
profiles=(--profile tools)
[[ "$bench" == 1 ]] && profiles+=(--profile bench)
[[ "$bot" == 1 ]] && profiles+=(--profile bot)

# Contrôle de routage par le Traefik local (RAIJIN_TRAEFIK_ADDR, 127.0.0.1:443 par défaut), avec attente : Traefik
# met quelques secondes à prendre en compte un conteneur recréé. Utilisé après un déploiement ET après un retour.
traefik_addr="${RAIJIN_TRAEFIK_ADDR:-127.0.0.1:443}"
expect_route() {
  local host="$1" path="$2" want="$3" code=000
  for _ in $(seq 1 12); do
    code="$(curl -sk -o /dev/null -w '%{http_code}' --max-time 10 --resolve "$host:${traefik_addr##*:}:${traefik_addr%:*}" \
      "https://$host:${traefik_addr##*:}$path" 2>/dev/null || echo 000)"
    [[ "$code" == "$want" ]] && break
    sleep 5
  done
  if [[ "$code" == "$want" ]]; then log "OK   routage $host$path → $code"; return 0; fi
  warn "routage $host$path : $code ($want attendu)"
  return 1
}
# expect_denied <hôte> <chemin> : refus par le routeur de refus de Traefik = 404 ET en-tête « X-Raijin-Refus: internal »
# (middleware <nom>-internal-deny-mark). Un 404 sans ce marqueur vient de l'API (routeur de refus absent ou cassé) :
# refus. Mêmes relances qu'expect_route. En-têtes lus par curl -D - (corps ignoré), code sur la dernière ligne.
expect_denied() {
  local host="$1" path="$2" code=000 resp="" marked=0
  for _ in $(seq 1 12); do
    resp="$(curl -sk -D - -o /dev/null -w '\n%{http_code}\n' --max-time 10 --resolve "$host:${traefik_addr##*:}:${traefik_addr%:*}" \
      "https://$host:${traefik_addr##*:}$path" 2>/dev/null | tr -d '\r' || true)"
    code="$(printf '%s\n' "$resp" | awk 'NF { last = $0 } END { print (last ~ /^[0-9][0-9][0-9]$/) ? last : "000" }')"
    marked=0
    printf '%s\n' "$resp" | grep -qiE '^x-raijin-refus:[[:space:]]*internal[[:space:]]*$' && marked=1
    [[ "$code" == 404 && "$marked" == 1 ]] && break
    sleep 5
  done
  if [[ "$code" == 404 && "$marked" == 1 ]]; then log "OK   routage $host$path → 404 du routeur de refus (X-Raijin-Refus)"; return 0; fi
  if [[ "$code" == 404 ]]; then
    warn "routage $host$path : 404 SANS en-tête X-Raijin-Refus : réponse de l'API, routeur de refus absent ou ignoré par Traefik (docs/DEPLOY.md C8)"
  else
    warn "routage $host$path : $code (404 du routeur de refus attendu, en-tête X-Raijin-Refus: internal)"
  fi
  return 1
}
check_routes() {
  local failed=0
  expect_route "$API_DOMAIN" /api/v1/health 200 || failed=1
  if [[ "$env" == dev ]]; then
    expect_route "$APP_DOMAIN" / 401 || failed=1
    expect_route "$APP_DOMAIN" /robots.txt 200 || failed=1
    expect_route "$LANDING_DOMAIN" / 401 || failed=1
  else
    expect_route "$APP_DOMAIN" / 200 || failed=1
    expect_route "$APP_DOMAIN" /api/v1/health 200 || failed=1
    expect_route "$LANDING_DOMAIN" / 200 || failed=1
  fi
  return "$failed"
}
# Après un déploiement (pas après un retour vers une version plus ancienne, qui peut précéder ces routeurs) : routes de
# service du bot jamais servies par Traefik (404 marqué X-Raijin-Refus, dev et prod), webhook du bot routé vers
# raijin-bot (GET → 405). Route visée : une route qui EXISTE (GET accounts/:id/watches ; GET links n'existe pas et
# répondrait 404 sans aucun refus). En dev, les routeurs de refus passent avant le basicAuth : 404 marqué aussi.
check_bot_routes() {
  local failed=0
  expect_denied "$API_DOMAIN" /api/v1/internal/bot/accounts/1/watches || failed=1
  expect_denied "$APP_DOMAIN" /api/v1/internal/bot/accounts/1/watches || failed=1
  if [[ "$bot" == 1 ]]; then expect_route "$API_DOMAIN" /telegram/webhook 405 || failed=1; fi
  return "$failed"
}

if [[ "$mode" == recover ]]; then
  log "retour à la version ${tag:0:12} ($env)…"
  rc "${profiles[@]}" up -d --wait --wait-timeout 240 --pull never --no-build "${services[@]}"
  check_routes || die "version ${tag:0:12} redémarrée mais routage Traefik incomplet (docs/DEPLOY.md C2, C7)."
  log "version ${tag:0:12} remise en service. Les migrations déjà appliquées restent en place (docs/DEPLOY.md A12)."
  exit 0
fi

# --- Bases --------------------------------------------------------------------------------------------
log "démarrage de $RAIJIN_NAME-postgres et $RAIJIN_NAME-redis…"
rc up -d --wait --wait-timeout 120 --pull never --no-build raijin-postgres raijin-redis
docker exec -i "$RAIJIN_PG_CONTAINER" sh /docker-entrypoint-initdb.d/10-raijin-databases.sh
has_migrations() { [[ "$(pg_sql -d "$1" -c "SELECT to_regclass('public._prisma_migrations') IS NOT NULL;" 2>/dev/null || echo f)" == "t" ]]; }
if [[ "$env" == prod ]] && { has_migrations raijin || { [[ "$bench" == 1 ]] && has_migrations raijin_bench; }; }; then
  log "sauvegarde avant migration…"
  "$(dirname "${BASH_SOURCE[0]}")/backup.sh" --no-offsite || die "sauvegarde avant migration en échec : migration annulée."
fi

# --- Migrations ---------------------------------------------------------------------------------------
check
log "migrations Prisma (migrate deploy)…"
rc "${profiles[@]}" run --rm --pull never raijin-migrate
if [[ "$bench" == 1 ]]; then
  check
  rc "${profiles[@]}" run --rm --pull never raijin-bench-migrate
fi

# --- Démarrage ----------------------------------------------------------------------------------------
check
log "démarrage de ${services[*]}…"
rc "${profiles[@]}" up -d --wait --wait-timeout 240 --pull never --no-build "${services[@]}"

# --- Contrôle de routage par le Traefik local (bloquant) --------------------------------------------------
check_routes || die "contrôle de routage en échec : version refusée."
check_bot_routes || die "routes internes du bot exposées ou webhook non routé : version refusée."

# Succès : étiquettes de secours (compatibles avec infra/deploy.sh --rollback) et historique.
for img in "${images[@]}"; do
  if docker image inspect "$RAIJIN_NAME/$img:deployed" >/dev/null 2>&1; then
    docker image tag "$RAIJIN_NAME/$img:deployed" "$RAIJIN_NAME/$img:previous"
  fi
  docker image tag "$RAIJIN_NAME/$img:$tag" "$RAIJIN_NAME/$img:deployed"
done
mkdir -p "$pbase/state/raijin"
printf '%s %s livraison@%s\n' "$(date -u '+%Y-%m-%dT%H:%M:%SZ')" "$env" "$tag" >>"$pbase/state/raijin/deploy-history"
log "version ${tag:0:12} en service ($env)."
