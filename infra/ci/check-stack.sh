#!/usr/bin/env bash
# CI uniquement (job « images ») : contrôle la pile Raijin démarrée par infra/deploy.sh derrière un Traefik
# factice (certificat par défaut, port 127.0.0.1:$TRAEFIK_CI_PORT) : healthchecks, routage (même origine /api et
# /t, www → 301), règles nginx (.html → 301, cache, 405) et en-têtes de sécurité posés par les labels Traefik.
# ACL Redis par application (M6) ; banc (profil « bench », s'il tourne) : double verrou, noindex, routage, SSE ;
# bot Telegram (profil « bot », s'il tourne) : webhook seul routé (401 sans secret), routes internes jamais servies par
# Traefik, API jointe par le réseau interne, ACL Redis raijin-bot.
# Mots de passe lus dans l'environnement (exportés par infra/ci/fake-env.sh), jamais passés en argument.
set -uo pipefail
PORT="${TRAEFIK_CI_PORT:-8443}"
tmp="$(mktemp -d)"
failures=0

ok() { printf '  ok   %s\n' "$*"; }
ko() { printf '::error::%s\n' "$*"; failures=$((failures + 1)); }

# check <hôte> <chemin> <code attendu> [motif d'en-tête…]   (motif préfixé par « ! » : en-tête interdit)
# CHECK_AUTH=1 : envoie l'identifiant basicAuth factice du banc (fichier de configuration curl, pas d'argument).
# METHOD / HDR : méthode et en-tête de requête facultatifs (corps JSON vide « {} » si METHOD=POST).
check() {
  local host="$1" path="$2" want="$3" code pattern auth=()
  shift 3
  [[ "${CHECK_AUTH:-0}" == 1 ]] && auth=(--config "$tmp/bench-auth")
  [[ -n "${METHOD:-}" ]] && auth+=(-X "$METHOD")
  [[ "${METHOD:-}" == POST ]] && auth+=(-H 'Content-Type: application/json' --data '{}')
  [[ -n "${HDR:-}" ]] && auth+=(-H "$HDR")
  code="$(curl -sk --max-time 30 --resolve "$host:$PORT:127.0.0.1" --compressed "${auth[@]}" \
    -o "$tmp/body" -D "$tmp/headers" -w '%{http_code}' "https://$host:$PORT$path" || echo 000)"
  tr -d '\r' <"$tmp/headers" >"$tmp/h"
  if [[ "$code" == "$want" ]]; then ok "$host$path → $code"; else ko "$host$path : $code au lieu de $want"; fi
  for pattern in "$@"; do
    if [[ "$pattern" == '!'* ]]; then
      if grep -qiE "${pattern:1}" "$tmp/h"; then ko "$host$path : en-tête interdit présent ($pattern)"; fi
    elif ! grep -qiE "$pattern" "$tmp/h"; then
      ko "$host$path : en-tête attendu absent ($pattern)"
    fi
  done
}

echo "== Conteneurs"
for name in raijin-postgres raijin-redis raijin-api raijin-web raijin-landing; do
  state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$name" 2>/dev/null || echo absent)"
  if [[ "$state" == "running healthy" ]]; then ok "$name $state"; else ko "$name : $state"; fi
done
# Aucun port publié par Raijin (seul Traefik factice en publie un).
published="$(docker ps --filter name=raijin- --format '{{.Names}} {{.Ports}}' | grep -- '->' || true)"
if [[ -z "$published" ]]; then ok "aucun port publié"; else ko "ports publiés : $published"; fi

common=('strict-transport-security: max-age=63072000; includeSubDomains; preload' 'x-content-type-options: nosniff'
  'x-frame-options: DENY' '!^server:')

