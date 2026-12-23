# Prompt — Suivi simulé « Liquides ×3 » dans Raijin Shield

> **ANNULÉ le 2026-12-22** : piste rejetée, voir `docs/LIQUIDES-X3.md`. Ne pas lancer.

> À donner à Claude Code dans `/home/kyoshiro/Documents/mes apps/raijin`, sur la branche `dev` :
> « lis docs/prompts/LIQUIDES-X3.md et réalise-le en suivant CLAUDE.md ».
> Rédigé le 2026-12-22. Le banc de test (`apps/raijin-banc-de-test*`, `libs/bench/*`) est **arrêté** : on ne le développe plus et on ne le déploie pas.

## 1. Objectif

Confirmer ou rejeter, **sur des détections nouvelles et en simulation uniquement**, la seule piste
encore ouverte de l'ancien banc : « Liquides ×3 ». Raijin Shield fait le suivi, en privé, dans
l'espace admin. Aucun utilisateur ne voit cette fonction ; ce n'est **pas** une fonctionnalité produit,
ni un signal d'achat, ni une promesse de gain.

## 2. D'où vient la piste (à recopier dans `docs/LIQUIDES-X3.md`)

Analyse du 2026-12-22 sur les données de l'ancien banc (Supabase « Raijin Banc de test », lecture seule) :

- Toutes les stratégies de l'ancien banc perdent : laboratoire −6 à −11 %/trade en test, aucune « robuste » ;
  trading papier ≈ −13 % sur 266 positions. Sortir plus tôt (×1,1 à ×1,5) ne rend rien gagnant.
  Le score ne sépare pas gagnants et perdants.
- Seule exception, « Liquides ×3 » : apprentissage (≤ 2026-12-07) n = 2 980, 46 % gagnants,
  net moyen +15 %, médiane −3 % ; test (≥ 2026-12-08) n = 1 618, 56 %, +64 %, médiane +19 %.
- **Non confirmée** : écart énorme entre périodes, médiane qui change de signe, biais de survivance
  (tokens morts sans bougies, comptés forfaitairement à −30 %). Seul un suivi prospectif peut trancher.

## 3. La règle, figée (constantes nommées, versionnées `LIQUID_X3_V1`)

