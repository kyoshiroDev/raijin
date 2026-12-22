#!/bin/sh
# Base et utilisateur de raijin-postgres (PROMPT.md §7) :
#   raijin  (base de l'API Raijin)  ← utilisateur raijin  (propriétaire, non superutilisateur)
# CONNECT retiré à PUBLIC, accordé seulement au propriétaire.
# Un serveur installé avant le retrait du banc garde sa base et son rôle « raijin_bench » : ce script n'y touche pas.
#
# Exécuté automatiquement par l'image postgres au PREMIER démarrage (volume vide), puis à chaque déploiement
# par infra/deploy.sh (idempotent : crée ce qui manque, remet les mots de passe de infra/.env).
# Les mots de passe sont lus par psql dans l'environnement (\getenv), jamais dans un journal ni sur une ligne de commande.
set -eu

: "${RAIJIN_DB_PASSWORD:?RAIJIN_DB_PASSWORD manquant}"

psql -v ON_ERROR_STOP=1 --no-psqlrc --quiet \
  --username "${POSTGRES_USER:-postgres}" --dbname postgres <<'SQL'
SET client_min_messages = warning;
-- Mots de passe lus dans l'environnement par psql (\getenv, psql ≥ 15) : jamais dans argv ni dans `ps`.
\getenv raijin_pw RAIJIN_DB_PASSWORD

-- Rôle (créé s'il manque, mot de passe toujours réaligné sur infra/.env)
SELECT 'CREATE ROLE raijin LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION'
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'raijin') \gexec
SELECT format('ALTER ROLE raijin WITH LOGIN PASSWORD %L', :'raijin_pw') \gexec

-- Base
SELECT 'CREATE DATABASE raijin OWNER raijin ENCODING ''UTF8'' TEMPLATE template0'
WHERE NOT EXISTS (SELECT 1 FROM pg_database WHERE datname = 'raijin') \gexec

-- Cloisonnement : personne d'autre que le propriétaire (et le superutilisateur) ne se connecte.
REVOKE ALL ON DATABASE raijin FROM PUBLIC;
REVOKE CONNECT ON DATABASE postgres FROM PUBLIC;
GRANT CONNECT, TEMPORARY ON DATABASE raijin TO raijin;
SQL

# Schéma public : propriété de l'utilisateur de la base, fermé à PUBLIC.
psql -v ON_ERROR_STOP=1 --no-psqlrc --quiet --username "${POSTGRES_USER:-postgres}" --dbname raijin <<'SQL'
SET client_min_messages = warning;
ALTER SCHEMA public OWNER TO raijin;
REVOKE ALL ON SCHEMA public FROM PUBLIC;
SQL

echo "raijin-postgres : base raijin prête."
