#!/usr/bin/env bash
# =====================================================================================================
# Sauvegarde quotidienne des bases Raijin (PROMPT.md §7) — lancée par le timer systemd raijin-backup.timer
# (ou cron), sur le VPS, par l'utilisateur. Jamais par un agent.
#
#   1. pg_dump (format custom, compressé) de « raijin » (une base « raijin_bench » restée de l'ancien banc n'est pas
#      sauvegardée : avertissement non bloquant si elle contient des tables, docs/DEPLOY.md A14) ;
#   2. vérification de chaque fichier (pg_restore --list ; table _prisma_migrations présente) ;
#   3. rotation locale : fichiers de plus de BACKUP_RETENTION_DAYS jours (7 par défaut) supprimés,
#      uniquement dans BACKUP_DIR et uniquement les fichiers raijin_AAAAMMJJ-HHMMSS.dump
#      (les anciens raijin_bench_*.dump ne sont jamais supprimés) ;
#   4. copie hors site par rclone vers BACKUP_RCLONE_REMOTE (bucket B2 dédié, chiffré par un remote
#      « crypt », docs/DEPLOY.md A9). Aucune suppression distante : la rétention du bucket est réglée par
#      une règle de cycle de vie B2 ;
#   5. en cas d'échec : alerte (e-mail Resend + push admin) et code de sortie ≠ 0.
#
# Usage : infra/backup.sh [--no-offsite]
# Variables (infra/.env) : BACKUP_DIR (/var/backups/raijin), BACKUP_RETENTION_DAYS (7),
#   BACKUP_RCLONE_REMOTE (ex. raijin-b2-crypt:postgres ; vide = pas de copie hors site, avertissement).
# =====================================================================================================
set -Eeuo pipefail
umask 077
RAIJIN_SCRIPT=backup
# shellcheck source=infra/lib/common.sh
source "$(dirname "${BASH_SOURCE[0]}")/lib/common.sh"

on_error() {
  # set -E : le piège est hérité par les sous-shells ; seul le shell principal alerte (une seule alerte).
  [[ "$BASHPID" == "$$" ]] || exit 1
  trap - ERR
  local line="$1"
  warn "échec de la sauvegarde (ligne $line)."
  send_alert "[Raijin] Sauvegarde en échec sur $(hostname)" \
    "La sauvegarde Postgres de Raijin a échoué le $(date '+%Y-%m-%d à %H:%M') (ligne $line de infra/backup.sh). Journal : journalctl -u raijin-backup.service" || true
}
trap 'on_error $LINENO' ERR
# Toute erreur détectée par le script (die), dès la lecture des options, alerte aussi.
die() { log "ERREUR : $*" >&2; [[ "$BASHPID" == "$$" ]] || exit 1; on_error "${BASH_LINENO[0]}"; exit 1; }

offsite=1
for arg in "$@"; do
  case "$arg" in
    --no-offsite) offsite=0 ;;
    -h|--help) sed -n '2,20p' "$0"; exit 0 ;;
    *) die "option inconnue : $arg" ;;
  esac
done

BACKUP_DIR="${BACKUP_DIR:-$(env_get "$RAIJIN_ENV_FILE" BACKUP_DIR)}"
BACKUP_DIR="${BACKUP_DIR:-/var/backups/raijin}"
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-$(env_get "$RAIJIN_ENV_FILE" BACKUP_RETENTION_DAYS)}"
RETENTION_DAYS="${RETENTION_DAYS:-7}"
REMOTE="${BACKUP_RCLONE_REMOTE:-$(env_get "$RAIJIN_ENV_FILE" BACKUP_RCLONE_REMOTE)}"