echo "== Landing"
# Encodage selon le Traefik : v2.11 → zstd (gzhttp de klauspost, zstd par défaut), v3.6 → gzip ; br admis pour v3.
check raijinshield.com / 200 "${common[@]}" \
  "content-security-policy: default-src 'self'; script-src 'self' https://www.googletagmanager.com; style-src 'self';" \
  "form-action 'self' https://app.raijinshield.com" 'referrer-policy: strict-origin-when-cross-origin' \
  'permissions-policy: camera=\(\)' 'cross-origin-opener-policy: same-origin' 'cache-control: public, max-age=0' \
  'content-encoding: (gzip|br|zstd)'
check raijinshield.com /tarifs 200 'content-type: text/html'
check raijinshield.com '/tarifs.html?utm_source=ci' 301 'location: /tarifs\?utm_source=ci'
check raijinshield.com /tarifs/ 301 'location: /tarifs$'
check raijinshield.com /page-inexistante 404
# Redirection ouverte : jamais de Location vers « //hôte » (Traefik peut normaliser le chemin, nginx renvoie alors
# une redirection relative vers /evil.example, sans danger).
curl -sk -o /dev/null -D "$tmp/h" --resolve "raijinshield.com:$PORT:127.0.0.1" "https://raijinshield.com:$PORT//evil.example/" || true
# shellcheck disable=SC1003
if grep -qiE '^location: *(https?:)?//|^location: */\\' "$tmp/h"; then ko "redirection ouverte via //evil.example/"; else ok "pas de redirection ouverte (//evil.example/)"; fi
asset="$(docker exec raijin-landing sh -c 'ls /usr/share/nginx/html/_astro | head -n 1')"
[[ -n "$asset" ]] && check raijinshield.com "/_astro/$asset" 200 'cache-control: public, max-age=31536000, immutable'
check www.raijinshield.com '/guides?x=1' 301 'location: https://raijinshield.com/guides\?x=1'
code="$(curl -sk -o /dev/null -w '%{http_code}' -X POST --resolve "raijinshield.com:$PORT:127.0.0.1" "https://raijinshield.com:$PORT/")"
if [[ "$code" == 405 ]]; then ok "POST landing → 405"; else ko "POST landing : $code au lieu de 405"; fi

echo "== App"
check app.raijinshield.com / 200 "${common[@]}" \
  "content-security-policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https://api.raijinshield.com;" \
  "frame-ancestors 'none'" 'cache-control: no-cache'
check app.raijinshield.com /analyse 200 'content-type: text/html'
check app.raijinshield.com /fichier-absent.js 404
main_js="$(docker exec raijin-web sh -c 'ls /usr/share/nginx/html | grep -E "^main-.*\.js$" | head -n 1')"
[[ -n "$main_js" ]] && check app.raijinshield.com "/$main_js" 200 'cache-control: public, max-age=31536000, immutable'
check app.raijinshield.com /ngsw-worker.js 200 'cache-control: no-cache'

echo "== API (même origine et sous-domaine)"
check app.raijinshield.com /api/v1/health 200 "content-security-policy: default-src 'none'" 'x-robots-tag: noindex' \
  'strict-transport-security: max-age=63072000'
if grep -q '"database":"up"' "$tmp/body"; then ok "base joignable depuis l'API"; else ko "health : base indisponible"; fi
check api.raijinshield.com /api/v1/health 200 'x-robots-tag: noindex, nofollow' '!^x-powered-by:'
check app.raijinshield.com /t/DezXAZ8z7PnrnLZxU5PfJLQ1uXWuqxbUzvsCiAq4Sg8D 200 'content-type: text/html' \
  "content-security-policy: default-src 'self'; script-src 'self'" 'cross-origin-opener-policy: same-origin'
