#!/usr/bin/env bash
# shellcheck disable=SC2015,SC2012
# (ok/ko ne peuvent pas échouer : « A && ok || ko » est sûr ici ; noms de dumps maîtrisés, horodatés.)
# Test de infra/backup.sh et infra/restore.sh sur un conteneur Postgres JETABLE « raijin-restore-test-<unique> »,
# créé puis supprimé par ce script (--rm). Ne touche à aucun autre conteneur. Lancé par le job CI « images » ; en local :
#   infra/ci/test-restore.sh            (Docker requis ; dossier de travail sous tmp/ du dépôt, ignoré par Git)
# Scénarios : init (rôle non superutilisateur, idempotence, base et rôle « raijin_bench » restés d'une ancienne
# installation : ni touchés, ni bloquants, ni sauvegardés), sauvegarde, --check,
# --into réussi, --into refusé si une session est ouverte (--no-service), renommage refusé → base d'origine intacte,
# restauration en échec → retour automatique, interruption entre le RENAME et « renamed=1 » (m1) avec ou sans
# 2e interruption pendant le retour arrière (m2).
set -Eeuo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
ROOT="$PWD"
# Nom unique par lancement (deux exécutions simultanées ne se gênent pas ; jamais le nom d'un conteneur existant).
C="raijin-restore-test-$$-$(openssl rand -hex 4)"
IMAGE='postgres:17.12-alpine@sha256:f9cf3e1f0066f0eb0c48707d864f0ac5941e9ff454a072077d97a4d278d07d73'
WORK="$ROOT/tmp/${C}"
failures=0

ok() { printf '  ok   %s\n' "$*"; }
ko() { printf '  ÉCHEC %s\n' "$*"; failures=$((failures + 1)); }
psql_su() { docker exec -i "$C" psql -X -q -t -A -U postgres "$@"; }
users_in_raijin() { psql_su -d raijin -c 'SELECT count(*) FROM rt_users;' 2>/dev/null || echo "?"; }
cleanup() {
  docker exec -u postgres "$C" pg_ctl stop -m fast -D /var/lib/postgresql/data >/dev/null 2>&1 || true
  # Filet : le conteneur de CE test seulement (nom unique, vérifié absent au démarrage).
  docker rm -f "$C" >/dev/null 2>&1 || true
  [[ -d "$WORK" ]] && find "$WORK" -mindepth 1 -delete && rmdir "$WORK"
}
trap cleanup EXIT

docker inspect "$C" >/dev/null 2>&1 && { echo "le conteneur $C existe déjà : abandon (il n'est pas à ce test)." >&2; exit 1; }
mkdir -p "$WORK/backups"
umask 077
export RAIJIN_NO_ALERT=1 RAIJIN_PG_CONTAINER="$C" RAIJIN_ENV_FILE=/nonexistent RAIJIN_API_ENV_FILE=/nonexistent BACKUP_DIR="$WORK/backups"

echo "== Démarrage de $C (jetable)"
docker run -d --rm --name "$C" \
  -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD="$(openssl rand -hex 24)" -e POSTGRES_DB=postgres \
  -e RAIJIN_DB_PASSWORD="$(openssl rand -hex 24)" \
  -v "$ROOT/infra/postgres/init:/docker-entrypoint-initdb.d:ro" "$IMAGE" >/dev/null
for _ in $(seq 1 60); do docker exec "$C" pg_isready -U postgres -h 127.0.0.1 -q 2>/dev/null && break; sleep 1; done

echo "== Init"
[[ "$(psql_su -d postgres -c "SELECT string_agg(rolname||':'||rolsuper, ',' ORDER BY rolname) FROM pg_roles WHERE rolname LIKE 'raijin%';")" == "raijin:false" ]] \
  && ok "rôle raijin non superutilisateur, seul rôle créé" || ko "rôles"