[[ "$RETENTION_DAYS" =~ ^[0-9]+$ && "$RETENTION_DAYS" -ge 1 ]] || die "BACKUP_RETENTION_DAYS invalide."
[[ "$BACKUP_DIR" == /* && "$BACKUP_DIR" != "/" ]] || die "BACKUP_DIR doit être un chemin absolu (pas /)."


require_cmd docker
require_pg_container
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

stamp="$(date -u '+%Y%m%d-%H%M%S')"
pg_db_exists raijin || die "la base raijin n'existe pas."
file="$BACKUP_DIR/raijin_${stamp}.dump"
tmp="$file.partial"
log "sauvegarde de raijin…"
# --no-owner/--no-acl à la restauration ; ici, dump complet de la base (schéma + données).
pg_exec pg_dump -U postgres -d raijin --format=custom --compress=6 --no-sync >"$tmp"
# Contrôle : le fichier doit être lisible par pg_restore et contenir la table des migrations Prisma.
toc="$(pg_exec pg_restore --list <"$tmp")"
[[ -n "$toc" ]] || die "fichier de sauvegarde illisible pour raijin."
grep -q '_prisma_migrations' <<<"$toc" || die "la sauvegarde de raijin ne contient pas _prisma_migrations."
mv "$tmp" "$file"
sha256sum "$file" >"$file.sha256"
log "  $(basename "$file") : $(du -h "$file" | cut -f1)"

# Ancien banc : base jamais sauvegardée ici. Avertit si elle contient des tables ; absente ou vide = cas normal, silence.
# N'échoue jamais (pas de pg_db_exists : il arrête le script sur une réponse incertaine).
warn_unsaved_bench() {
  local n
  n="$(pg_sql -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = 'raijin_bench'" 2>/dev/null)" || n=''
  [[ "$n" == 0 ]] && return 0
  if [[ "$n" == 1 ]]; then
    n="$(pg_sql -d raijin_bench -c "SELECT count(*) FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema')" 2>/dev/null)" || n=''
    [[ "$n" == 0 ]] && return 0
    if [[ "$n" =~ ^[0-9]+$ ]]; then
      warn "la base raijin_bench (ancien banc) contient $n table(s) et n'est PLUS sauvegardée : voir docs/DEPLOY.md A14."
      return 0
    fi
  fi
  warn "impossible de vérifier la base raijin_bench (ancien banc, non sauvegardée) : voir docs/DEPLOY.md A14."
  return 0
}

# Rotation locale (seulement nos fichiers, seulement dans BACKUP_DIR). Les raijin_bench_*.dump de l'ancien banc sont
# exclus : la base n'étant plus sauvegardée, ce sont peut-être les dernières copies. Leurs .partial (inutilisables) sont purgés.
find "$BACKUP_DIR" -maxdepth 1 -type f \
  \( -name 'raijin_[0-9]*-[0-9]*.dump' \
     -o -name 'raijin_[0-9]*-[0-9]*.dump.sha256' \
     -o -name 'raijin_[0-9]*-[0-9]*.dump.partial' -o -name 'raijin_bench_[0-9]*-[0-9]*.dump.partial' \) \
  -mtime +"$((RETENTION_DAYS - 1))" -print -delete | sed 's/^/  rotation : supprimé /' || true

# Copie hors site.
if [[ "$offsite" == 1 ]]; then
  if [[ -z "$REMOTE" ]]; then
    warn "BACKUP_RCLONE_REMOTE vide : aucune copie hors site (docs/DEPLOY.md A9)."
  else
    require_cmd rclone
    # Les dumps contiennent des données personnelles : copie hors site uniquement vers un remote chiffré (crypt).
    remote_name="${REMOTE%%:*}"
    remote_type="$(rclone listremotes --long 2>/dev/null | awk -v n="$remote_name:" '$1 == n {print $2}')"
    [[ "$remote_type" == crypt ]] || die "BACKUP_RCLONE_REMOTE « $remote_name » n'est pas un remote rclone de type crypt (type : ${remote_type:-inconnu}) : copie hors site refusée (docs/DEPLOY.md A9)."
    log "copie hors site de $(basename "$file")…"
    rclone copy --no-traverse --retries 3 --low-level-retries 5 "$file" "$REMOTE/"
    rclone copy --no-traverse "$file.sha256" "$REMOTE/"
  fi
fi

# Marqueur de fraîcheur, lu par le watchdog (alerte si la dernière sauvegarde a plus de 26 h).
date -u '+%s' >"$BACKUP_DIR/.last-success"
log "sauvegarde terminée."

# En tout dernier : un psql bloqué sur l'ancienne base ne doit retenir ni la copie hors site ni le marqueur.
warn_unsaved_bench