# Radar (décision D3, docs/RADAR.md §2) : RADAR_ENABLED absent de infra/.env → coupé en production, pour l'API
# (404 RADAR_DISABLED avant toute session, `enabled: false`) comme pour la landing construite par l'image (aucune mention).
check app.raijinshield.com /api/v1/radar 404
if grep -q '"code":"RADAR_DISABLED"' "$tmp/body"; then ok "radar coupé : GET radar → RADAR_DISABLED"; else ko "radar : RADAR_DISABLED attendu ($(head -c 200 "$tmp/body"))"; fi
check app.raijinshield.com /api/v1/radar/access 200
if grep -q '"enabled":false' "$tmp/body" && grep -q '"allowed":false' "$tmp/body"; then ok "radar coupé : radar/access enabled false"; else ko "radar/access : enabled false attendu ($(head -c 200 "$tmp/body"))"; fi
check raijinshield.com /tarifs 200
if grep -qi 'radar' "$tmp/body"; then ko "landing /tarifs : le radar est mentionné alors qu'il est coupé"; else ok "landing /tarifs sans radar"; fi
# Routes de service du bot (/api/v1/internal/*) : jamais servies par Traefik, sur les deux noms, quelles que soient la
# casse, l'encodage et la méthode, jeton de service compris. Chemins visés : des routes qui EXISTENT
# (GET accounts/:id/watches, POST scans) ; une route inexistante (ex. GET internal/bot/links : seuls POST links et
# DELETE links/:id existent) répondrait 404 « route inconnue » avant tout garde et ne prouverait rien.
# BOT_SERVICE_TOKEN est défini (infra/ci/fake-env.sh) : une requête qui passerait Traefik recevrait 401/403 du garde,
# jamais 404. Preuve exigée : 404 portant le marqueur X-Raijin-Refus du routeur de refus (-internal-deny en v3,
# -internal-deny-v2 en v2.11), ou 400 de Traefik lui-même (chemin rejeté, réponse non JSON).
bot_route=/api/v1/internal/bot/accounts/1/watches
# Témoin d'abord : garde de l'API actif (jeton défini), en direct dans le conteneur, sans jeton → 401 sur cette route.
code="$(docker exec raijin-api node -e "fetch('http://127.0.0.1:3000$bot_route',{signal:AbortSignal.timeout(4000)}).then(r=>{console.log(r.status)},()=>console.log(0))" 2>/dev/null || echo 0)"
guard_ok=0
if [[ "$code" == 401 ]]; then
  guard_ok=1; ok "raijin-api $bot_route en direct sans jeton : 401 (jeton de service défini, garde actif)"
else
  ko "raijin-api $bot_route en direct sans jeton : $code au lieu de 401 (jeton de service absent ou route renommée : les 404 ci-dessous ne prouveraient rien)"
