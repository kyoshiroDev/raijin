#!/usr/bin/env bash
# CI uniquement (job « images ») : démarre l'image raijin/bot:latest SANS AUCUN RÉSEAU (--network none) avec
# l'application complète en mode webhook (Nest + grammY + garde du secret), pour vérifier l'image telle qu'elle sera
# exécutée en production : bundle et dépendances, utilisateur non root, système de fichiers en lecture seule, santé,
# webhook 401 sans secret ou avec un faux secret, 405 hors POST, 400 / 503 avec le bon secret (corps invalide / bot pas
# encore prêt : Telegram est injoignable, rien ne sort). Token et secret factices tirés au hasard, jamais un vrai bot ;
# NODE_ENV=development parce que la production impose https://api.telegram.org (refusé ici : aucun appel réel).
# Le service Compose raijin-bot (mode désactivé, derrière le Traefik factice) est contrôlé par check-stack.sh.
set -uo pipefail
[[ "${GITHUB_ACTIONS:-}" == "true" ]] || { echo "check-bot-offline.sh : réservé à la CI GitHub." >&2; exit 1; }
image="${1:-raijin/bot:latest}"
name=raijin-ci-bot-offline
tmp="$(mktemp -d)"
failures=0
ok() { printf '  ok   %s\n' "$*"; }
ko() { printf '::error::%s\n' "$*"; failures=$((failures + 1)); }
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; rm -r -- "$tmp"; }
trap cleanup EXIT

secret="$(openssl rand -hex 32)"
echo "::add-mask::$secret"
umask 077
cat >"$tmp/bot.env" <<EOF
NODE_ENV=development
BOT_PORT=3300
BOT_TRANSPORT=webhook
TELEGRAM_BOT_TOKEN=1000000001:FAKE-raijin-shield-local-only-token
TELEGRAM_WEBHOOK_SECRET=$secret
BOT_WEBHOOK_URL=https://api.raijinshield.com/telegram/webhook
TELEGRAM_API_ROOT=http://127.0.0.1:9
RAIJIN_API_INTERNAL_URL=http://127.0.0.1:9/api/v1
BOT_ALERT_WORKER=off
EOF

echo "== Bot complet hors réseau ($image)"
docker run -d --name "$name" --network none --read-only --tmpfs /tmp:size=16m --cap-drop ALL \
  --security-opt no-new-privileges:true --memory 256m --memory-swap 256m --pids-limit 100 \
  --env-file "$tmp/bot.env" "$image" >/dev/null || { ko "démarrage de $image impossible"; exit 1; }

state=''
for _ in $(seq 1 30); do
  state="$(docker inspect -f '{{.State.Status}} {{if .State.Health}}{{.State.Health.Status}}{{end}}' "$name" 2>/dev/null || echo absent)"
  [[ "$state" == "running healthy" || "$state" == exited* ]] && break
  sleep 2
done
if [[ "$state" == "running healthy" ]]; then ok "$name $state"; else ko "$name : $state"; docker logs --tail 50 "$name" 2>&1; fi
user="$(docker inspect -f '{{.Config.User}}' "$name")"
[[ "$user" == node ]] && ok "utilisateur $user" || ko "utilisateur inattendu ($user)"

# req <méthode> <chemin> <en-tête secret : none | bad | good> <corps> : code HTTP vu depuis le conteneur (aucun réseau).
req() {
  docker exec -e M="$1" -e P="$2" -e K="$3" -e B="$4" -e S="$secret" "$name" node -e "
    const h = { 'content-type': 'application/json' };
    if (process.env.K === 'bad') h['x-telegram-bot-api-secret-token'] = 'faux-secret-ci';
    if (process.env.K === 'good') h['x-telegram-bot-api-secret-token'] = process.env.S;
    const init = { method: process.env.M, headers: h };
    if (process.env.M === 'POST') init.body = process.env.B;
    fetch('http://127.0.0.1:3300' + process.env.P, init).then(async (r) => { console.log(r.status + ' ' + (await r.text()).slice(0, 200)); }, () => console.log('000'));
  " 2>/dev/null || echo 000
}
expect() {
  local label="$1" want="$2" got
  shift 2
  got="$(req "$@")"
  if [[ "${got%% *}" == "$want" ]]; then ok "$label → $want"; else ko "$label : ${got:0:200} ($want attendu)"; fi
}
update='{"update_id":1,"message":{"message_id":1,"date":0,"chat":{"id":1,"type":"private"},"text":"<b>gem</b> 🚀 <script>alert(1)</script>"}}'
expect "GET /health (bot en démarrage, Telegram injoignable)" 200 GET /health none ''
out="$(req GET /health none '')"
[[ "$out" == *'"transport":"webhook"'* ]] && ok "transport webhook" || ko "transport inattendu (${out:0:120})"
expect "POST /telegram/webhook sans secret" 401 POST /telegram/webhook none "$update"
expect "POST /telegram/webhook faux secret" 401 POST /telegram/webhook bad "$update"
expect "GET /telegram/webhook" 405 GET /telegram/webhook none ''
expect "POST /telegram/webhook bon secret, corps invalide" 400 POST /telegram/webhook good '{"pas":"une mise à jour"}'
expect "POST /telegram/webhook bon secret, bot pas prêt" 503 POST /telegram/webhook good "$update"
expect "POST /telegram/webhook corps > 64 ko" 413 POST /telegram/webhook good "{\"update_id\":2,\"x\":\"$(head -c 70000 /dev/zero | tr '\0' a)\"}"
expect "chemin inconnu" 404 GET /api/v1/internal/bot/links none ''

logs="$(docker logs "$name" 2>&1)"
if grep -qF -e "$secret" -e 'FAKE-raijin-shield-local-only-token' -e '<script>' <<<"$logs"; then
  ko "secret, token ou contenu de message dans les journaux du bot"
else
  ok "journaux sans secret, sans token ni contenu de message"
fi

if (( failures > 0 )); then echo "$failures contrôle(s) en échec."; exit 1; fi
echo "Bot hors réseau : tous les contrôles sont verts."
