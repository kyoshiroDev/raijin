#!/usr/bin/env bash
# GitHub Actions uniquement (workflow « Déploiement ») : construit les images de l'environnement <env> au commit SHA
# (variables PUBLIQUES seulement : domaines, GA4 / Search Console de la landing de prod) et produit l'archive livrée
# $RUNNER_TEMP/livraison/bundle.tar = infra/ du commit (git archive) + images.tar.gz (docker save, étiquettes
# <nom>/<image>:<SHA>). Aucun secret : les mots de passe exigés par l'interpolation de Compose sont du remplissage.
#   infra/ci/build-bundle.sh dev|prod      (SHA, GA4_ID, SITE_VERIFICATION, BOT_IMAGE, RADAR_PUBLIC dans l'environnement)
# RADAR_PUBLIC (0 ou 1, décision D3) : mentions du radar dans la landing construite ici. Vide = 0 en prod, 1 en dev,
# comme RADAR_ENABLED par défaut côté API (docs/DEPLOY.md A17). L'API lit RADAR_ENABLED dans infra/.env du VPS :
# les deux doivent être changés ensemble. La valeur voyage avec la livraison (infra/BUILD_INFO et label
# com.raijinshield.radar de l'image landing) : en prod, la porte et release.sh refusent une valeur différente de l'API.
# BOT_IMAGE=1 (variable GitHub RAIJIN_BOT_IMAGE) : ajoute l'image du bot Telegram. À n'activer qu'APRÈS la mise à jour
# des scripts figés du VPS (docs/DEPLOY.md C8, A16) : une porte plus ancienne refuserait l'image raijin(-dev)/bot.
set -euo pipefail
[[ "${GITHUB_ACTIONS:-}" == "true" ]] || { echo "build-bundle.sh : réservé à GitHub Actions." >&2; exit 1; }
env="${1:-}"
[[ "$env" == dev || "$env" == prod ]] || { echo "::error::environnement dev ou prod"; exit 1; }
[[ "${SHA:-}" =~ ^[0-9a-f]{40}$ ]] || { echo "::error::commit invalide"; exit 1; }
cd "$(dirname "${BASH_SOURCE[0]}")/../.."

if [[ "$env" == prod ]]; then
  name=raijin landing=raijinshield.com app=app.raijinshield.com api=api.raijinshield.com
  ga4="${GA4_ID:-}" verification="${SITE_VERIFICATION:-}" radar="${RADAR_PUBLIC:-0}"
else
  # Dev : jamais de mesure d'audience ni de vérification Search Console.
  name=raijin-dev landing=landing-dev.raijinshield.com app=dev.raijinshield.com api=api-dev.raijinshield.com
  ga4='' verification='' radar="${RADAR_PUBLIC:-1}"
fi
[[ "$radar" == 0 || "$radar" == 1 ]] || { echo "::error::RADAR_PUBLIC doit valoir 0 ou 1"; exit 1; }
placeholder="remplissage-build-$(openssl rand -hex 16)"
build_env="$RUNNER_TEMP/build.env"
{
  echo "TRAEFIK_NETWORK=build"
  echo "TRAEFIK_CERTRESOLVER=build"
  echo "LANDING_DOMAIN=$landing"
  echo "APP_DOMAIN=$app"
  echo "API_DOMAIN=$api"
  for v in POSTGRES_SUPERUSER_PASSWORD RAIJIN_DB_PASSWORD BENCH_DB_PASSWORD REDIS_PASSWORD; do echo "$v=$placeholder"; done
  echo "GA4_MEASUREMENT_ID=$ga4"
  echo "GOOGLE_SITE_VERIFICATION=$verification"
  echo "RADAR_ENABLED=$radar"
} >"$build_env"

targets=(raijin-api raijin-web raijin-landing raijin-migrate)
images=(api web landing migrate)
# Banc : production seulement, dès que son API existe.
if [[ "$env" == prod && -d apps/raijin-banc-de-test-api ]]; then
  targets+=(raijin-bench-api raijin-bench-web raijin-bench-migrate)
  images+=(bench-api bench-web bench-migrate)
fi
# Bot Telegram : seulement sur demande explicite (voir l'en-tête).
if [[ "${BOT_IMAGE:-0}" == 1 && -d apps/bot ]]; then
  targets+=(raijin-bot)
  images+=(bot)
fi
echo "Environnement $env, commit $SHA, images : ${images[*]}, radar de la landing : $radar"

# RADAR_ENABLED forcé sur la commande : une variable de l'environnement l'emporterait sur --env-file, et l'image (son
# label com.raijinshield.radar) divergerait alors du témoin infra/BUILD_INFO écrit plus bas.
DOCKER_BUILDKIT=1 RAIJIN_NAME="$name" RAIJIN_TAG="$SHA" RADAR_ENABLED="$radar" \
  docker compose --project-name "$name" --env-file "$build_env" -f infra/docker-compose.yml \
  --profile tools --profile bench --profile bot build "${targets[@]}"
docker images "$name/*"

dir="$RUNNER_TEMP/livraison"
mkdir -p "$dir"
refs=()
for img in "${images[@]}"; do refs+=("$name/$img:$SHA"); done
docker save "${refs[@]}" | gzip -1 >"$dir/images.tar.gz"
git archive --format=tar -o "$dir/bundle.tar" "$SHA" infra
# Témoin du build (docs/DEPLOY.md A17) : infra/BUILD_INFO, ajouté à l'archive (jamais versionné : un doublon serait
# refusé par la porte). La porte (prod) refuse une livraison dont le radar de la landing diffère de l'API du VPS.
! git cat-file -e "$SHA:infra/BUILD_INFO" 2>/dev/null || { echo "::error::infra/BUILD_INFO ne doit pas être versionné"; exit 1; }
mkdir -p "$dir/temoin/infra"
printf 'ENV=%s\nSHA=%s\nRADAR_ENABLED=%s\n' "$env" "$SHA" "$radar" >"$dir/temoin/infra/BUILD_INFO"
tar --append -f "$dir/bundle.tar" -C "$dir/temoin" infra/BUILD_INFO
rm -r -- "$dir/temoin"
tar --append -f "$dir/bundle.tar" -C "$dir" images.tar.gz
rm -- "$dir/images.tar.gz"
ls -lh "$dir/bundle.tar"