fi
# deny_check <hôte> <chemin brut> [options curl…] : chemin envoyé tel quel (--path-as-is, aucun nettoyage par curl).
# ENCODED_SLASH=1 (seule variante /api%2Fv1/…) : Traefik v3.6 laisse passer %2F sans le décoder, donc aucun routeur
# /api/v1/internal/ ne s'applique. Ce n'est pas une exposition si le chemin n'atteint AUCUNE route interne, prouvé
# positivement : sur api., 404 JSON NOT_FOUND de l'API alors que le garde (témoin 401 ci-dessus) aurait répondu 401 ;
# sur app., 200 text/html non JSON (index de l'app). Tout 401/403 ou JSON de route du bot reste un échec.
deny_check() {
  local host="$1" path="$2" code
  shift 2
  code="$(curl -sk --path-as-is --max-time 30 --resolve "$host:$PORT:127.0.0.1" "$@" \
    -o "$tmp/body" -D "$tmp/headers" -w '%{http_code}' "https://$host:$PORT$path" || echo 000)"
  tr -d '\r' <"$tmp/headers" >"$tmp/h"
  if [[ "$code" == 404 ]] && grep -qiE '^x-raijin-refus: internal$' "$tmp/h"; then
    ok "$host$path → 404 du routeur de refus (marqué)"
  elif [[ "$code" == 400 ]] && ! grep -qiE '^content-type: application/json' "$tmp/h"; then
    ok "$host$path → 400 de Traefik (chemin rejeté avant tout routeur)"
  elif [[ "${ENCODED_SLASH:-0}" == 1 && "$host" == api.* && "$code" == 404 && "$guard_ok" == 1 ]] \
    && grep -qiE '^content-type: application/json' "$tmp/h" && grep -q '"code":"NOT_FOUND"' "$tmp/body"; then
    ok "$host$path → 404 NOT_FOUND de l'API (%2F non décodé : aucune route interne atteinte, le garde aurait répondu 401)"
  elif [[ "${ENCODED_SLASH:-0}" == 1 && "$host" == app.* && "$code" == 200 ]] \
    && grep -qiE '^content-type: text/html' "$tmp/h" && ! grep -qiE '^content-type: application/json' "$tmp/h" \
    && ! head -c 1 "$tmp/body" | grep -q '[{[]'; then
    ok "$host$path → 200 text/html de l'app (%2F non décodé : index servi, aucune route interne atteinte)"
  else
    ko "$host$path : $code sans refus de Traefik (marqueur X-Raijin-Refus absent ; corps : $(head -c 120 "$tmp/body" | tr -c '[:print:]' ' '))"
  fi
}
for host in api.raijinshield.com app.raijinshield.com; do
  for path in /api/v1/internal/bot/accounts/1/watches /api/v1/INTERNAL/bot/accounts/1/watches \
    /API/V1/Internal/Bot/accounts/1/watches /API/V1/INTERNAL/BOT/ACCOUNTS/1/WATCHES /api/v1/%69nternal/bot/accounts/1/watches \
    //api/v1/internal/bot/accounts/1/watches /api/v1//internal/bot/accounts/1/watches /api/v1/x/../internal/bot/accounts/1/watches; do
    deny_check "$host" "$path"
  done
  ENCODED_SLASH=1 deny_check "$host" /api%2Fv1/internal/bot/accounts/1/watches
  deny_check "$host" /api/v1/internal/bot/scans -X POST -H 'Content-Type: application/json' --data '{}' \
    -H 'Authorization: Bearer jeton-factice-ci-0123456789abcdef0123456789'
done

echo "== Redis (ACL par application)"
# rcli <utilisateur> <variable du mot de passe> <commande…> : le mot de passe passe par l'environnement de docker exec.
rcli() {
  local user="$1" var="$2"
  shift 2
  REDISCLI_AUTH="${!var:-}" docker exec -e REDISCLI_AUTH raijin-redis redis-cli --no-auth-warning --user "$user" "$@" 2>&1
}
# Refus attendus : NOPERM (ACL), « No permissions » (ACL dans un script), « command not allowed » (DEBUG désactivé
# par la configuration de Redis, refus avant l'ACL). Toute autre réponse, succès compris, est un échec.
DENIED='NOPERM|No permissions|command not allowed'
# expect <libellé> <motif attendu (ERE)> <commande…>
expect() {
  local label="$1" want="$2" out
  shift 2
  out="$("$@")"
  if grep -qE "$want" <<<"$out"; then ok "$label"; else ko "$label : $(head -c 200 <<<"$out")"; fi
}
expect "raijin-api écrit raijin:*" '^OK$' rcli raijin-api REDIS_PASSWORD set raijin:ci:acl api EX 120
expect "raijin-api lit raijin:*" '^api$' rcli raijin-api REDIS_PASSWORD get raijin:ci:acl
expect "raijin-api ne lit pas raijin-bench:*" 'NOPERM' rcli raijin-api REDIS_PASSWORD get raijin-bench:ci:acl
expect "raijin-api n'écrit pas raijin-bench:*" 'NOPERM' rcli raijin-api REDIS_PASSWORD set raijin-bench:ci:acl x
expect "raijin-api : EVAL ne contourne pas l'ACL" "$DENIED" \
  rcli raijin-api REDIS_PASSWORD eval "return redis.call('get','raijin-bench:ci:acl')" 0
expect "raijin-api : file BullMQ raijin:<file> autorisée" '^[0-9]+$' rcli raijin-api REDIS_PASSWORD hset raijin:ci-queue:meta v 1
# Globbing coupé : « raijin-bench:* » doit arriver tel quel à KEYS (sinon le shell le développe).
set -f
for cmd in 'keys raijin-bench:*' 'keys raijin:*' 'scan 0' 'flushall' 'config get dir' 'client list' 'debug object raijin:ci:acl' 'randomkey'; do
  # shellcheck disable=SC2086
  expect "raijin-api : ${cmd% *} refusé" "$DENIED" rcli raijin-api REDIS_PASSWORD $cmd