| Élément | Valeur |
|---|---|
| Univers | tokens Solana nouvellement détectés par le collecteur du radar (`libs/api/solana/src/lib/radar`) |
| Filtre d'entrée | liquidité effective ≥ 50 000 $ **et** coût aller-retour ≤ 3 % au moment de la détection |
| Liquidité effective | liquidité retenue en croisant DexScreener / Jupiter / GeckoTerminal (même logique que l'analyse de Raijin ; à défaut, liquidité DexScreener) |
| Coût aller-retour | devis Jupiter (lecture seule, `quote`) achat puis revente d'une mise de 0,1 SOL : perte relative en % |
| Entrée | clôture de la **première bougie 5 min complète** après la détection (GeckoTerminal OHLCV, pool principal) |
| Prise de profit | première clôture 5 min ≥ entrée × 3 → sortie à **×3** (plafonné) |
| Stop | première clôture 5 min ≤ entrée × 0,90 → sortie **au prix de cette clôture** (glissement réel) |
| Expiration | 72 h après l'entrée → sortie à la dernière clôture, plafonnée à ×3 |
| Token mort | plus de bougie ni de prix pendant 6 h → sortie à −100 % (pas de forfait optimiste) |
| Frais | 3,4 % + coût aller-retour mesuré à l'entrée, déduits du résultat |
| Mise fictive | 0,1 SOL par position |

**Règle de non-triche** : aucun paramètre ne change pendant le suivi. Toute modification crée une
nouvelle version (`LIQUID_X3_V2`) avec un compteur remis à zéro ; les versions ne se mélangent jamais.

## 4. Verdict (calculé par le code, jamais à la main)

- **En cours** tant que moins de 21 jours **ou** moins de 100 positions fermées.
- **Confirmée** si ≥ 21 jours et ≥ 100 fermées, net moyen > 0, médiane > 0 et borne basse de
  l'intervalle de confiance à 95 % du net moyen (bootstrap, 2 000 tirages, graine fixe) > 0.
- **Rejetée** si ≥ 100 fermées et net moyen ≤ 0, ou si ≥ 300 fermées sans être confirmée.
- Sinon **non concluante** (à prolonger).

## 5. À construire (routage CLAUDE.md)

1. **architect** : contrats dans `libs/shared/contracts` (`sim-liquid-x3/` : position, statut, résumé,
   verdict), flag de configuration Zod `LIQUID_X3_ENABLED` (défaut `false`), plan dans `docs/PROGRESS.md`.
2. **solana-data** : dans `libs/api/solana` (ou une lib `libs/api/sim` taguée `scope:api`) :
   - abonnement aux détections du collecteur du radar, qui doit pouvoir tourner **même si le radar public reste coupé** (`RADAR_DISABLED` ne concerne que l'écran) ;
   - mesure liquidité effective + devis Jupiter aller-retour ; lecture des bougies 5 min GeckoTerminal ;
   - moteur pur et testé : entrée, TP, stop, expiration, token mort, frais, verdict, bootstrap ;
   - respect des budgets existants (`redis-credit-budget`, limiteurs de débit) : le suivi passe **après** les analyses des utilisateurs et s'arrête seul si le budget du jour est consommé.
3. **nestjs-api** : migration Prisma **additive** (table `SimPosition` : version, mint, pool, detectedAt,
   entryAt, entryPrice, liqEffUsd, roundtripPct, status, exitAt, exitPrice, exitReason, netPct) ;
   jobs BullMQ (ouverture à la détection, suivi des positions ouvertes toutes les 5 min, verdict
   quotidien) ; endpoint `GET /api/v1/admin/sim/liquid-x3` protégé par `AdminGuard`, rien d'autre.
4. **admin-analytics** : page admin « Piste Liquides ×3 » (`libs/web/feature-admin`), mobile first,
   tokens de la charte : la règle en clair, date de début, positions ouvertes/fermées, % gagnants,
   net moyen et médian, cumul en SOL fictifs, courbe cumulée, liste des 20 dernières positions,
   badge de verdict et progression vers « 21 jours / 100 positions ». Mention fixe :
   « Simulation privée. Aucun ordre réel. Pas un conseil en investissement. »
5. **test-e2e** : tests unitaires du moteur (bornes 50 000 $ et 3 %, clôture et non mèche, stop au prix
   réel, plafonnement ×3, expiration, token mort, frais, verdict, version), test d'intégration de l'endpoint
   (403 hors admin), e2e de la page admin, `pnpm nx run-many -t lint typecheck test build` vert.
6. **security-reviewer** : endpoint admin seul, aucune donnée de la piste dans les routes publiques, le bot,
   les e-mails, les notifications ni la landing ; budgets API respectés ; aucun secret journalisé.
7. Toi : `docs/LIQUIDES-X3.md` (sections 2 à 4), entrée dans `docs/PROGRESS.md`, commits sur `dev`,
   CI verte, déploiement dev, puis PR `dev → main` que **l'utilisateur** fusionne ; activer
   `LIQUID_X3_ENABLED=true` est une action de l'utilisateur dans l'env du VPS.

## 6. Interdits

- Rien de visible par les utilisateurs : pas d'écran public, pas d'alerte, pas de message du bot, pas de
  mention sur la landing ni dans les tarifs.
- Lecture seule on-chain : aucune signature, aucun swap, aucune clé de wallet. Le devis Jupiter est une
  simple lecture.
- Ne pas toucher `apps/raijin-banc-de-test*`, `libs/bench/*`, `legacy/`, `raijin-old`, Supabase, Vercel.
- Règles de CLAUDE.md section 7 (secrets, Git, autres projets) inchangées.

## 7. Critères d'acceptation

- Flag à `false` : aucun job, aucun appel externe supplémentaire, page admin « désactivée ».
- Flag à `true` en dev : des positions apparaissent sur la page admin dans l'heure qui suit une détection
  passant le filtre, et se ferment selon la règle.
- Toute la CI verte ; audit de sécurité sans point critique ni important ouvert.