# Serveur installé avant le retrait du banc : base et rôle raijin_bench présents (droits de l'ancien script d'init).
psql_su -d postgres -c "CREATE ROLE raijin_bench LOGIN NOSUPERUSER;"
psql_su -d postgres -c "CREATE DATABASE raijin_bench OWNER raijin_bench TEMPLATE template0;"
psql_su -d postgres -c "REVOKE ALL ON DATABASE raijin_bench FROM PUBLIC; GRANT CONNECT, TEMPORARY ON DATABASE raijin_bench TO raijin_bench;"
docker exec "$C" sh /docker-entrypoint-initdb.d/10-raijin-databases.sh >/dev/null && ok "init idempotent" || ko "init relancé"
[[ "$(psql_su -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = 'raijin_bench';")" == 1 ]] && ok "ancienne base raijin_bench non touchée" || ko "base raijin_bench modifiée"
[[ "$(psql_su -d postgres -c "SELECT has_database_privilege('raijin','raijin_bench','CONNECT') OR has_database_privilege('raijin_bench','raijin','CONNECT');")" == "f" ]] && ok "CONNECT croisé absent" || ko "CONNECT croisé"

echo "== Données de test"
psql_su -d raijin -c "SET ROLE raijin; CREATE TABLE _prisma_migrations (id text PRIMARY KEY, migration_name text, finished_at timestamptz);
  INSERT INTO _prisma_migrations VALUES ('1','20260101000000_init',now());
  CREATE TABLE rt_users (id int PRIMARY KEY); INSERT INTO rt_users SELECT generate_series(1,25);"

echo "== Sauvegarde"
infra/backup.sh --no-offsite >/dev/null && ok "backup.sh" || ko "backup.sh"
dump="$(ls -t "$BACKUP_DIR"/raijin_2*.dump | head -n 1)"
[[ -s "$dump" && -s "$dump.sha256" ]] && ok "fichier + sha256" || ko "fichier de sauvegarde"
[[ -z "$(find "$BACKUP_DIR" -name 'raijin_bench_*' -print -quit)" ]] && ok "raijin_bench ignorée par la sauvegarde" || ko "raijin_bench sauvegardée"

echo "== --check"
infra/restore.sh --check "$dump" >/dev/null && ok "restauration de test" || ko "restore --check"
[[ "$(psql_su -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = 'raijin_restore_check';")" == 0 ]] && ok "base de test supprimée" || ko "base de test restante"

echo "== --into refusé : session ouverte (--no-service)"
psql_su -d raijin -c 'DELETE FROM rt_users WHERE id > 10;'
docker exec -d "$C" psql -U postgres -d raijin -c 'SELECT pg_sleep(20);'
sleep 1
if infra/restore.sh --into raijin --yes --no-service "$dump" >/dev/null 2>&1; then ko "restauration acceptée malgré une session"; else ok "refus avec session ouverte"; fi
[[ "$(users_in_raijin)" == 10 ]] && ok "base d'origine intacte (10 lignes)" || ko "base d'origine modifiée : $(users_in_raijin)"
psql_su -d postgres -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'raijin' AND pid <> pg_backend_pid();" >/dev/null

echo "== --into refusé : renommage impossible (nom de destination déjà pris)"
psql_su -d postgres -c 'CREATE DATABASE raijin_avant_restauration_refus;'
if RAIJIN_RESTORE_STAMP=refus infra/restore.sh --into raijin --yes --no-service "$dump" >/dev/null 2>&1; then ko "restauration acceptée"; else ok "renommage refusé → abandon"; fi
[[ "$(users_in_raijin)" == 10 ]] && ok "base d'origine intacte après renommage refusé" || ko "base d'origine perdue : $(users_in_raijin)"
psql_su -d postgres -c 'DROP DATABASE raijin_avant_restauration_refus;'

echo "== --into : requête en échec APRÈS le renommage (piège hérité par un sous-shell)"
if RAIJIN_TEST_FAULT=summarize RAIJIN_RESTORE_STAMP=fautea infra/restore.sh --into raijin --yes --no-service "$dump" >/dev/null 2>&1; then ko "restauration acceptée malgré l'échec"; else ok "échec détecté → retour"; fi
[[ "$(users_in_raijin)" == 10 ]] && ok "base d'origine intacte et remise sous son nom" || ko "base d'origine perdue : $(users_in_raijin)"
[[ "$(psql_su -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = 'raijin_avant_restauration_fautea';")" == 0 ]] && ok "aucune base de secours orpheline" || ko "base de secours restante"

echo "== --into : erreur passagère de pg_db_exists"
if RAIJIN_TEST_FAULT=db_exists:raijin RAIJIN_RESTORE_STAMP=fauteb infra/restore.sh --into raijin --yes --no-service "$dump" >/dev/null 2>&1; then ko "restauration acceptée malgré l'erreur"; else ok "arrêt avant toute modification"; fi
[[ "$(users_in_raijin)" == 10 ]] && ok "base d'origine intacte (pas lue comme absente)" || ko "base d'origine perdue : $(users_in_raijin)"
[[ "$(psql_su -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = 'raijin_avant_restauration_fauteb';")" == 0 ]] && ok "aucun renommage" || ko "renommage effectué"

for fault in after_rename after_rename:twice; do
  echo "== --into : interruption entre le RENAME et renamed=1 ($fault)"
  stamp="m1${fault#after_rename}"; stamp="${stamp//:/_}"
  if RAIJIN_TEST_FAULT="$fault" RAIJIN_RESTORE_STAMP="$stamp" infra/restore.sh --into raijin --yes --no-service "$dump" >/dev/null 2>&1; then ko "restauration poursuivie malgré l'interruption"; else ok "interruption → retour arrière"; fi
  [[ "$(users_in_raijin)" == 10 ]] && ok "base d'origine remise sous son nom (10 lignes)" || ko "base d'origine perdue : $(users_in_raijin)"
  [[ "$(psql_su -d postgres -c "SELECT count(*) FROM pg_database WHERE datname = 'raijin_avant_restauration_$stamp';")" == 0 ]] && ok "aucune base de secours orpheline" || ko "base de secours restante"
done

echo "== --into réussi"
RAIJIN_RESTORE_STAMP=ok infra/restore.sh --into raijin --yes --no-service "$dump" >/dev/null && ok "restore --into" || ko "restore --into"
[[ "$(users_in_raijin)" == 25 ]] && ok "25 lignes restaurées" || ko "lignes restaurées : $(users_in_raijin)"
[[ "$(psql_su -d raijin -c "SELECT tableowner FROM pg_tables WHERE tablename = 'rt_users';")" == raijin ]] && ok "tables à raijin" || ko "propriétaire des tables"
[[ "$(psql_su -d raijin_avant_restauration_ok -c 'SELECT count(*) FROM rt_users;')" == 10 ]] && ok "ancienne base conservée (renommée)" || ko "ancienne base"

echo "== --into en échec → retour automatique"
# Sauvegarde valide mais sans aucune table (base vide) : refusée par le contrôle du contenu.
psql_su -d postgres -c 'CREATE DATABASE rt_vide TEMPLATE template0;'
empty_dump="$WORK/vide.dump"
docker exec "$C" pg_dump -U postgres -d rt_vide --format=custom >"$empty_dump"
if RAIJIN_RESTORE_STAMP=ko infra/restore.sh --into raijin --yes --no-service "$empty_dump" >/dev/null 2>&1; then ko "restauration vide acceptée"; else ok "restauration vide refusée"; fi
[[ "$(users_in_raijin)" == 25 ]] && ok "base remise en place (25 lignes)" || ko "base après retour : $(users_in_raijin)"

if (( failures > 0 )); then echo "$failures échec(s)."; exit 1; fi
echo "Tous les tests de sauvegarde et de restauration sont verts."