done
set +f
expect "raijin-api : INFO autorisé (BullMQ, ioredis)" 'redis_version:' rcli raijin-api REDIS_PASSWORD info server
expect "raijin-api : CLIENT SETNAME autorisé (BullMQ)" '^OK$' rcli raijin-api REDIS_PASSWORD client setname raijin-ci
expect "utilisateur default désactivé (sans mot de passe)" 'NOAUTH' docker exec raijin-redis env -u REDISCLI_AUTH redis-cli ping
expect "utilisateur default désactivé (mot de passe de l'API)" 'WRONGPASS|denied' rcli default REDIS_PASSWORD ping
expect "mot de passe de l'API refusé pour raijin-bench" 'WRONGPASS|denied' rcli raijin-bench REDIS_PASSWORD ping
if [[ -n "${REDIS_BENCH_PASSWORD:-}" ]]; then
  expect "raijin-bench écrit raijin-bench:*" '^OK$' rcli raijin-bench REDIS_BENCH_PASSWORD set raijin-bench:ci:acl bench EX 120
  expect "raijin-bench ne lit pas raijin:*" 'NOPERM' rcli raijin-bench REDIS_BENCH_PASSWORD get raijin:ci:acl
  expect "raijin-bench n'écrit pas raijin:*" 'NOPERM' rcli raijin-bench REDIS_BENCH_PASSWORD set raijin:ci:acl x
  expect "raijin-bench : file BullMQ raijin-bench:<file> autorisée" '^[0-9]+$' \
    rcli raijin-bench REDIS_BENCH_PASSWORD hset raijin-bench:ci-queue:meta v 1
  expect "raijin-bench : FLUSHALL refusé" "$DENIED" rcli raijin-bench REDIS_BENCH_PASSWORD flushall
  rcli raijin-bench REDIS_BENCH_PASSWORD del raijin-bench:ci:acl raijin-bench:ci-queue:meta >/dev/null
fi
if [[ -n "${REDIS_BOT_PASSWORD:-}" ]]; then
  expect "raijin-bot écrit raijin-bot:*" '^OK$' rcli raijin-bot REDIS_BOT_PASSWORD set raijin-bot:ci:acl bot EX 120
  expect "raijin-bot ne lit pas raijin:*" 'NOPERM' rcli raijin-bot REDIS_BOT_PASSWORD get raijin:ci:acl
  expect "raijin-bot n'écrit pas raijin:*" 'NOPERM' rcli raijin-bot REDIS_BOT_PASSWORD set raijin:ci:acl x
  expect "raijin-bot ne lit pas raijin-bench:*" 'NOPERM' rcli raijin-bot REDIS_BOT_PASSWORD get raijin-bench:ci:acl
  expect "raijin-bot : file BullMQ raijin-bot:<file> autorisée" '^[0-9]+$' rcli raijin-bot REDIS_BOT_PASSWORD hset raijin-bot:telegram-alerts:meta v 1
  expect "raijin-bot : EVAL ne contourne pas l'ACL" "$DENIED" \
    rcli raijin-bot REDIS_BOT_PASSWORD eval "return redis.call('get','raijin:ci:acl')" 0
  set -f
  for cmd in 'keys raijin:*' 'scan 0' 'flushall' 'config get dir'; do
    # shellcheck disable=SC2086
    expect "raijin-bot : ${cmd% *} refusé" "$DENIED" rcli raijin-bot REDIS_BOT_PASSWORD $cmd
  done
  set +f
  expect "raijin-api ne lit pas raijin-bot:*" 'NOPERM' rcli raijin-api REDIS_PASSWORD get raijin-bot:ci:acl
  expect "mot de passe de l'API refusé pour raijin-bot" 'WRONGPASS|denied' rcli raijin-bot REDIS_PASSWORD ping
  rcli raijin-bot REDIS_BOT_PASSWORD del raijin-bot:ci:acl raijin-bot:telegram-alerts:meta >/dev/null
