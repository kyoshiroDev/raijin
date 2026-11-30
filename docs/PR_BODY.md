# Raijin Shield v1.1.1 — compatibilité avec le Traefik v2.11 du VPS

Le premier déploiement du dev a révélé que le Traefik partagé du VPS est en **v2.11**, alors que la pile était testée sous v3.6 seulement. Les deux routeurs qui refusent `/api/v1/internal/*` utilisaient `PathRegexp`, absent de v2.11 : Traefik les ignorait (l'API restait protégée par son jeton de service, mais la couche de refus à l'entrée manquait). Le contrôle de mise en service l'a détecté et a refusé la version.

## Contenu
- Routeurs de refus `-internal-deny-v2` (forme v2.11 insensible à la casse) à côté des routeurs v3 ; marqueur de réponse `X-Raijin-Refus: internal`.
- Politique de déploiement (`infra/lib/deploy_policy.py`) : formes insensibles à la casse réservées aux routeurs de refus et à leur middleware exact ; un plantage n'est plus compté comme un refus.
- `infra/release.sh` : exige un 404 marqué sur une vraie route du bot (`accounts/1/watches`), en dev comme en prod.
- CI : job « images » en matrice Traefik v3.6 + v2.11, jeton de service factice, témoin direct (401), variantes de chemin (casse, `%69`, `%2F`, `//`, `..`).
- `infra/vps-setup.sh` : valeurs Traefik reconnues si déjà renseignées, repli sur les étiquettes du réseau Traefik, version de Traefik et `sanitizePath` affichés, cause d'un refus de `git ls-remote` affichée.
- Dependabot : node 24.22.3 et nginx 1.31-alpine (épinglés par digest, PR #7 et #8).

## Vérifications
| Contrôle | Résultat |
|---|---|
| lint · typecheck · test · build, infra (shellcheck, actionlint, politique), gitleaks | ✅ `ebd7142` |
| Images de production sous Traefik v3.6 et v2.11 | ✅ `de6db0d` |
| Dev déployé sur le VPS | ✅ API 200, site et landing 401, routes internes 404 |
| Audit puis réaudit de sécurité | ✅ aucun critique ni important ; 4 mineurs notés dans `docs/PROGRESS.md` |

## Pour mettre en ligne (par l'éditeur)
1. **Ne pas approuver** la version `3520bd0` déjà déposée (routeurs v3 seulement, elle serait refusée).
2. Fusionner cette PR (Claude ne fusionne jamais).
3. `git switch main && git pull --ff-only`, puis `bash infra/vps-install.sh` (scripts figés de `main`).
4. Après le dépôt automatique de la prod : `raijin-approve` sur le VPS.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
