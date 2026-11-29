VERDICT : VALIDÉ

# v1.1 : radar des nouveaux tokens et bot Telegram (final-reviewer, tour 6)

Relecture indépendante du 2026-11-29, branche `dev`, **commit `97d6038`** (arbre propre, identique à `origin/dev` et à la tête de la PR #6, MERGEABLE). Périmètre : `git diff origin/main..dev` (116 commits, 681 fichiers), dont les 7 commits `5a1b920..97d6038` postérieurs au tour 5 (9 fichiers, +216/−18). Le relecteur n'a modifié aucune ligne de code ; il n'a écrit que cette section. Exécutions lourdes faites en CI (Docker local indisponible) ; tests unitaires des deux libs touchées relancés en local.

## Corrections exigées

Aucune.

## Points EN ATTENTE (compte manquant ou action de l'utilisateur) — à reprendre dans le corps de la PR

Inchangés depuis le tour 4 (tableau de la section « tour 4 ») : bot Telegram réel (BotFather, `TELEGRAM_BOT_TOKEN`, puis secrets générés ; mode fake testé) ; bouton de la landing vers le bot (si `TELEGRAM_BOT_USERNAME` au build) ; radar **coupé en production** (`RADAR_ENABLED=0` dans `infra/.env` et variable GitHub `RAIJIN_RADAR_ENABLED`, activation par l'utilisateur, `docs/DEPLOY.md` A17 ; confirmation écrite de RugCheck recommandée avant l'ouverture aux payants) ; `RUGCHECK_API_KEY` facultative ; points EN ATTENTE de la v1.0 (Resend, B2, UptimeRobot, Sentry, Google après mise en ligne, secrets du VPS, mentions légales). Après le déploiement de dev : contrôle par l'utilisateur des ACL Redis 8.12 et des files BullMQ (alertes, radar, anti-spam du bot).

## Corrections du tour 5 : vérification

| Correction exigée au tour 5 | Statut | Preuve |
|---|---|---|
| 1. Course entre deux 403 admin (« Session admin expirée » perdue) | OK | `c228e51` (`libs/web/data-access/src/lib/admin/security/admin-session.store.ts`) : `LOCK_PRIORITY` (code requis < expirée < activation), un motif ne peut que monter tant que le code n'est pas re-saisi (`applyStatus` avec `verified` remet le verrou à null) ; une seule navigation en cours (`pendingNavigation`), mise à niveau en `replaceUrl` ; sur l'écran du code déjà affiché, `motif=expiree` est ajouté à l'URL. Code relu ligne à ligne : changement côté client seulement, le serveur (`AdminGuard`) reste l'unique contrôle d'accès, aucune régression de sécurité. Tests `admin-security.spec.ts` : deux 403 concurrents dans les deux ordres, avec et sans arrivée intermédiaire sur l'écran du code, plus la levée du verrou ; `nx test web-data-access web-feature-suivis` relancé par le relecteur : vert. `admin.flow.spec.ts` vert dans les 3 derniers runs e2e |
| 2. Test instable `watch.flow.spec.ts` (filtres d'alertes) | OK | Cause trouvée dans l'app : la sheet affichait `store.filters()` (mis à jour après la navigation différée), un choix de token fait entre-temps réappliquait les anciens filtres. `49fa929` : signal `requested` (`linkedSignal` sur les paramètres d'URL, posé tout de suite par `applyFilters`), test unitaire `alertes.page.spec.ts` (« Réinitialiser » puis token sans attendre) ; `a460f9c` : le test attend la réinitialisation et vérifie que l'URL ne garde ni `type=` ni `statut=`. `eb26ab6` : 3 autres specs à attente insuffisante (push / service worker activé, Tab clavier et sidebar après `GET radar/access`). Critère : **trois** runs e2e consécutifs sans aucun test instable ni échec : 46275074554 (`pull_request`, `eb26ab6`), 46277019567 (manuel, `eb26ab6`), 46286431220 (`pull_request`, `97d6038`) ; résumés Playwright relus job par job (79, 424, 43, 236, 294 + 2 ignorés, 425 tests « passed », aucun « flaky ») |

## Tableau point par point (v1.1, tour 6)

| # | Point | Statut | Preuve |
|---|---|---|---|
| 2.1 | `nx run-many -t lint typecheck test build` | OK | run `pull_request` 46286431220 (`97d6038`) : « Successfully ran targets lint, typecheck, test, build for 52 projects » ; infra (shellcheck, actionlint, politique de déploiement) vert |
| 2.2 | e2e API, web, banc, responsive, axe | OK | run 46286431220 : api-e2e 12 suites / 100 tests, parcours, visuel, responsive-1 et -2, banc, reste : tous verts, 0 flaky (voir correction 2) |
| 2.3 | Lighthouse mobile ≥ 95 | OK | run 46286431220 : `/analyse` 99, `/analyse/<BONK>` 97, `/t/<BONK>` 100, `/radar` 97, landing `/`, `/tarifs`, `/guides/rug-pull-solana` 100 ; A11y/BP/SEO 100 partout |
| 2.4 | Images Docker | OK | run 46286431220, job images vert |
| 3 | Captures | OK | aucun changement visuel depuis le tour 4 (`49fa929` change la source des filtres, pas le rendu ; `c228e51` la logique de verrou) ; constats du tour 4 maintenus |
| 4 | Charte | OK | `git diff a05d2d2..dev -- apps libs` : aucun `#hex`, `rgba(` ni `NNpx` ajouté |
| 5.1 | Dernier audit soldé | OK | audits 12 et 13 soldés (tour 4) ; les 7 commits du tour 6 (logique front, tests, docs) relus par le relecteur : sans impact sécurité |
| 5.2 | Secrets | OK | gitleaks vert sur le run `pull_request` 46286431220 ; `git log -p a05d2d2..dev` + motifs Stripe, Resend, Telegram, AWS, Google, GitHub, PEM : 0 ; seul `.env.example` suivi, rien sous `.secrets/` |
| 6 bis | Juridique | OK | inchangé (lecture seule, aucune signature ni achat ; radar non vendu tant qu'il est coupé ; mention légale) |
| 6 ter | Admin | OK | 403 sans rôle ADMIN + 2FA et audit inchangés et testés ; message « Session admin expirée » conservé en cas de requêtes concurrentes (correction 1) |
| 7 | Nx / CI | OK | frontières et alias verts ; `gh pr checks 6` : tous les contrôles verts à la tête `97d6038` |
| 8 | Docs | OK | `RADAR.md`, `BOT.md`, `DEPLOY.md`, `ENV.md`, `OPS-LOG.md`, `PROGRESS.md` à jour (statut et journal du tour 5 corrigé) |

---


# v1.1 : radar des nouveaux tokens et bot Telegram (final-reviewer, tour 5)

Relecture indépendante du 2026-11-29, branche `dev`, **commit `a05d2d2`** (arbre propre, identique à `origin/dev` et à la tête de la PR #6). Périmètre : `git diff origin/main..dev` (109 commits, 675 fichiers), dont les 5 commits `cc157b2..a05d2d2` postérieurs au tour 4. Le relecteur n'a modifié aucune ligne de code ; il n'a écrit que cette section. Exécutions lourdes faites en CI (Docker local indisponible).

## Corrections exigées (liste exacte)

1. **Course entre deux 403 admin : l'écran « Session admin expirée » est perdu** (ui-mobile-first ; nestjs-api seulement si la correction est faite côté serveur). Régression de la v1.1 : `c307cb3` ajoute `rj-admin-telegram-card` à l'écran Produit (`libs/web/feature-admin/src/lib/pages/product/product.page.ts`), qui lance donc **deux** requêtes admin en parallèle (`admin/product` et `admin/telegram`, `telegram-api.ts` l. 31). Après 30 min d'inactivité, `AdminGuard` (`libs/api/auth/src/lib/admin-security/admin.guard.ts` l. 81-85) répond `ADMIN_SESSION_EXPIRED` à la première **et remet les colonnes à null**, puis `ADMIN_2FA_REQUIRED` à la seconde. Côté front, `AdminSessionStore.lock()` (`libs/web/data-access/src/lib/admin/security/admin-session.store.ts` l. 145-169) écrase alors `lockReason` (`expired` → `required`) et, si la navigation n'est pas encore terminée, renavigue sans `motif=expiree`. L'admin voit « Confirme que c'est bien toi » au lieu de « Session admin expirée ». Preuve : run `pull_request` 46266035364 sur `a05d2d2`, job « e2e reste » rouge, `apps/web-e2e/src/admin.flow.spec.ts` l. 229 en échec aux 3 essais (reçu « Confirme que c'est bien toi ») ; même échec déjà vu au 1er essai du run 46188925717 (`6cf0bd4`) ; vert au run manuel 46268452366. Correction attendue : un verrou `expired` n'est pas rétrogradé en `required` par une réponse concurrente (et la navigation garde `motif=expiree`), test unitaire avec deux 403 concurrents (`EXPIRED` puis `2FA_REQUIRED`, dans les deux ordres d'arrivée). Critère : run `pull_request` de la PR #6 entièrement vert.
2. **Test instable `apps/web-e2e/src/watch.flow.spec.ts` l. 342** (« Alertes : badge de non-lues, filtres en bottom sheet ») (test-e2e pour le diagnostic, puis ui-mobile-first si le défaut est dans l'app). Échec au 1er essai, vert au 2e, dans 3 des 4 derniers runs e2e relus (46245968085, 46266035364, 46268452366) : le bouton du filtre affiche « Aucune alerte » au lieu de « Voir 1 alerte » au bout de 15 s. Une instabilité récurrente masque les régressions (la correction 1 en est l'exemple) : en trouver la cause (compteur du filtre calculé avant la fin du chargement, ou attente insuffisante du test) et la supprimer. Critère : deux runs e2e consécutifs sans « flaky » sur ce test.

## Points EN ATTENTE (compte manquant ou action de l'utilisateur) — à reprendre dans le corps de la PR

Inchangés depuis le tour 4 (tableau ci-dessous, section « tour 4 ») : bot Telegram réel (BotFather et secrets générés), bouton de la landing vers le bot, radar coupé en production (`RADAR_ENABLED=0`, activation par l'utilisateur ; confirmation écrite de RugCheck recommandée avant l'ouverture aux payants), `RUGCHECK_API_KEY` facultative, points EN ATTENTE de la v1.0 (Resend, B2, UptimeRobot, Sentry, Google après mise en ligne, secrets du VPS, mentions légales). Contrôle ACL/BullMQ de Redis 8.12 sur l'environnement dev déployé : à faire par l'utilisateur.

## Corrections du tour 4 : vérification

| Correction exigée au tour 4 | Statut | Preuve |
|---|---|---|
| 1. Scan de secrets rouge sur la PR #6 | OK | `f37913d` : rapport gitleaks JSON expurgé (`--redact=100`), seuls règle, fichier, ligne, commit et empreinte affichés (jamais Secret ni Match), même image épinglée ; run 46265806531 : 2 détections `generic-api-key` (`2108aad` `config.spec.ts:73`, `5b91304` `docs/REVIEW.md:9`), toutes deux factices (valeur de test d'une fonction de normalisation et sa citation dans ce rapport). `40e6cdd` : valeurs de test construites à l'exécution (`config.spec.ts`, `key-leak.spec.ts`, 30 tests verts relancés en local par le relecteur) ; `12c3c4e` : 2 empreintes ajoutées à `.gitleaksignore` (identiques à celles du rapport CI), citation reformulée. Run `pull_request` 46265931938 (`12c3c4e`) : plage `bff3eb1..`, 96 commits, « no leaks found » ; run 46266035364 (`a05d2d2`) : job gitleaks vert |
| 2. `PROGRESS.md` « À brancher » et « Statut » | OK | `5b91304`, `a05d2d2` : ligne « Radar v1.1 » (coupé par défaut, CGU lues le 2026-11-29, critère (a) de D3 rempli, confirmation écrite recommandée) ; « Statut » mentionne le refus du tour 4 et le tour 5 |

## Tableau point par point (v1.1, tour 5)

| # | Point | Statut | Preuve |
|---|---|---|---|
| 2.1 | `nx run-many -t lint typecheck test build` | OK | run 46266035364 (fusion `6cd5bee` de `a05d2d2` dans `main`) : « Successfully ran targets lint, typecheck, test, build for 52 projects » ; infra (shellcheck, actionlint, politique de déploiement) vert |
| 2.2 | e2e API, web, banc, responsive, axe | **KO** | run 46266035364 : api-e2e 12 suites / 100 tests verts, parcours, visuel, responsive-1 et -2, banc verts ; **« e2e reste » rouge** (correction 1) et 1 flaky (correction 2). Run manuel 46268452366 : 6 jobs verts, avec le même flaky |
| 2.3 | Lighthouse mobile ≥ 95 | OK | run 46266035364 : `/analyse` 99, `/analyse/<BONK>` 98, `/t/<BONK>` 100, `/radar` 98, landing `/`, `/tarifs`, `/guides/rug-pull-solana` 100 ; A11y/BP/SEO 100 |
| 2.4 | Images Docker | OK | run 46266035364, job images vert |
| 3 | Captures | OK | aucun changement d'interface depuis le tour 4 (`git diff cc157b2..dev -- apps libs` : 2 fichiers de test seulement) ; constats du tour 4 maintenus |
| 4 | Charte | OK | aucun `#hex`, `rgba(` ni `NNpx` ajouté depuis le tour 4 |
| 5.1 | Dernier audit soldé | OK | audits 12 et 13 soldés (tour 4) ; les 5 nouveaux commits (CI, tests, docs, `.gitleaksignore`) relus ligne à ligne par le relecteur : sans régression de sécurité |
| 5.2 | Secrets | OK | gitleaks vert sur la PR ; `git log -p origin/main..dev` + motifs Stripe, Resend, Telegram, AWS, Google, GitHub, PEM : 0 ; seul `.env.example` suivi, rien sous `.secrets/` |
| 6 bis | Juridique | OK | inchangé (aucune signature ni achat ; radar non vendu tant qu'il est coupé ; mention légale) |
| 6 ter | Admin | **KO** | 403 sans 2FA et audit inchangés et testés ; message d'expiration perdu par la course de la correction 1 |
| 7 | Nx / CI | **KO** | frontières et alias verts ; CI de la PR #6 rouge à la tête `a05d2d2` (correction 1) |
| 8 | Docs | OK | `RADAR.md`, `BOT.md`, `DEPLOY.md`, `ENV.md`, `OPS-LOG.md`, `PROGRESS.md` à jour |

---

# v1.1 : radar des nouveaux tokens et bot Telegram (final-reviewer, tour 4)

Relecture indépendante du 2026-11-29, branche `dev`, **commit `cc157b2`** (arbre propre, identique à `origin/dev`). Périmètre : `git diff origin/main..dev` (104 commits), dont les 31 commits `6cf0bd4..cc157b2` postérieurs au tour 3 (145 fichiers, +2037/−245). Le relecteur n'a modifié aucune ligne de code ; il n'a écrit que cette section. Exécutions lourdes faites en CI (Docker local indisponible).

## Corrections exigées (liste exacte)

1. **Scan de secrets rouge sur la PR #6** (security-reviewer pour qualifier, puis architect pour corriger). Le job « scan de secrets (gitleaks) » échoue sur **chaque run `pull_request`** depuis le 2026-11-29 (runs 46249712967, 46258150137, 46261449921, 46263996336 sur `cc157b2` : « leaks found: 1 », plage `bff3eb1..HEAD`). Origine localisée : run push 46248269848 (plage `d28b1ab..21d1275`, 10 commits, « leaks found: 1 »), échec jamais traité ; les runs push suivants sont verts uniquement parce qu'ils ne scannent que leur propre plage. Candidat le plus probable (relu par le relecteur, valeurs visiblement factices) : `2108aad`, `libs/api/solana/src/lib/config.spec.ts` l. 73 (clé RugCheck factice) ou `libs/api/solana/src/lib/key-leak.spec.ts` l. 57 (clé RugCheck factice). À faire : obtenir l'empreinte exacte (gitleaks `--redact` en CI, sans afficher la valeur), confirmer qu'il ne s'agit pas d'une vraie clé (sinon : révoquer chez FluxRPC et réécrire l'historique avec l'accord de l'utilisateur), puis ajouter l'empreinte `commit:fichier:règle:ligne` à `.gitleaksignore` (convention de `73394a1`) et générer ces valeurs à l'exécution (convention de `cb1422d`). Critère : job gitleaks vert sur un run `pull_request` de la PR #6. Une PR dont la CI est rouge ne peut pas être validée, et `PROGRESS.md` (« v1.1 VALIDÉE (tour 3) ») ne doit pas laisser croire le contraire.
2. **`docs/PROGRESS.md`, ligne « Radar v1.1 » de « À brancher » périmée** (orchestrateur). Elle dit encore « CGU RugCheck **non lues** (2026-11-28 : certificat expiré…) », alors que `docs/OPS-LOG.md` (« 2026-11-29 — CGU RugCheck (suite) ») et `docs/RADAR.md` §2 l. 67-69 consignent la lecture du 2026-11-29 et concluent que le critère de D3 est rempli. D3 exigeait la mise à jour de cette ligne. Mettre aussi à jour la ligne « Statut ».

## Points EN ATTENTE (compte manquant ou action de l'utilisateur) — à reprendre dans le corps de la PR

| Point | Simulation testée | Branchement documenté |
|---|---|---|
| Bot Telegram réel (BotFather, `TELEGRAM_BOT_TOKEN`, puis secrets générés) | mode fake : `apps/bot/src/app/app.spec.ts`, `apps/api-e2e/src/api/bot-fake.e2e.spec.ts` | `docs/BOT.md` §12, `docs/DEPLOY.md`, `docs/SECRETS-CHECKLIST.md` ; ACTION REQUISE en tête de `PROGRESS.md` |
| Landing : bouton vers le bot (si `TELEGRAM_BOT_USERNAME` au build) | `telegram-links.spec.ts` ; captures avec / sans bot | `docs/BOT.md`, `docs/DEPLOY.md` |
| Radar en production : **coupé par défaut** (`RADAR_ENABLED=0`) ; activation par l'utilisateur | `radar-disabled.e2e.spec.ts` (API 404 `RADAR_DISABLED`), `radar-disabled.flow.spec.ts` (web), `dist.spec.ts` et `pricing.spec.ts` (landing), `app-config.spec.ts`, `radar-flag.spec.ts` ; refus du déploiement si landing et API divergent (`d8248a2`, `62a3dce`, `infra/ci/test-deploy-policy.sh`) | `docs/RADAR.md` §2, `docs/DEPLOY.md` A17 (`RADAR_ENABLED=1` dans `infra/.env` + variable GitHub `RAIJIN_RADAR_ENABLED=1`). Le relecteur accepte la lecture du 2026-11-29 comme remplissant le critère (a) de D3 (aucune CGU propre à rugcheck.xyz ; CGU FluxRPC muettes sur l'usage commercial ; intégration « into your product » proposée) ; une confirmation écrite de RugCheck reste recommandée avant d'ouvrir le radar aux payants |
| `RUGCHECK_API_KEY` (facultative, FluxRPC) | vide = API publique ; `config.spec.ts`, `key-leak.spec.ts` (clé jamais journalisée) | `docs/SECRETS-CHECKLIST.md`, `docs/ENV.md`, `infra/vps-setup.sh` |
| Points EN ATTENTE de la v1.0 (Resend, B2, UptimeRobot, Sentry, Google après mise en ligne, secrets du VPS, mentions légales) | inchangés | section v1.0 ci-dessous |

## Décisions du 2026-11-29 : application

| Décision | Statut | Preuve |
|---|---|---|
| D1 #5 (actions) intégrée et testée | OK | PR #5 MERGED (`d28b1ab`) ; push 46244965651 vert ; e2e 46245968085, images 46246772864, Lighthouse 46247822395 verts |
| D1 #3 (Redis 8.12) + alignement CI | OK | `a693ba5`, `3a05af3` : `infra/docker-compose.yml` l. 120 et `.github/workflows/ci.yml` l. 190 et 517 sur `redis:8.12.0-alpine@sha256:5af80107…163483` ; digest vérifié (audit 13) ; images 46252048146 et 46262811876 vertes. Contrôle ACL/BullMQ sur l'environnement dev déployé : non attesté dans `PROGRESS.md` (à faire par l'utilisateur après déploiement, non bloquant : images et e2e verts avec Redis 8.12) |
| D1 #4 (Node 26) fermée | OK | PR #4 CLOSED ; alignement `node-version-file: .nvmrc` reporté (sans urgence) |
| D2 confirmation de liaison hors anti-spam | OK | `3ddf255`, `c7c32e2` : `libs/bot/feature/src/lib/conversation.ts` l. 85-98 (jeton valide sans `admit()`, jeton invalide compté ; plafond dédié de 10 appuis/min avant la recherche, audit 12 M3) ; tests `bot-private.spec.ts` (+105), `bot-state.spec.ts` ; `docs/BOT.md` §8 |
| D3 radar coupé en production, aucune promesse commerciale | OK (hors correction 2) | `app-config.ts` l. 876 (production : seul `1` ouvre) ; compose l. 292 et 461 `${RADAR_ENABLED:-0}`, dev `:-1` ; `pricing.ts` (`RADAR_OPEN`), `header-shortcuts.ts`, `radar-availability` ; captures relues : `landing-radar-coupe-tarifs-320` (aucune ligne Radar dans l'offre Pro ni le comparatif), `landing-radar-coupe-faq-1440` (aucune question radar), `radar-coupe-navigation-390` (aucun raccourci ni onglet Radar) |

## Tableau point par point (v1.1, tour 4)

| # | Point | Statut | Preuve |
|---|---|---|---|
| 2.1 | `nx run-many -t lint typecheck test build` | OK | run push 46263992366 sur `cc157b2` : « Successfully ran targets lint, typecheck, test, build for 52 projects » ; infra vert (SC2155 corrigé `cc157b2`) |
| 2.2 | e2e API, web, banc, responsive, axe | OK | run 46259397120 sur `a3ee4d6` (6 jobs verts) ; commits ultérieurs : docs et `infra/ci/*.sh` seulement ; run PR 46263996336 sur `cc157b2` : banc vert, autres jobs encore en cours au moment de la relecture |
| 2.3 | Lighthouse mobile ≥ 95 | OK | run 46260441060 sur `a3ee4d6` : `/analyse` 100, `/analyse/<BONK>` 99, `/t/<BONK>` 100, `/radar` 99, landing `/`, `/tarifs`, `/guides/rug-pull-solana` 100 ; A11y/BP/SEO 100 |
| 2.4 | Images Docker | OK | run 46262811876 sur `0e91176` |
| 3 | Captures | OK | 240 captures `docs/screenshots/v1.1`, variantes radar coupé/ouvert aux 5 largeurs (accueil carte Pro, tarifs, FAQ, CGU, CGU offres, navigation) ; aucune anomalie sur celles relues ; une seule action jaune par écran ; mention légale présente |
| 4 | Charte | OK | `git diff 6cf0bd4..dev -- apps libs` (hors PNG) : aucun `#hex`, `rgba(` ni `NNpx` ajouté |
| 5.1 | Dernier audit soldé | OK | audit 12 (M1-M3 corrigés `d8248a2`, `c7c32e2`) ; audit 13 (mineur 1 `62a3dce`, mineur 2 vérifié) ; `62a3dce` et `cc157b2` relus ligne à ligne par le relecteur : sans régression |
| 5.2 | Secrets | **KO** | `git log -p origin/main..dev` + motifs Stripe, Resend, Telegram, AWS, Google, GitHub, PEM : 0 ; seul `.env.example` suivi ; **mais gitleaks rouge sur la PR (correction 1)** |
| 6 bis | Juridique | OK | aucune signature ni achat ; radar non vendu tant qu'il est coupé ; mention légale partout |
| 7 | Nx / CI | **KO** | frontières et alias inchangés et verts ; CI de la PR #6 rouge (correction 1) |
| 8 | Docs | **KO** | `RADAR.md` §2, `BOT.md` §8, `DEPLOY.md` A17, `ENV.md`, `OPS-LOG.md` à jour ; `PROGRESS.md` « À brancher » périmé (correction 2) |

---


## Décisions du 2026-11-29 (relecteur)

Décisions demandées par l'utilisateur (« vois avec le relecteur »), prises sur `dev` à `d6729b6`, en lecture seule. Sources : `gh pr view/diff 3 4 5`, `.github/dependabot.yml`, `.github/workflows/ci.yml`, `.nvmrc`, `package.json`, `libs/bot/feature/src/lib/{commands,conversation}.ts`, `libs/bot/data-access/src/lib/state/bot-state.ts`, `docs/BOT.md` §6 et §8, `docs/RADAR.md` §2, `docs/OPS-LOG.md` (2026-11-28), `libs/api/core/src/lib/config/app-config.ts`, `apps/landing/src/lib/pricing.ts`, `apps/landing/src/pages/tarifs.astro`. Le VERDICT ci-dessus (tour 3) n'est pas modifié. Les décisions D2 et D3 demandent du code : elles devront passer par test-e2e et security-reviewer avant la PR `dev → main`.

### D1 — PR Dependabot (#3, #4, #5)

Constat : les trois PR ciblent `dev`. `ci.yml` ne se déclenche que sur `push` vers `dev`/`main`, sur `pull_request` vers `main` et sur `workflow_dispatch` : aucune n'a de statut CI (`statusCheckRollup` vide). Le seul moyen de les tester est donc de les intégrer à `dev` (le push lance la CI, puis le déploiement de l'environnement dev si elle est verte). Une PR Dependabot ne se fusionne pas depuis GitHub (fusion de PR interdite par CLAUDE.md) : l'orchestrateur intègre la branche en local dans `dev`, pousse `dev`, et GitHub ferme la PR comme fusionnée. Une PR par push, pour savoir laquelle casse.

| PR | Décision | Motif |
|---|---|---|
| **#5** actions (checkout v7, setup-node v7, pnpm/action-setup v6, cache v6, upload-artifact v7, download-artifact v8, nx-set-shas v5 ; `ci.yml` et `deploy.yml`) | **Intégrer à `dev` en premier, puis suivre la CI** | Le push vers `dev` exécute précisément les workflows modifiés : c'est le test. Toutes les actions restent épinglées par SHA. Points à surveiller dans le run : `pnpm/action-setup` v6 avec `packageManager: pnpm@11.6.0`, fusion des blobs Playwright (upload v7 et download v8 montent ensemble), cache Nx v6. Les jobs non « affectés » par le commit (e2e, Lighthouse, images) doivent être lancés à la main : `gh workflow run ci.yml --ref dev -f suite=e2e`, puis `-f suite=lighthouse`, puis `-f suite=images`. Le job de déploiement dev (`deploy.yml`) doit aussi passer. Si un run échoue : `git revert` du commit d'intégration sur `dev`, jamais de force push. |
| **#3** Redis 8.10.3 → 8.12.0-alpine (`infra/docker-compose.yml`) | **Intégrer à `dev` après #5, avec une correction** | C'est une mineure, épinglée par digest. Mais la PR ne change que la compose : les services `redis` de `ci.yml` (lignes 190 et 510) restent en 8.10.3. La CI testerait donc l'ancienne version. Avant de pousser, il faut aligner ces deux images sur le même `8.12.0-alpine@sha256:5af80107…` (commit séparé, agent **architect**). Ensuite : CI verte, `-f suite=images` (les conteneurs `raijin-redis` et `raijin-dev-redis` démarrent), et un contrôle sur l'environnement dev déployé que les restrictions ACL décrites dans la compose (`SCRIPT FLUSH|KILL`, `FUNCTION`) et les files BullMQ fonctionnent toujours (alertes, radar, anti-spam du bot). |
| **#4** Node 24.14.0 → 26.13.1 (`infra/docker/Dockerfile`) | **Fermer** (`gh pr close 4 --comment "…"`) | Cette PR a été ouverte le 2026-11-28 à 10:43 UTC, avant la règle `ignore` des majeures de `node` (`c8f3585`, 19:54 UTC) : la configuration actuelle ne la proposerait plus. Elle ne change que l'image de prod : `.nvmrc` resterait à 24.14.0, `engines` à `>=22.23.4` et la CI à `node-version: 22`. On testerait une version et on en déploierait une autre. Node 26 est LTS depuis octobre 2026 et Node 24 est maintenu jusqu'en avril 2028 : rien ne presse. La migration vers Node 26 se fera plus tard, dans une tâche à part (architect) : `.nvmrc`, `engines`, `node-version` de la CI, les 5 `FROM` du Dockerfile, compatibilité de Prisma, Angular, Nest et Astro. Constat annexe pour cette tâche : la CI tourne en Node 22 alors que la prod tourne en Node 24. Il faut aligner `node-version` sur `.nvmrc` (`node-version-file: .nvmrc`), sans urgence. |

### D2 — Anti-spam du bot et bouton « Confirmer la liaison »

Décision : **un appui sur un jeton de confirmation valide (« Confirmer » ou « Annuler ») ne compte plus dans le quota de 5 demandes par minute et n'est plus bloqué par le silence de 10 min. Un appui avec un jeton inconnu, expiré ou déjà utilisé continue de compter, et peut toujours déclencher le silence.** Agent : **telegram-bot**.

Motifs :
- **Force brute** : le jeton `l:<jeton>` du bouton est à usage unique, aléatoire, lié au `telegramUserId` et au `chatId`, et valable 5 min (`takeLinkConfirmation`). Le deviner n'a pas de sens. La surface d'attaque réelle, c'est le code de liaison (192 bits). Il est déjà soumis à `admit()` au moment du `/start link_<code>` (aperçu), puis au garde-fou de l'API (`BOT_AUTH_FAILURES_PER_MINUTE`, `botThrottleSubject`). Retirer la confirmation valide du quota n'ouvre donc aucune piste de force brute.
- **Abus** : chaque `/start link_<code>` compté produit au plus un jeton, et chaque jeton au plus un appel `POST internal/bot/links`. La confirmation est donc déjà payée par le `/start` qui l'a créée : la compter de nouveau sanctionne l'utilisateur deux fois. Les appuis en rafale sur des jetons invalides restent comptés, ce qui garde la protection contre l'inondation de `callback_query`.
- **Expérience** : aujourd'hui, un utilisateur qui touche le lien profond plusieurs fois (cas courant : le lien ne s'ouvre pas du premier coup), puis appuie sur « Confirmer », peut tomber au-delà de 5 demandes. Il est alors ignoré sans aucune réponse, pendant 10 min, alors que le jeton expire au bout de 5 min. La liaison échoue sans un mot et il faut regénérer un code dans l'app. C'est précisément le geste qu'il ne faut pas faire échouer.
- **Mise en œuvre attendue** (`libs/bot/feature/src/lib/conversation.ts`, `linkCallback`) : appeler d'abord `takeLinkConfirmation`. Si le jeton est valide, traiter sans `admit()`. S'il est invalide ou expiré, appeler `admit()` puis répondre `link.confirm_expired` seulement si l'utilisateur est admis (sinon `answer()` vide, comme aujourd'hui). Tests unitaires : un utilisateur réduit au silence confirme quand même un jeton valide ; 6 appuis sur un jeton invalide déclenchent le silence ; le jeton reste à usage unique. Mettre à jour `docs/BOT.md` §8 (« y compris `/start link_<code>` (avant l'aperçu) » ; retirer « et "Confirmer" », préciser la règle ci-dessus).

### D3 — CGU de RugCheck et activation du radar en production

Décision : **option (c), en lançant (a) et (b) tout de suite, en parallèle. Le radar reste coupé en production tant que l'une des deux conditions ci-dessous n'est pas remplie et consignée.** L'attribution et le lien ne remplacent pas un droit d'usage. Or le radar est une fonction **payante** (Pro et essai), construite surtout à partir des rapports RugCheck, et l'éditeur n'a ni autorisé ni interdit cet usage (docs/OPS-LOG.md, 2026-11-28 : « non précisé »).

Constat qui rend la décision nécessaire : aujourd'hui, le radar **s'active seul en production**. `RADAR_ENABLED` est vide dans `.env.example`, et `parseBoolean(e.RADAR_ENABLED, e.NODE_ENV !== 'test')` (`app-config.ts:870`) donne `true` dès que `NODE_ENV=production`. La ligne « Radar des nouveaux tokens (informatif) » est aussi vendue dans l'offre Pro (`tarifs.astro:32`, `pricing.ts` `RADAR_PRO_LINE`, `billing-texts.ts`).

À faire **avant de fusionner `dev → main`** :
1. **nestjs-api** : en production, le radar est coupé par défaut. `RADAR_ENABLED` n'est vrai que s'il vaut explicitement `1` (en dev et en test, la valeur par défaut actuelle reste). Test de `app-config.spec.ts` à ajouter. Mettre à jour `docs/ENV.md`, le commentaire de `.env.example` (`RADAR_ENABLED=0` en prod, `1` pour l'environnement dev), `docs/RADAR.md` §2 et `docs/DEPLOY.md`.
2. **architect** (découpage), puis **ui-mobile-first** et **seo-astro** : tant que le radar est coupé, il n'est pas promis aux payants. Aucune ligne « Radar » dans `/tarifs`, la FAQ `radar`, l'écran Abonnement ni le raccourci d'en-tête ; aucun écran `/radar` vide présenté comme une fonction. Le pilotage passe par un drapeau unique, côté API (`entitlements.radar` effectif = plan ET radar actif) et côté landing (variable de build). Pas de doublon codé en dur.
3. **test-e2e** puis **security-reviewer** sur ces changements.

À faire **par l'utilisateur, dès maintenant** :
- (b) Écrire à RugCheck pour demander une autorisation écrite d'usage de l'API publique dans une offre payante, avec attribution. La demande doit couvrir **les deux usages** : le radar, mais aussi le rapport RugCheck utilisé comme source dans l'analyse à la demande (`facts-collector`). Préciser le volume (6 requêtes/min au plus pour le radar).
- (a) Relancer la lecture de `https://rugcheck.xyz/terms` quand le certificat sera renouvelé (ops-chrome, lecture seule, résultat dans `docs/OPS-LOG.md`).

Condition d'activation en production (`RADAR_ENABLED=1`, posé par l'utilisateur dans le `.env` du VPS) : **soit** une autorisation écrite de RugCheck, **soit** des CGU lues qui n'interdisent ni l'usage commercial ni l'affichage des données dérivées à des utilisateurs payants. Dans les deux cas : consigner la date, la source et les clauses pertinentes dans `docs/OPS-LOG.md`, mettre à jour `docs/RADAR.md` §2 et la ligne « Radar v1.1 » de « À brancher » dans `docs/PROGRESS.md`, puis réactiver les mentions commerciales. Si les CGU interdisent cet usage, ou si RugCheck refuse : le radar reste coupé. Il faudra alors le reconstruire sur une autre source (Helius, déjà sous contrat), ce qui relèvera de la v1.2 (solana-data). Le bot et le reste de la v1.1 ne dépendent pas de cette décision.

# v1.1 : radar des nouveaux tokens et bot Telegram (final-reviewer, tour 3)

Relecture indépendante du 2026-11-28, branche `dev`, **commit `6cf0bd4`** (arbre propre, identique à `origin/dev`). Périmètre : `git diff origin/main..dev` (596 fichiers), dont les 11 commits `0ebee77..6cf0bd4` postérieurs au tour 2 (48 fichiers, +361/−113). Cahier des charges : `PROMPT.md`, `docs/prompts/telegram-bot.md`, `docs/RADAR.md`. Le relecteur n'a modifié aucune ligne de code ; il n'a écrit que cette section. Exécutions lourdes faites en CI (machine locale à court de mémoire), toutes sur le HEAD `6cf0bd4`.

## Corrections exigées

Aucune.

## Points EN ATTENTE (compte manquant ou action de l'utilisateur) — à reprendre dans le corps de la PR

| Point | Simulation testée | Branchement documenté |
|---|---|---|
| Bot Telegram réel (BotFather `RaijinShieldBot` + bot de dev, `TELEGRAM_BOT_TOKEN`, puis secrets générés : `TELEGRAM_WEBHOOK_SECRET`, `BOT_SERVICE_TOKEN`, `BOT_LOG_SALT`, `REDIS_BOT_PASSWORD`) | mode fake : `apps/bot/src/app/app.spec.ts`, `apps/api-e2e/src/api/bot-fake.e2e.spec.ts` (api-e2e 11 suites / 97 tests, run 46188925717 sur `6cf0bd4`) ; transport désactivé sans token | `docs/BOT.md` §12, `docs/DEPLOY.md`, `docs/SECRETS-CHECKLIST.md` ; 4 étapes BotFather en tête de `PROGRESS.md` (ACTION REQUISE) |
| Landing : bouton vers le bot (si `TELEGRAM_BOT_USERNAME` au build) | `apps/landing/src/lib/telegram-links.spec.ts` ; captures « avec bot » / « sans bot » | `docs/BOT.md`, `docs/DEPLOY.md` |
| CGU RugCheck pour l'usage payant du radar (rugcheck.xyz au certificat expiré le 2026-11-28 ; décision ou autorisation écrite à obtenir par l'utilisateur) | attribution « Données RugCheck » + lien par token (`format.spec.ts`, `radar.page.spec.ts`, `radar.flow.spec.ts`) ; coupe-circuit `RADAR_ENABLED` | `docs/RADAR.md` §2 (désormais à jour), `docs/OPS-LOG.md` 2026-11-28, ligne « Radar v1.1 » de « À brancher » |
| Points EN ATTENTE de la v1.0 (Resend, B2, UptimeRobot, Sentry, Google après mise en ligne, secrets du VPS, mentions légales) | inchangés | section v1.0 ci-dessous |

## Corrections du tour 2 : vérification

| Correction exigée au tour 2 | Statut | Preuve |
|---|---|---|
| 1. Audit du lot `d0e8170..46df0a9` consigné | OK | Audit 10 (`PROGRESS.md` l. 540) : 0 critique, 0 important, 3 mineurs ; corrigés `29e027a` (M1 `update_id` libéré seulement sans effet de bord, M2 masque `g•••@` de longueur fixe, domaine en clair pour les seuls fournisseurs publics) et `c8f3585` (M3 : ignore Dependabot limité à `postgres`/`node` ; `pnpm audit --prod --audit-level=high` dans `.github/workflows/ci.yml` l. 64). Audit 11 sur `46df0a9..696d4ac` (l. 542) : 0 critique, 0 important, 3 mineurs, corrigés `b92bf62`. Ce dernier commit (8 fichiers, +35/−5 : domaine borné à 255 unités et points finaux retirés par boucle linéaire dans `maskBotEmail`, ligne « Ce n'est pas ton adresse ? Appuie sur Annuler. », commentaire de portée de `releaseUpdate`) n'a pas de réaudit : conformément à `CLAUDE.md` §4 (seuls les points critiques et importants sont réaudités), le relecteur l'a relu lui-même ligne à ligne : aucune régression, tests ajoutés (`bot.spec.ts` sur 10 000 points, `i18n.spec.ts`, `bot-private.spec.ts`) |
| 2. « Connect Telegram » → « Connecter Telegram », captures refaites | OK | `469291a` (`apps/landing/src/components/TelegramBot.astro` l. 60), `70897be` (`docs/BOT.md` l. 88, `docs/ENV.md` l. 376, `libs/api/core/src/lib/config/app-config.ts` l. 233) ; `git grep "Connect Telegram"` ne renvoie plus que le cahier des charges d'origine `docs/prompts/telegram-bot.md` l. 48 (entrée, non modifiable). `696d4ac` : 23 captures `landing-*-telegram-*` refaites ; les 2 non modifiées (`landing-faq-ancre-telegram-avec-bot-320`, `…-sans-bot-390`) cadrent le haut de section, sans le libellé (vérifié visuellement) |
| 3. `docs/RADAR.md` §2 | OK | `70897be` : CGU RugCheck « vérifiées par ops-chrome le 2026-11-28 », conclusion « non précisé », renvoi vers `OPS-LOG.md` et « À brancher », attribution `3298054`/`0fe4137`, coupe-circuit |

## Tableau point par point (v1.1, tour 3)

| # | Point | Statut | Preuve |
|---|---|---|---|
| R.1-R.4 | Radar (ordre par découverte, Pro/essai seulement, sans Helius, vocabulaire interdit, mention légale, attribution RugCheck) | OK | aucun changement de code radar depuis le tour 2 ; `radar.flow.spec.ts` vert dans run 46188925717 |
| B.1-B.9 | Bot (commandes, légendes, groupes, liaison avec confirmation et « Annuler », alertes, architecture, sécurité, mesures, compose) | OK | changements `29e027a`/`b92bf62` couverts : `create-bot.spec.ts` (+74 lignes : `update_id` gardé après effet de bord), `bot-private.spec.ts` (boutons Confirm/Cancel, liaison forcée annulée sans effet), `bot.spec.ts` (masque fixe), `i18n.spec.ts` ; api-e2e `bot-fake` vert |
| 2.1 | `nx run-many -t lint typecheck test build` | OK | CI push `6cf0bd4` (run 46188825563) : `nx affected` depuis `bff3eb1` (dans `main`) → « Successfully ran targets lint, typecheck, test, build for 52 projects and 3 tasks » ; infra et gitleaks verts |
| 2.2 | e2e API, web, banc, responsive, axe | OK | run 46188925717 sur `6cf0bd4` : api-e2e 11 suites / 97 tests, visuel 236, reste 242 (+2 instables passés au 2e essai, hors v1.1 : `admin.flow.spec.ts:72` inactivité 30 min, `watch.flow.spec.ts:207` push en service worker), parcours 43, responsive 425 + 424, banc 79 |
| 2.3 | Lighthouse mobile ≥ 95 | OK | run 46189901747 sur `6cf0bd4` : `/analyse` 100, `/analyse/<BONK>` 99, `/t/<BONK>` 100, `/radar` 97, landing `/`, `/tarifs`, `/guides/rug-pull-solana` 100 ; Access./BP/SEO 100 partout |
| 2.4 | Images Docker | OK | run 46172939938 (`f564894`) vert ; `git diff f564894..dev` sur `infra/`, Dockerfiles, `project.json` d'api/bot, `pnpm-lock.yaml`, `package.json` : vide ; build des apps vert dans 46188825563 |
| 3 | Captures et élégance | OK | relues : `landing-faq-telegram-avec-bot-320`, `landing-faq-ancre-telegram-avec-bot-320`, `landing-faq-telegram-sans-bot-1440`, `landing-accueil-telegram-avec-bot-320`. Libellé « Connecter Telegram » correct ; bouton jaune « Ouvrir le bot dans Telegram » désormais sur une ligne à 320 px (remarque du tour 2 soldée) ; une seule action jaune ; mention « pas un conseil en investissement » ; variante sans bot : « Le bot Telegram sera bientôt disponible. » sans bouton |
| 4 | Charte | OK | `git diff 46df0a9..dev` sur `apps/`, `libs/` (hors PNG) : aucun `#hex`, `rgba(` ni `NNpx` ajouté hors commentaire ; classes de tokens uniquement (`bg-thunder`, `text-on-thunder`, `min-h-12`) |
| 5.1 | Dernier audit soldé | OK | voir correction 1 |
| 5.2 | Secrets | OK | `git log -p origin/main..dev` + motifs Stripe (`sk_`/`rk_` live/test, `whsec_`), Resend `re_`, token Telegram `NNN:AA…`, AWS, Google, GitHub, PEM : 0 résultat ; seul `.env.example` suivi, rien sous `.secrets/` ; gitleaks vert (46188825563) |
| 6 bis | Juridique | OK / EN ATTENTE | aucune signature ni achat ; mention légale sur radar, bot et landing ; CGU RugCheck en attente (tableau ci-dessus) |
| 7 | Nx | OK | aucune modification de frontières ni de tags depuis le tour 2 ; imports `@raijin/…` |
| 8 | Docs | OK | `RADAR.md` §2, `BOT.md` (portée de `releaseUpdate`, libellé), `ENV.md`, `PROGRESS.md` (audits 10 et 11, ACTION REQUISE BotFather, lignes « Bot Telegram » et « Radar v1.1 ») à jour |

---


# v1.1 : radar des nouveaux tokens et bot Telegram (final-reviewer, tour 2)

Relecture indépendante du 2026-11-28, branche `dev`, **commit `46df0a9`** (arbre propre, identique à `origin/dev`). Périmètre : `git diff origin/main..dev` (595 fichiers), dont les 21 commits `1120cbd..46df0a9` postérieurs au tour 1. Cahier des charges : `PROMPT.md`, `docs/prompts/telegram-bot.md`, `docs/RADAR.md`. Le relecteur n'a modifié aucune ligne de code ; il n'a écrit que cette section.

## Corrections exigées (liste exacte)

1. **Audit de sécurité du lot `d0e8170..46df0a9` à faire et à consigner** (security-reviewer, puis orchestrateur dans `PROGRESS.md`). L'audit 9 porte sur `4709e29..68f0da2` ; ses correctifs n'ont pas été réaudités, alors que `5fde64d` (16 fichiers, bot) change du code sensible : libération de l'`update_id` dans `dedupeMiddleware` **et** dans `onError` (`libs/bot/feature/src/lib/create-bot.ts`), avec un risque de double traitement (quota d'analyses consommé deux fois, double réponse) si Telegram renvoie une mise à jour déjà partiellement traitée ; nouveau masquage `maskBotEmail` (`libs/shared/contracts/src/lib/bot/internal.ts`) qui révèle désormais la dernière lettre, la **longueur exacte** de la partie locale et le domaine complet, à quiconque ouvre un `link_<code>` ; anti-spam avant l'aperçu ; purge du cache `acct:`. S'y ajoutent `3298054` et `0fe4137` (lien sortant RugCheck), `45ca094` (nettoyage Redis des tests). Même règle qu'aux tours 5 à 7 de la v1.0 et au tour 1 de la v1.1 : tout lot livré a un audit consigné.
2. **Libellé faux sur la landing** (seo-astro) : `apps/landing/src/components/TelegramBot.astro` l. 58 (visible sur `/faq#telegram`, captures `landing-faq-*-telegram-*`) dit « choisis « Connect Telegram » », alors que le bouton de l'app s'appelle **« Connecter Telegram »** (`libs/web/feature-compte/src/lib/account/telegram-settings.ts` l. 120). Aligner le texte, refaire les captures `landing-faq-telegram-*` et `landing-faq-ancre-telegram-*` aux 5 largeurs. Même libellé anglais à corriger dans `docs/BOT.md` l. 88, `docs/ENV.md` l. 376 et le commentaire de `libs/api/core/src/lib/config/app-config.ts` l. 233 (architect / nestjs-api).
3. **`docs/RADAR.md` §2 périmé** (solana-data) : l. 64-65 « CGU RugCheck : page en SPA non lisible sans navigateur → vérification par ops-chrome (tâche R9, lecture seule) ». La vérification a eu lieu (`c30635f`, `docs/OPS-LOG.md` 2026-11-28 : « non précisé », certificat expiré, aucune condition dans la spec de l'API) et l'attribution a été ajoutée (`3298054`) : le document de référence du radar doit le dire et renvoyer vers `OPS-LOG.md` et la ligne « Radar v1.1 » de « À brancher ».

## Points EN ATTENTE (compte manquant ou action de l'utilisateur)

| Point | Simulation testée | Branchement documenté |
|---|---|---|
| Bot Telegram réel (BotFather, `TELEGRAM_BOT_TOKEN`, secrets générés au déploiement) | mode fake : `apps/bot/src/app/app.spec.ts`, `apps/api-e2e/src/api/bot-fake.e2e.spec.ts` (api-e2e 11 suites / 97 tests, run 46180746190) ; transport désactivé sans token | `docs/BOT.md` §12, `docs/DEPLOY.md`, `docs/SECRETS-CHECKLIST.md` ; 4 étapes BotFather désormais en tête de `PROGRESS.md` (ACTION REQUISE) |
| Landing : bouton vers le bot (si `TELEGRAM_BOT_USERNAME` au build) | `apps/landing/src/lib/telegram-links.spec.ts` ; captures « avec bot » / « sans bot » | `docs/BOT.md`, `docs/DEPLOY.md` |
| CGU RugCheck pour l'usage payant du radar (site `rugcheck.xyz` au certificat expiré le jour de la vérification ; décision ou autorisation écrite à obtenir par l'utilisateur) | attribution « Données RugCheck » + lien par token (`format.spec.ts`, `radar.page.spec.ts`, `radar.flow.spec.ts`) ; coupe-circuit `RADAR_ENABLED` | `docs/OPS-LOG.md` 2026-11-28, ligne « Radar v1.1 » de « À brancher » (à reporter dans `RADAR.md`, point 3) |
| Points EN ATTENTE de la v1.0 (Resend, B2, UptimeRobot, Sentry, Google après mise en ligne, secrets du VPS, mentions légales) | inchangés | section v1.0 ci-dessous |

## Corrections du tour 1 : vérification

| Correction exigée au tour 1 | Statut | Preuve |
|---|---|---|
| 1. Réaudit des correctifs de l'audit 8 | OK pour le lot visé, mais nouveau lot non audité (point 1 ci-dessus) | Audit 9 consigné (`PROGRESS.md` l. 535 : 0 critique, 0 important, 5 mineurs) ; mineurs 1-4 corrigés `5fde64d`, mineur 5 `45ca094` |
| 2. README racine | OK | `df31b42` : bot et radar dans la présentation (l. 6-7), `apps/bot`, `libs/bot/*`, `libs/api/{bot,radar}`, `feature-radar` dans l'arborescence, section « Bot Telegram en local (mode fake) » l. 90-112, liens `docs/BOT.md` et `docs/RADAR.md` l. 148-149 |
| 3. CGU RugCheck | EN ATTENTE (action utilisateur) | `c30635f` (OPS-LOG détaillé, lecture seule, aucune CGU acceptée), attribution `3298054`, ligne « À brancher » ; `RADAR.md` non mis à jour (point 3) |
| 4. `PROGRESS.md` | OK | ACTION REQUISE : 4 étapes BotFather (`/newbot`, token dans `.env.prod`, `/setuserpic` `mark-512.png`, « bot créé ») ; lignes « Bot Telegram » et « Radar v1.1 » à jour ; « Docker local bloqué » barré |
| 5. Captures (admin Telegram, landing, `/radar` dans la coque) | OK | `15428db` + `captures-v1-1.spec.ts` : `admin-produit-telegram-*`, `landing-accueil-telegram-avec-bot-*`, `landing-accueil-bloc-telegram-avec-bot-*`, `landing-faq-telegram-{avec,sans}-bot-*`, `landing-faq-ancre-telegram-{avec,sans}-bot-*`, `radar-coque-{liste,vide,gratuit,visiteur}-*`, chacune en 320/390/768/1024/1440 |
| 6. `/scan` sur la landing | OK | `97bade1` : « analyse ponctuelle d'un token … verdict, raisons principales » ; `/watch` = suivi |
| 7. `docs/UI-STATES.md` | OK | `80848f6` : lignes `/radar` et carte Telegram (l. 32-33) et section « v1.1 : radar et Telegram » (l. 40 et suivantes) |

## Tableau point par point (v1.1, tour 2)

| # | Point | Statut | Preuve |
|---|---|---|---|
| R.1-R.4 | Radar : ordre par découverte, Pro/essai seulement, sans Helius, vocabulaire interdit et mention légale | OK | inchangés depuis le tour 1 sauf l'attribution RugCheck ; lien reconstruit côté front depuis le mint validé (`rugcheckTokenUrl`, `mintAddressSchema`, `encodeURIComponent`, `noopener noreferrer`) ; e2e `radar.flow.spec.ts` (+79 lignes) vert |
| B.1-B.9 | Bot : commandes, légendes, groupes, liaison, alertes, architecture, sécurité, mesures, compose | OK (code et tests) | `bot-private.spec.ts` (+74 lignes : update libéré, cache retiré, anti-spam de l'aperçu), `bot-state.spec.ts`, `bot.spec.ts` (masquage) ; carte admin capturée (`admin-produit-telegram-*`) |
| 2.1 | `nx run-many -t lint typecheck test build` | OK | CI push `f8c1406` (run 46179362504) : lint · typecheck · test · build (affected), infra, gitleaks verts ; run du push `46df0a9` (46181707671) entièrement vert. Relance locale par le relecteur (`nx affected -t lint typecheck test --base=1120cbd --skip-nx-cache`, Node 24.14) arrêtée par le délai de 15 min sans conclusion (charge 22 sur 8 cœurs) : la CI fait foi |
| 2.2 | e2e API, web, banc, responsive, axe | OK | run 46180746190 sur `f8c1406` (dernier commit de code) : api-e2e 11 suites / 97 tests, web visuel 236, reste 243 (+1 instable `watch.flow.spec.ts:342`, hors v1.1, déjà signalé), parcours 43, responsive 425 + 424, banc 79 ; `captures-v1-1.spec.ts` exécuté |
| 2.3 | Lighthouse mobile ≥ 95 | OK | run 46169045802 (`8848d47`, attribution RugCheck incluse ; seul `0fe4137`, attribut sr-only, a changé depuis côté web) : `/radar` 98, `/t` 100, `/analyse` 100, `/analyse/<mint>` 99 |
| 2.4 | Images Docker | OK | run 46172939938 (`f564894`, Postgres 17.12) vert ; Postgres 19 entièrement annulé (`aab3af1`) : `git grep "postgres:1[0-9]"` ne montre que 17.12 épinglé par digest (compose, CI, scripts) ; Dependabot ignore les majeures d'images (`2aa1146`) |
| 3 | Captures relues et élégance | KO (point 2) | relues : `radar-coque-liste-320/390/1440`, `radar-coque-gratuit-768`, `admin-produit-telegram-320/1440`, `landing-accueil-telegram-avec-bot-390`, `landing-accueil-bloc-telegram-avec-bot-320`, `landing-faq-ancre-telegram-sans-bot-1440`. Rendu propre : grille 1/3 colonnes, entrée « Radar · Pro » dans la barre latérale, icône radar active dans l'en-tête mobile, 4 onglets en bas, une seule action jaune (« Voir l'offre Pro », « Ouvrir le bot dans Telegram »), verdicts icône + mot, « Non vérifié · Source indisponible », Rai dans l'accroche seulement, carte admin en 2 colonnes à 320 px. Défaut de contenu : « Connect Telegram » sur `/faq#telegram`. Remarque non bloquante : à 320 px le bouton jaune « Ouvrir le bot dans Telegram » passe sur 2 lignes, serré verticalement |
| 4 | Charte | OK | `git diff 1120cbd..dev` sur `libs/web`, `apps/web/src`, `apps/landing/src` : aucun `#hex`, `NNpx`, `rgba(` ni valeur arbitraire ajoutés |
| 5.1 | Dernier audit soldé | KO (point 1) | audit 9 soldé ; correctifs `5fde64d`, `3298054`, `45ca094`, `0fe4137` non réaudités |
| 5.2 | Secrets | OK | `git log -p origin/main..dev` + motifs clés Stripe (`sk_`/`rk_`/`whsec_`), Resend, token Telegram `NNN:AA…`, AWS, Google, GitHub, PEM : 0 ; seul `.env.example` suivi, rien sous `.secrets/` ; gitleaks vert (runs 46179362504, 46181707671) |
| 6 bis | Juridique | OK / EN ATTENTE | aucune signature, aucun achat, mention « pas un conseil en investissement » sur le radar, le bot et la landing ; CGU RugCheck en attente (tableau ci-dessus) |
| 7 | Nx | OK | aucune modification de frontières depuis le tour 1 ; imports `@raijin/…` (`mintAddressSchema` depuis `@raijin/shared-contracts`) |
| 8 | Docs | KO (points 2, 3) | README, PROGRESS, UI-STATES corrigés ; `RADAR.md` §2 périmé ; « Connect Telegram » dans `BOT.md` et `ENV.md` |

---


# v1.1 : radar des nouveaux tokens et bot Telegram (final-reviewer, tour 1)

Relecture indépendante du 2026-11-28, branche `dev`, **commit `1120cbd`** (arbre propre, identique à `origin/dev`). Périmètre : `git diff origin/main..dev` (43 commits, 525 fichiers). Cahier des charges : `PROMPT.md`, `docs/prompts/telegram-bot.md` (bot), décisions « Après la v1 » de `docs/PROGRESS.md` et `docs/RADAR.md` (radar). Le relecteur n'a modifié aucune ligne de code ; il n'a écrit que ce fichier.

## Corrections exigées (liste exacte)

1. **Réaudit de sécurité du lot `0e8cad2..dev` à faire et à consigner** (security-reviewer, puis orchestrateur dans `PROGRESS.md`). L'audit 8 porte sur `origin/main..0e8cad2` ; ses correctifs (`4709e29`, `bb37ca2`, `982a532`, `930bd75` : 36 fichiers, ≈ 1 300 lignes) ajoutent du code sensible jamais audité : confirmation de liaison par jeton de 22 caractères, `/forget`, purge des comptes Telegram non liés à 90 j, déduplication des `update_id`, export RGPD et suppression du compte Telegram, filtrage et déduplication des clics publics. Même règle qu'aux tours 5 à 7 de la v1.0 : tout lot livré doit avoir un audit consigné.
2. **README racine à jour** (architect) : aucune mention du bot ni du radar (`grep -ci "telegram|bot|radar" README.md` = 0). Manquent : le radar et le bot dans la présentation, `apps/bot`, `libs/bot/*`, `libs/api/radar`, `libs/api/bot`, `libs/web/feature-radar` dans l'arborescence, le lancement local du bot en mode fake, les liens vers `docs/RADAR.md` et `docs/BOT.md` dans le tableau de documentation.
3. **CGU RugCheck à vérifier** (ops-chrome, lecture seule, page publique : aucun compte requis), puis décision consignée. Le radar, réservé au Pro payant, repose sur les rapports RugCheck ; `docs/RADAR.md` §2 note « vérification par ops-chrome (tâche R9) », jamais faite, et le point ne figure pas dans « À brancher ». Si l'usage commercial n'est pas permis, le radar doit être adapté avant la mise en ligne.
4. **`docs/PROGRESS.md` à remettre d'aplomb** (orchestrateur) : (a) les 4 étapes BotFather du §9 de `docs/prompts/telegram-bot.md` (`/newbot` `RaijinShieldBot`, token dans `.env` seulement, `/setuserpic` avec `libs/brand/icons/mark-512.png`, « bot créé ») absentes de « ACTION REQUISE » ; (b) ligne « Bot Telegram » de « À brancher » périmée (« code et tests en mode fake à venir », « bloc à copier dans `.env.example` » alors que `.env.example` est généré depuis `tools/env/env-schema.mjs`, `3620d47`) ; (c) « Docker local bloqué … (captures admin, e2e radar/bot) » périmé ; (d) aucune ligne radar (CGU RugCheck, budget, coupe-circuit `RADAR_ENABLED`).
5. **Captures manquantes** (test-e2e, puis relecture des captures) : (a) la carte « Bot Telegram » de l'écran admin Produit (`libs/web/feature-admin/src/lib/pages/product/telegram-card.ts`, `c307cb3`) n'a aucune capture : les seules captures `admin-ecran-produit-*` datent de la v1.0 (`a75859f`, déjà dans `main`) ; (b) la section `/faq#telegram` et le bloc d'accueil de la landing (`TelegramBot.astro`, variantes avec et sans `TELEGRAM_BOT_USERNAME`) ; (c) `/radar` dans la coque de l'app (entrée « Radar · Pro » de la navigation, `apps/web/src/app/app.ts`) : les 125 captures `docs/screenshots/v1.1/` sont des captures d'éléments (`rj-radar-view`, `rj-telegram-settings`) sans la coque. Les 5 largeurs à chaque fois.
6. **Texte faux sur la landing** (seo-astro) : `apps/landing/src/components/TelegramBot.astro`, commande `/scan` décrite comme « suivi de l'adresse ou du lien d'un token » ; « suivi » désigne `/watch` dans tout le produit. Attendu : « analyse l'adresse ou le lien d'un token : verdict, … ».
7. **`docs/UI-STATES.md`** (ui-mobile-first) : aucun état du radar ni de la section Telegram du Compte (`grep -ci "radar|telegram"` = 0) alors que le README le présente comme « états de chaque écran » ; ajouter les états, ou un renvoi explicite vers `docs/RADAR.md` §9 et `docs/BOT.md`.

## Points EN ATTENTE (compte manquant ou action de l'utilisateur)

| Point | Simulation testée | Branchement documenté |
|---|---|---|
| Bot Telegram réel (compte BotFather, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_WEBHOOK_SECRET`, `BOT_SERVICE_TOKEN`, `BOT_LOG_SALT`, `REDIS_BOT_PASSWORD`) | mode fake : `apps/bot/src/app/app.spec.ts`, `bot-fake.e2e.spec.ts` (bot réel compilé contre l'API, run 46158917795 vert) ; transport désactivé sans token (`disabled.spec.ts`) | `docs/BOT.md` §12, `docs/DEPLOY.md` l. 527 et suivantes, `docs/SECRETS-CHECKLIST.md` l. 20 et 31-34 |
| Landing : bouton vers le bot (affiché seulement si `TELEGRAM_BOT_USERNAME` est fourni au build) | `apps/landing/src/lib/telegram-links.spec.ts` (deep link, UTM, `null` sans bot) | `docs/BOT.md`, `docs/DEPLOY.md` |
| Points EN ATTENTE de la v1.0 (Resend, B2, UptimeRobot, Sentry, Google après mise en ligne, secrets du VPS, mentions légales) | inchangés | voir la section v1.0 ci-dessous |

## Tableau point par point (v1.1)

| # | Point | Statut | Preuve |
|---|---|---|---|
| R.1 | Radar : liste informative triée par date de découverte, jamais par prix ou potentiel | OK | `libs/api/radar/src/lib/list`, contrat `radarListQuerySchema` sans tri ; `radar.e2e.spec.ts` l. 250 (ordre `discoveredAt` décroissant), l. 296 (`sort=price`, `orderBy=volume`, `verdict=top` refusés) |
| R.2 | Radar : Pro et essai seulement, aucune donnée au Gratuit ni au visiteur | OK | `radar.e2e.spec.ts` l. 196-224 (403 `RADAR_PLAN_REQUIRED`, e-mail non vérifié refusé même en Pro) ; captures `radar-gratuit-*`, `radar-visiteur-*`, `radar-essai-termine-*` relues : accroche sans aucune donnée |
| R.3 | Radar sans Helius ni RPC, verdict par le moteur inchangé, « Non vérifié » jamais deviné | OK | `libs/api/radar/src/lib/collector/solana-radar-collector.ts`, `libs/api/solana/src/lib/radar/radar-facts.ts` (seules des constantes de programme importées de `solana-rpc`) ; captures `radar-liste-*` (« Non vérifié · Contrôle en attente ») |
| R.4 | Vocabulaire interdit, mention « pas un conseil en investissement » | OK | `RADAR_FORBIDDEN_WORDS` + `expectNoForbiddenRadarWords` dans `radar.flow.spec.ts` (accroche, liste, filtre, chaque état) ; bandeau et pied relus sur les captures |
| B.1 | Bot : commandes `/start` (link_, ref_), `/scan`, adresse seule, `/watch` `/unwatch` `/watchlist`, `/alerts`, `/pro`, `/lang`, `/help`, `/autoscan`, `/unlink` (+ `/forget`) | OK | `libs/bot/feature/src/lib/commands.ts` l. 110-379 ; `bot-private.spec.ts` (47 tests), `bot-group.spec.ts` (18) |
| B.2 | Légende HTML échappée, 32 caractères, 3 raisons, emojis 🛡 ⚠️ ⛔ • seuls, avertissement | OK | `libs/bot/util` (`caption.spec.ts` 12, `hostile-text.spec.ts` 9, `content-policy.spec.ts`) ; `caption.disclaimer` fr/en |
| B.3 | Groupes : mode confidentialité, autoscan et lang réservés aux admins, anti-spam 10 min / 20 par heure / silence 10 min, accueil | OK | constantes `BOT_GROUP_DEDUPE_SECONDS`, `BOT_GROUP_ANALYSES_PER_HOUR`, `BOT_USER_MUTE_SECONDS` ; `bot-group.spec.ts` |
| B.4 | Liaison : code aléatoire à usage unique 10 min, confirmation, délier dans l'app ou `/unlink`, 5 analyses/jour non lié | OK | `libs/api/bot/src/lib/link`, `api-bot.spec.ts`, `bot.e2e.spec.ts` ; captures `telegram-compte-*` relues |
| B.5 | Alertes : Gratuit +10 min avec mention et bouton /pro, Pro/essai immédiates, file BullMQ, 429 `retry_after`, 403 → coupées | OK | `alert-worker.spec.ts` (15) ; `alert.delayed_notice` fr/en |
| B.6 | Architecture : `apps/bot` NestJS + grammY, HTTP seul vers `/api/v1/internal/bot/*`, jeton de service, refus Traefik et `X-Forwarded-*` | OK | `eslint.config.mjs` l. 27 (`scope:bot` → `scope:bot`, `scope:shared`) ; imports du bot : `@raijin/bot-*`, `@raijin/shared-*` seulement ; `infra/docker-compose.yml` l. 343 (`internal-deny`), `test-deploy-policy.sh` l. 125 ; `api-bot.spec.ts` l. 148 |
| B.7 | Sécurité : webhook sans secret → 401, jeton interne invalide → 401 | OK | `apps/bot/src/app/app.spec.ts` l. 83-87, `disabled.spec.ts` l. 41 ; `api-bot.spec.ts` l. 138-143 |
| B.8 | Mesures `bot_*` et carte admin « Telegram » | OK (code) / KO (capture, point 5a) | 7 événements dans `docs/ANALYTICS.md` ; `telegram-card.ts`, `pages.spec.ts` ; écran couvert par responsive et axe en CI, mais aucune capture à relire |
| B.9 | docker-compose `raijin-bot` : profil, `mem_limit` 256m, healthcheck, labels Traefik seulement, aucun port publié, rien sur MTC | OK | `infra/docker-compose.yml` (service `raijin-bot`), `infra/docker/Dockerfile` l. 255 (HEALTHCHECK) ; aucun `80:`/`443:` publié |
| 2.1 | `nx run-many -t lint typecheck test build` | OK | CI push `0e8cad2` (run 46147654312, fusion de toute la v1.1 dans `dev`, *affected* depuis l'ancienne tête de `dev` : couvre tous les projets touchés) vert, puis pushes `8cc5312`, `9dc92ab`, `68f0da2`, `1120cbd` verts (runs 46150364167, 46155815053, 46158066206, 46159715675). Run complet local lancé par le relecteur puis arrêté au bout de 25 min sans conclusion (machine saturée par d'autres projets, charge 21) : à relancer au tour 2 si la machine le permet |
| 2.2 | e2e API, web, banc, responsive, axe | OK | run 46158917795 sur `68f0da2` (le seul commit suivant ne touche que `PROGRESS.md`) : API 11 suites / 97 tests (dont `radar`, `bot`, `bot-fake`), web 202 + 424 + 425 + 236 + 79, banc 43 ; 2 instables passés au 2e essai, hors v1.1 (`landing.pages.spec.ts:368`, `watch.flow.spec.ts:342`) |
| 2.3 | Lighthouse mobile ≥ 95 | OK | run 46153444143 (`8cc5312`, seuls des fichiers d'e2e API ont changé depuis) : `/radar` 97, `/t` 100, `/analyse` 99, `/analyse/<mint>` 97, landing 100 ; Access./BP/SEO 100 |
| 2.4 | Images Docker | OK | run 46152533820 (`8cc5312`) vert |
| 3 | Captures relues et élégance | KO (point 5) | relues par le relecteur : `radar-liste-320/1440`, `radar-gratuit-390`, `radar-degrade-768`, `radar-visiteur-1024`, `telegram-compte-relie-390`, `telegram-compte-lien-320` : aucun défaut visuel (grilles 1/2/3 colonnes, cibles larges, une action jaune, verdicts icône + mot, Rai dans l'accroche seulement) ; manquent l'admin, la landing et la coque |
| 4 | Charte : aucune couleur ni taille en dur, une action jaune, verdicts icône + mot, Rai | OK | grep des `#hex`, `NNpx`, `rgba(` sur les 61 fichiers web et landing ajoutés ou modifiés : 0 ; `rjButton="primary"` unique par état (`radar-view.ts` l. 126-133) |
| 5.1 | Dernier audit soldé | KO (point 1) | audit 8 : 6 mineurs corrigés, correctifs non réaudités |
| 5.2 | Secrets | OK | `git log -p origin/main..dev` + motifs `sk_live/sk_test`, `whsec_`, `re_…`, token Telegram `NNN:AA…`, `AKIA`, clé privée : 0 ; un seul fichier `.env*` suivi (`.env.example`) ; gitleaks vert (run 46159715675) ; `pnpm audit --prod` : « No known vulnerabilities found » |
| 6 bis | Juridique | KO (point 3) | aucun bouton d'achat, aucune signature, mentions présentes ; CGU RugCheck non vérifiées |
| 7 | Nx : frontières, alias, apps fines, CI | OK | règle `scope:bot` ; `apps/bot/src/app` = transport (webhook, secret, santé) ; imports par alias `@raijin/…` ; aucun import relatif inter-projets |
| 8 | Docs | KO (points 2, 4, 7) | `docs/RADAR.md`, `docs/BOT.md`, `docs/ENV.md`, `docs/API.md`, `docs/DEPLOY.md` (bot), `docs/SECURITY.md` (bot), `docs/ANALYTICS.md`, `docs/SECRETS-CHECKLIST.md` à jour ; README, PROGRESS et UI-STATES non |

---

# v1.0 (tour 9, conservé)

Verdict v1.0 : VALIDÉ (PR #1 fusionnée, `bff3eb1`).

# Relecture finale : Raijin Shield (final-reviewer, tour 9)

Relecture indépendante du 2026-11-28, branche `dev`, **commit `82ff11c`** (arbre propre, identique à `origin/dev`). Cahier des charges : `PROMPT.md`. Le relecteur n'a modifié aucune ligne de code ; il n'a écrit que ce fichier.

Aucune correction exigée. Tous les points sont OK, sauf ceux listés ci-dessous, qui dépendent d'un compte externe non encore créé ou d'une action de mise en ligne de l'utilisateur (section « À brancher » de `docs/PROGRESS.md`).

## Points EN ATTENTE (compte manquant ou action de mise en ligne de l'utilisateur)

Ces points ne bloquent pas le verdict : la simulation existe, elle est testée et le branchement est documenté. **À reprendre dans le corps de la PR.**

| Point | Simulation testée | Branchement documenté |
|---|---|---|
| Resend : e-mail de test reçu, `RESEND_API_KEY`, `BENCH_RESEND_API_KEY` (compte non créé) | `SmtpMailer` vers Mailpit ; api-e2e 72/72 (run 46094650646) ; captures `docs/screenshots/phase-10/email-*` aux 5 largeurs | `docs/DEPLOY.md`, `docs/ENV.md`, `docs/SECRETS-CHECKLIST.md` l. 13 et 72 |
| B2, UptimeRobot, Sentry, profils sociaux (comptes non créés, phase 8 ter) | sauvegarde et restauration (`infra/ci/test-restore.sh`) ; Sentry désactivé sans DSN | `docs/DEPLOY.md`, `docs/COMPTES.md`, `SECRETS-CHECKLIST.md` l. 20 et 73 |
| Google : GA4 en temps réel, sitemap dans Search Console (après mise en ligne de la landing) | `landing.consent.spec.ts`, `libs/api/analytics` (données simulées, badge « Données simulées » à l'écran) | `docs/DEPLOY.md` partie B, `docs/OPS-LOG.md` |
| Secrets générés au déploiement (VPS) et secrets GitHub du déploiement continu (`SECRETS-CHECKLIST.md` l. 26-31, 43-46, 63-71) | valeurs factices en dev et en CI (`docs/ENV.md` : valeurs `changeme…factice`, refusées en production par `app-config.ts`) ; `infra/ci/fake-env.sh`, `test-vps-setup.sh` | `docs/SECRETS-CHECKLIST.md`, `docs/DEPLOY.md` C2-C5 |
| Pages légales : médiateur de la consommation et régime de TVA (décision de l'utilisateur) | composant `LegalTodo` | `docs/DEPLOY.md` |

## Correction du tour 8 : vérification

| Correction exigée au tour 8 | Statut | Preuve |
|---|---|---|
| 1. Tags Nx sur `web-e2e` | OK | `82ff11c` : `"tags": ["scope:web", "type:app"]` dans `apps/web-e2e/project.json`. Graphe Nx régénéré par le relecteur : **44 projets, 0 sans tag `scope:` + `type:`**. `web-e2e` n'importe que `@playwright/test`, `@axe-core/playwright`, `@nx/devkit`, `pg` et des modules `node:` (règle `scope:web → scope:web, scope:shared`, `eslint.config.mjs` l. 14). **Relancé par le relecteur** (Node 24.14 de `.nvmrc`) : `nx run-many -t lint typecheck -p web-e2e --skip-nx-cache` vert (0 erreur, 14 avertissements Playwright). Le reste du commit ne change que des commentaires (`.gitleaksignore` : « contrats EVM », remarque du tour 8 soldée ; trois commentaires de copies de libellés dans `web-e2e`) |

## Tableau point par point

| # | Point | Statut | Preuve |
|---|---|---|---|
| 1.1 | §4.1 Analyse (base58, liens, 9 contrôles sourcés, verdict déterministe, cache, file à débit limité, `/t/<mint>`, OG) | OK | `libs/shared/util`, `libs/api/solana`, `libs/shared/risk-engine`, `docs/SCORING.md`, `libs/api/analysis`, `libs/web/feature-analyse` ; `analysis.e2e.spec.ts`, `analysis.flow.spec.ts` verts (run 46094650646) ; capture `phase-9/analyse-danger-320` relue : 9 contrôles icône + statut (OK / Attention / Danger), synthèse « 2 Danger, 2 Attention, 5 OK », mention « pas un conseil en investissement » |
| 1.2 | §4.2 Suivis, alertes push/e-mail, écran Alertes, 404, maintenance | OK | `libs/api/alerts`, `libs/web/feature-suivis` ; `watches.e2e`, `watch.flow` verts (1 test instable passé au 2e essai, voir remarques) ; captures `suivis-*`, `alertes-*`, `404`, `maintenance` aux 5 largeurs |
| 1.3 | §4.3 Scan de wallet en lecture seule, délégations | OK | `libs/api/wallet`, `libs/web/feature-wallet`, `wallet.e2e`, `wallet.flow` verts ; grep `signTransaction|sendTransaction|sendRawTransaction|signAllTransactions` dans `apps/` et `libs/` : 0 ; capture `wallet-resultat-768` relue (bandeau « Lecture seule », 3 délégations, guides de révocation officiels, aucun bouton de révocation) |
| 1.4 | §4.4 Auth, plans en config, Stripe idempotent, RGPD | OK | `libs/api/auth`, `libs/api/billing`, `auth.e2e`, `billing.e2e`, `billing.flow` verts ; paiement test réel `stripe-live-test.spec.ts` (ignoré en CI sans `STRIPE_E2E=1`, c'est l'un des 2 tests ignorés), captures `stripe-test/*` |
| 1.5 | §4.5 Landing (pages, guides, SEO, mention légale) | OK | `apps/landing/src/pages`, `dist.spec.ts`, `landing.pages.spec.ts` vert ; 13 pages × 5 largeurs dans `phase-7` ; `landing-tarifs-1440` relue (Gratuit / Pro, essai 7 jours sans carte, comparatif, avertissement de risque, pied légal) |
| 2.1 | `nx run-many -t lint typecheck test build` | OK | CI push `82ff11c` (run 46092471466) : « Successfully ran targets lint, typecheck, test, build for 44 projects and 3 tasks they depend on » ; relance locale de `web-e2e` (lint, typecheck) verte. Relance locale complète non faite (machine partagée, charge 20 sur 8 cœurs) |
| 2.2 | e2e web, API, banc ; responsive ; axe | OK | **Lancé par le relecteur** sur `82ff11c` (run 46094650646) : responsive-1 425, responsive-2 424, visuel 236, parcours 43, reste 83 (2 instables passés au 2e essai, 2 ignorés), api-e2e 72/72, banc 79 ; tous les jobs verts |
| 2.3 | Lighthouse mobile ≥ 95 | OK | **Lancé par le relecteur** (run 46093343278, médiane de 3) : `/analyse` 99, `/analyse/<BONK>` 98 (98/97/98), `/t/<BONK>` 100, landing `/`, `/tarifs`, `/guides/rug-pull-solana` 100 ; accessibilité, bonnes pratiques et SEO 100 partout ; « Tous les scores ≥ 95 » |
| 2.4 | Images Docker de production | OK | **Lancé par le relecteur** (run 46093876572) : vert |
| 3.1 | Captures de chaque page aux 5 largeurs | OK | `phase-9` : 76 écrans de l'app, chacun en 320/390/768/1024/1440 (sauf `public-statique`, complété dans `phase-10`) ; `phase-10` : 11 e-mails × 5 ; `phase-7` : 13 pages de landing × 5 ; `phase-8bis` : 12 écrans du banc × 5 |
| 3.2 | Élégance des captures relues | OK | relues par le relecteur : `analyse-danger-320`, `wallet-resultat-768`, `admin-ecran-vue-ensemble-390`, `fin-essai-1440`, `landing-tarifs-1440`, `phase-8bis/justesse-390` : aucun débordement, hiérarchie nette, cartes alignées. Seuls artefacts : la barre fixe du bas apparaît au milieu des captures pleine page et la barre latérale s'arrête à la hauteur de la fenêtre (effet de la capture pleine page sur les éléments fixes, pas un défaut de rendu) |
| 4.1 | Aucune couleur en dur | OK | `git grep` des `#hex` dans `apps/web/src`, `apps/landing/src`, `libs/web`, `apps/raijin-banc-de-test/src` : seulement le bloc de jetons du banc (`styles.css` l. 46-59) et la fixture de QR code noir/blanc (`admin-security-fixtures.ts`) |
| 4.2 | Aucune taille en dur | OK | aucune valeur arbitraire `-[NNpx|rem|em]` ni `style="…px"` |
| 4.3 | Une action jaune par écran | OK | test « un seul bouton thunder par écran » (suite visuelle verte) ; `analyse-danger-320` (« Analyser » seul), `fin-essai-1440` (« Garder Pro » seul), `wallet-resultat-768` (« Scanner » seul) ; landing `/tarifs` : un jaune par écran visible (carte Pro, puis CTA final hors de la même fenêtre) |
| 4.4 | Verdicts icône + mot | OK | `verdict-badge.ts`, `VerdictBadge.astro` ; captures relues (badges « Sain », « Prudence », « Danger » avec icône) |
| 4.5 | Rai aux bons endroits | OK | fin d'essai (capture relue), hero de la landing, états vides et erreurs, 404 ; jamais à la place d'un verdict ; absent du banc et de l'admin (captures relues) |
| 5.1 | Dernier rapport security-reviewer soldé | OK | Audit 7 (`PROGRESS.md`) : 0 critique, 0 important, 2 mineurs acceptés et consignés ; `73394a1` et `82ff11c` (postérieurs) ne touchent que des tags, commentaires et `.gitleaksignore` : sans impact de sécurité |
| 5.2 | Secrets dans le dépôt et l'historique | OK | **gitleaks v8.30.1 lancé par le relecteur sur tout l'historique** (331 commits, `--network none`) : « no leaks found ». `git log --all -p` + grep des préfixes de clés Stripe secrètes et restreintes, de secrets de webhook, de clés Resend, Google, GitHub et des blocs PEM : uniquement des valeurs factices de tests et leurs citations dans d'anciennes versions de ce fichier ; seul `.env.example` a jamais été suivi |
| 6 | Essai Pro 7 j, 50/j, retour en Gratuit avec suivis en pause, anti-abus, 3 e-mails, aucune urgence | OK | `apps/api-e2e/src/api/trial.e2e.spec.ts` (quota 50 l. 135, domaine jetable l. 141-148 avec message neutre, expiration l. 208 : 2 suivis mis en pause puis 3 actifs + 2 en pause l. 223) ; `libs/api/trial`, `libs/api/notifications/src/lib/trial-mail.service.ts`, captures `email-essai-j0`, `-j1`, `-j-2` ; `fin-essai-1440` : sans compte à rebours, « mis en pause, jamais supprimés » |
| 6 ter | Admin et suivi d'audience | OK | `admin-security.e2e.spec.ts` (anonyme refusé, admin sans 2FA 403) ; `landing.consent.spec.ts` (aucun cookie `_ga` avant choix, « Tout refuser ») ; `landing-accueil-banniere-*` : boutons de même style ; UTM à l'inscription (`auth.service.ts`) ; `admin-ecran-vue-ensemble-390` lisible (cartes 2 colonnes, graphiques, « Voir les données ») |
| 6 quater | Banc et VPS | OK | builds verts (run 46092471466) ; aucune dépendance `supabase` dans les `package.json` ni `@supabase` dans `apps/` et `libs/` ; `docs/BENCH.md` (inventaire, ombre, bascule, retour arrière §12) ; `infra/ci/test-bench-migrate.sh` ; `apps/raijin-banc-de-test-e2e/src/auth.spec.ts` (401 sans session, y compris avec un cookie de Raijin ou un jeton forgé) ; graphe Nx : 0 dépendance d'un projet hors `scope:bench` vers `scope:bench` ; `infra/docker-compose.yml` : 9 services, tous avec `mem_limit`, aucun `ports:`, réseau Traefik `external: true`, basicAuth et `X-Robots-Tag: noindex` sur le banc ; la surcouche `docker-compose.env-dev.yml` hérite des limites ; `docker-compose.dev.yml` (poste local) publie seulement sur `127.0.0.1` |
| 6 quinquies | Services | OK | `OPS-LOG.md` ; secrets des comptes existants cochés (Helius) ; Stripe test de bout en bout ; Resend, B2, UptimeRobot, Sentry et secrets du déploiement EN ATTENTE (tableau en tête) |
| 6 bis | Juridique | OK | grep des promesses de gain : rien ; mention « pas un conseil en investissement » en pied, sur les tarifs, l'analyse et le wallet ; aucune signature ni swap |
| 7 | Nx : frontières, alias, apps fines, CI | OK | `@nx/enforce-module-boundaries` actif (`eslint.config.mjs`), **44 projets tous étiquetés**, alias `@raijin/...`, aucun import relatif entre projets, `.github/workflows/ci.yml` présent et vert |
| 8 | Docs | OK | `README.md`, `docs/DEPLOY.md`, `docs/SECURITY.md`, `docs/SCORING.md`, `docs/BENCH.md`, `docs/API.md`, `docs/ENV.md`, `.env.example` suivi (non lu, règle de refus) |

Remarques non bloquantes : 2 tests instables passés au 2e essai (`landing.pages.spec.ts:368` FAQ au clavier, `watch.flow.spec.ts:342` filtres des alertes) à stabiliser ; un lancement manuel de la CI annule le précédent (même groupe de concurrence), à savoir avant d'enchaîner `e2e` et `images` ; `pnpm` local exige une réinstallation des dépendances (vérification d'état en échec sans TTY), le relecteur a utilisé `node_modules/.bin/nx` ; les données simulées de l'admin sont incohérentes entre elles (108 essais en cours pour 48 inscriptions), sans effet en production ; le front du banc garde beaucoup de code dans l'app (import de l'ancien scanner, logique pure dans `libs/bench/web-logic`).