fi
rcli raijin-api REDIS_PASSWORD del raijin:ci:acl raijin:ci-queue:meta >/dev/null

if docker inspect raijin-bench-api >/dev/null 2>&1; then
  echo "== Banc (profil bench)"
  for name in raijin-bench-api raijin-bench-web; do
    state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$name" 2>/dev/null || echo absent)"
    if [[ "$state" == "running healthy" ]]; then ok "$name $state"; else ko "$name : $state"; fi
  done
  [[ -n "${BENCH_CI_BASIC_AUTH:-}" ]] || ko "BENCH_CI_BASIC_AUTH absent (infra/ci/fake-env.sh)"
  printf 'user = "%s"\n' "${BENCH_CI_BASIC_AUTH:-}" >"$tmp/bench-auth"
  chmod 600 "$tmp/bench-auth"
  bench_common=('x-robots-tag: noindex, nofollow' 'strict-transport-security: max-age=63072000' '!^server:')
  # Verrou 1 : basicAuth Traefik partout (front, API, robots.txt), mauvais mot de passe compris.
  check banc.raijinshield.com / 401 'www-authenticate: basic'
  check banc.raijinshield.com /api/health 401 'www-authenticate: basic'
  check banc.raijinshield.com /robots.txt 401
  code="$(curl -sk -o /dev/null -w '%{http_code}' -u 'ci:mauvais-mot-de-passe' --resolve "banc.raijinshield.com:$PORT:127.0.0.1" \
    "https://banc.raijinshield.com:$PORT/" || echo 000)"
  if [[ "$code" == 401 ]]; then ok "banc : mauvais mot de passe → 401"; else ko "banc : mauvais mot de passe → $code"; fi
  # Avec basicAuth : front servi, jamais indexé.
  CHECK_AUTH=1 check banc.raijinshield.com / 200 "${bench_common[@]}" "content-security-policy: default-src 'self'" \
    'referrer-policy: no-referrer' 'cache-control: no-cache'
  CHECK_AUTH=1 check banc.raijinshield.com /robots.txt 200 "${bench_common[@]}"
  if grep -q '^Disallow: /$' "$tmp/body"; then ok "banc : robots.txt Disallow: /"; else ko "banc : robots.txt sans « Disallow: / »"; fi
  # /api/ → raijin-bench-api (JSON de l'API, pas l'index.html du front).
  CHECK_AUTH=1 check banc.raijinshield.com /api/health 200 "${bench_common[@]}" 'content-type: application/json'
  if grep -q '"status":"ok"' "$tmp/body"; then ok "banc : /api/ routé vers raijin-bench-api"; else ko "banc : /api/health ne vient pas de l'API du banc"; fi
  # Verrou 2 : auth applicative (basicAuth accepté, aucune session) → 401 de l'API, en-tête Authorization retiré.
  CHECK_AUTH=1 check banc.raijinshield.com /api/status 401 "${bench_common[@]}" '!www-authenticate'
  CHECK_AUTH=1 check banc.raijinshield.com /api/events 401 "${bench_common[@]}" '!www-authenticate'
  # SSE : routeur dédié sans compression (et Traefik ne met pas en tampon) ; flux réel testé en e2e (job e2e).
  mw="$(docker inspect -f '{{index .Config.Labels "traefik.http.routers.raijin-bench-events.middlewares"}}' raijin-bench-api)"
  if [[ -n "$mw" && "$mw" != *compress* && "$mw" == raijin-bench-auth,* ]]; then
    ok "banc : /api/events sans compression, derrière basicAuth ($mw)"
  else
    ko "banc : middlewares du routeur SSE inattendus ($mw)"
  fi
  # Cloisonnement Postgres vu depuis l'API du banc : son URL ne vise que raijin_bench avec l'utilisateur raijin_bench.
  url_user="$(docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' raijin-bench-api \
    | sed -n 's|^BENCH_DATABASE_URL=postgresql://\([^:]*\):.*@raijin-postgres:5432/\([^?]*\).*|\1/\2|p')"
  if [[ "$url_user" == raijin_bench/raijin_bench ]]; then ok "banc : base raijin_bench, utilisateur raijin_bench"; else ko "banc : BENCH_DATABASE_URL inattendue ($url_user)"; fi
fi

if docker inspect raijin-bot >/dev/null 2>&1; then
  echo "== Bot Telegram (profil bot, mode désactivé : aucun token en CI)"
  state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}} restarts={{.RestartCount}}' raijin-bot 2>/dev/null || echo absent)"
  if [[ "$state" == "running healthy restarts=0" ]]; then ok "raijin-bot $state"; else ko "raijin-bot : $state"; fi
  user="$(docker inspect -f '{{.Config.User}} ro={{.HostConfig.ReadonlyRootfs}}' raijin-bot)"
  [[ "$user" == "node ro=true" ]] && ok "raijin-bot : utilisateur node, système de fichiers en lecture seule" || ko "raijin-bot : $user"
  nets="$(docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' raijin-bot)"
  [[ "$nets" == "raijin-internal traefik-ci " ]] && ok "raijin-bot : réseaux $nets" || ko "raijin-bot : réseaux inattendus ($nets)"
  if docker exec raijin-bot node -e "fetch('http://127.0.0.1:3300/health').then(r=>r.json()).then(j=>process.exit(j.bot==='disabled'?0:1),()=>process.exit(1))"; then
    ok "raijin-bot : /health local → bot désactivé (sans token)"
  else
    ko "raijin-bot : /health local inattendu"
  fi
  # Le bot joint l'API par le réseau INTERNE (jamais par Traefik).
  if docker exec raijin-bot node -e "fetch('http://raijin-api:3000/api/v1/health',{signal:AbortSignal.timeout(5000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"; then
    ok "raijin-bot → http://raijin-api:3000 (réseau interne)"
  else
    ko "raijin-bot ne joint pas raijin-api par le réseau interne"
  fi
  bot_common=('strict-transport-security: max-age=63072000' 'x-content-type-options: nosniff' 'x-robots-tag: noindex, nofollow' '!^server:')
  METHOD=POST check api.raijinshield.com /telegram/webhook 401 "${bot_common[@]}"
  if grep -q '"code":"UNAUTHORIZED"' "$tmp/body"; then ok "webhook routé vers raijin-bot (401 du bot)"; else ko "webhook : réponse inattendue ($(head -c 120 "$tmp/body"))"; fi
  METHOD=POST HDR='X-Telegram-Bot-Api-Secret-Token: faux-secret-ci' check api.raijinshield.com /telegram/webhook 401
  check api.raijinshield.com /telegram/webhook 405
  # Seul le chemin exact du webhook est routé vers le bot : /health et les autres chemins restent à l'API (404).
  check api.raijinshield.com /health 404
  if grep -q '"bot"' "$tmp/body"; then ko "/health du bot exposé par Traefik"; else ok "/health du bot non exposé"; fi
  check api.raijinshield.com /telegram/webhook/x 404
  # Sur le nom de l'app, le chemin n'atteint jamais le bot (front servi par nginx).
  check app.raijinshield.com /telegram/webhook 200 'content-type: text/html'
  # Aucun secret du bot dans ses journaux (ni token, ni mot de passe Redis).
  if docker logs raijin-bot 2>&1 | grep -qF "${REDIS_BOT_PASSWORD:-jamais-vide}"; then ko "mot de passe Redis du bot dans ses journaux"; else ok "journaux du bot sans secret"; fi
fi

rm -r "$tmp"
if (( failures > 0 )); then echo "$failures contrôle(s) en échec."; exit 1; fi
echo "Tous les contrôles sont verts."
