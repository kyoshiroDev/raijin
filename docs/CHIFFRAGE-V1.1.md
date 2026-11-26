# Chiffrage d'exploitation de Raijin Shield et rentabilité du Pro (préparation v1.1 « radar »)

Étude du 2026-11-24, sans aucune modification du dépôt. Les coûts en crédits viennent du code
(`libs/api/solana`, `docs/ARCHITECTURE.md` §9.3, §9.5, §11.4, §12.3, `docs/SCORING.md`). Les tarifs viennent des grilles
officielles consultées le 2026-11-24 (liste des sources en fin de document).

## 0. Hypothèses

| # | Hypothèse | Valeur retenue |
|---|---|---|
| H1 | Change | 1 USD = 0,86 € |
| H2 | TVA | 20 % : 9,90 € TTC = 8,25 € HT ; 99 € TTC = 82,50 € HT (6,875 €/mois). Si la micro-entreprise reste en franchise en base, il n'y a pas de TVA : le CA devient 9,90 €, donc plus favorable que ce calcul. Au-delà de 10 000 € de ventes B2C intra-UE, c'est la TVA du pays du client (guichet OSS) qui s'applique. |
| H3 | Cotisations micro-entreprise | 21,2 % du CA HT (prestations de services BIC). Si l'activité est classée BNC : 25,6 %. |
| H4 | Mix d'abonnements | 70 % mensuels, 30 % annuels |
| H5 | Cartes | Cartes standard de l'EEE (1,5 % + 0,25 €) et Stripe Billing 0,7 %. Pas de Stripe Tax (aucun `automatic_tax` dans le code). |
| H6 | Ratio Gratuits/Pro | 20 Gratuits inscrits par Pro, soit 5 % de conversion. Anonymes : 0,3 analyse fraîche par jour par Gratuit inscrit. |
| H7 | Pro type | 15 analyses par jour, 20 suivis actifs, 2 scans de wallet par jour (≈ 25 crédits en moyenne, cache compris) |
| H8 | Pro intensif (plafonds) | 60 analyses par jour, 50 suivis, 20 scans de wallet par jour à froid (54 crédits) |
| H9 | Gratuit moyen | 0,5 analyse par jour et 0,5 suivi actif (plafond 3). Beaucoup de comptes sont inactifs. |
| H10 | Mutualisation | Part des analyses réellement fraîches (le reste vient du cache de 60 s ou d'un autre utilisateur) : 60 % à 10 Pro, 45 % à 100, 35 % à 500, 30 % à 1 000. Part des mints suivis qui sont distincts : 80 %, 60 %, 45 % et 40 %. L'état de suivi est tenu par mint, pas par suivi (§11.4). |
| H11 | Banc de test | 10 000 crédits par jour, soit 300 000 par mois, sur le même compte Helius (§9.3) |
| H12 | VPS | Déjà payé pour d'autres projets : coût marginal de 0 €. Si on veut l'imputer, compter environ 5 à 10 €/mois. |

## 1. Coût Helius par opération (déduit du code)

Grille Helius : appel RPC standard = 1 crédit. `getSignaturesForAddress` = 1. Toute méthode DAS (`getAsset`,
`getAssetBatch`) = 10. `getTransactionsForAddress` = 10 par tranche de 100 transactions. Webhook = 1 par événement.
Les crédits sont décomptés **à chaque tentative** (`maxAttempts` = 2), donc une panne peut doubler le coût d'un appel.
DexScreener, GeckoTerminal, Jupiter (devis seulement) et RugCheck ne consomment aucun crédit Helius.

| Opération | Appels Helius (code) | Crédits |
|---|---|---|
| Analyse complète à froid, token récent | `getAccountInfo` du mint (1) + DAS `getAsset` (10) + `getSignaturesForAddress` 1 page (1) + `getTokenLargestAccounts` (1) + `getMultipleAccounts` propriétaires (1) + programmes (1) | **15** |
| Analyse complète à froid, token ancien | Même chose avec 3 pages de signatures (`maxSignaturePages` = 3) | **17** |
| Analyse avec l'âge déjà en cache (24 h) | Sans les signatures | **14** |
| Analyse servie par le cache de résultat (60 s, `analysis:result`) ou réutilisée par le scan (≤ 1 h) | Aucun appel | **0** |
| Mint introuvable | `getAccountInfo` seul, puis arrêt | **1** |
| Scan de wallet à froid, 20 tokens | Nature (1) + 2 listes de comptes (2) + mints par lot (1) + `getAssetBatch` (10) + holders (≈ 2 × 20) | **≈ 54** prévu, **42** mesuré (PROGRESS, phase 5) |
| Scan de wallet, verdicts en cache / wallet en cache | Nature + listes / rien | **3 / 0** |
| Suivi, passe rapide (toutes les 5 min) | `getMultipleAccounts` par lot de 100 mints | 1 par lot, soit 288 par jour et par tranche de 100 mints |
| Suivi, passe holders (toutes les 30 min) | `getTokenLargestAccounts` + propriétaires en cache 24 h | ≈ 1,2 par passe, soit ≈ 58 par jour et par mint |
| Suivi, passe complète (toutes les 6 h) | `collectFacts(full)` | ≈ 15 par passe, soit ≈ 60 par jour et par mint |
| **Suivi d'un mint, total** | Les trois passes | **≈ 121 crédits par jour et par mint** (≈ 3 600 par mois) |
| Suivi à cadence lente (proposition pour les Gratuits : holders 2 h, complète 24 h) | Les trois passes | ≈ 32 par jour et par mint |

Budgets journaliers codés (`config.ts`) : API 22 000, dont suivis 12 000 (≈ 99 mints distincts) et wallet 3 000.
Banc : 10 000. Au total ≈ 1 M par mois, donc l'offre Free est pleine dès aujourd'hui. Quand un budget est dépassé,
le service se dégrade (suivis étirés, contrôles « indisponible ») mais ne génère pas de surcoût. Avec l'offre Free,
**la limite est la qualité de service, pas la facture**.

## 2. Offres Helius (grille officielle)

| Offre | Prix | Crédits inclus | RPC / DAS (req/s) | Au-delà des crédits inclus |
|---|---|---|---|---|
| Free | 0 $ | 1 M | 10 / 2 | Rien d'indiqué : à traiter comme un plafond dur |
| Developer | 49 $ (≈ 42 €) | 10 M | 50 / 10 | 5 $ par million |
| Business | 499 $ (≈ 429 €) | 100 M | 200 / 50 | 5 $ par million, autoscaling activé par défaut |
| Professional | 999 $ | 200 M | 500 / 100 | 5 $ par million |

Abonnement annuel : 2 mois offerts. Business ne devient rentable pour les crédits qu'au-delà de 100 M par mois
(49 + 5 × 90 = 499 $), soit environ 2 000 Pro. Avant ce seuil, on ne le prendrait que pour le débit (DAS 10 req/s sur
Developer).

## 3. Radar des nouveaux tokens (v1.1)

### 3.1 Volume de tokens à traiter

| Mesure | Ordre de grandeur | Source |
|---|---|---|
| Tokens créés sur pump.fun | ≈ 26 000 à 50 000 par jour en 2026 (35 077 le 08/11, 38 465 le 07/11, pic à 50 320 le 01/10) | Dune `adam_tehc/pumpfun` |
| Tokens « gradués » sur pump.fun (liquidité réelle sur un AMM) | ≈ 230 à 1 260 par jour (785 le 08/11, 1 257 le 01/10) | Même source |
| Autres lancements SPL (autres launchpads, Raydium/Meteora en direct) | Hypothèse : +30 à 50 % | Non sourcé |
| Candidats retenus après pré-filtre (gradué ou pool, liquidité ≥ 10 k$, âge ≥ 10 min) | ≈ 1 500 par jour | Calcul |
| Filtre strict (liquidité ≥ 25 k$, âge ≥ 30 min, ≥ 100 holders, volume) | ≈ 500 par jour | Hypothèse |

### 3.2 Coût par token (verdict rapide mutualisé)

Le verdict est calculé une fois pour tous les Pro, puis servi depuis la base et le cache. Chaque Pro qui consulte
le radar ne déclenche aucun crédit. Le verdict rapide reprend la chaîne `collectFactsLightBatch` du scan de wallet,
plus l'âge du token.

| Étape | Crédits par token |
|---|---|
| Découverte par les sources gratuites (DexScreener, GeckoTerminal `new_pools`) | 0 |
| Découverte par un webhook Helius sur la migration pump.fun (1 par événement), plus fiable | ≈ 1 (30 000 par mois pour ≈ 1 000 graduations par jour) |
| Mints par lot de 100 + `getAssetBatch` par lot de 1 000 | ≈ 0,02 |
| Holders (top 20 + propriétaires + programmes) | ≈ 3 |
| Âge (1 page de signatures) | 1 |
| Devis de vente Jupiter et RugCheck | 0 crédit Helius, mais limités en débit |
| **Verdict initial** | **≈ 4** |
| 3 recontrôles des holders (+1 h, +6 h, +24 h), puis le token sort du radar | ≈ 7 |
| **Total par token** | **≈ 11** |

### 3.3 Crédits par mois selon le périmètre

| Périmètre | Tokens/jour | Crédits/mois | Offre nécessaire |
|---|---|---|---|
| Strict | 500 | 165 000 + 30 000 (webhook) = **≈ 0,2 M** | Developer (Free déjà plein) |
| Large | 1 500 | 495 000 + 30 000 = **≈ 0,5 M** | Developer |
| Exhaustif (toutes les créations, verdict initial seul) | 40 000 | 4,8 M + 1,2 M d'événements = **≈ 6 M** | Developer (60 % du forfait) : déconseillé |

Leviers pour réduire le coût :
- **Mutualisation** : un token analysé une fois sert tous les utilisateurs. Le coût du radar est fixe, il ne dépend pas du nombre de Pro.
- **Pré-filtre gratuit** avant tout crédit (liquidité, âge, graduation).
- **Lots** : `getAssetBatch` coûte 10 crédits pour 1 000 tokens, contre 10 par token avec `getAsset`.
- **Cache** des propriétaires (24 h) et de l'âge (24 h).
- **Analyse complète seulement au clic**, via la voie interactive et son cache de 60 s.
- **Contraintes des sources gratuites** : GeckoTerminal est limité à 10 appels par minute, et la config actuelle (`10/60` req/s) consomme déjà tout ce débit pour les analyses. Le radar ne peut donc pas s'appuyer sur GeckoTerminal sans un partage explicite. `token-profiles/latest` de DexScreener (60/min) ne couvre que les tokens qui ont un profil.
- **Jupiter `lite-api`** : la page des limites est derrière une connexion. Vérifier son statut (dépréciation éventuelle au profit d'une clé Portal) avant la v1.1.

## 4. Consommation par utilisateur

| Profil | Analyses | Suivis | Wallet | Crédits/jour | Crédits/mois | Coût marginal sur Developer au-delà de 10 M |
|---|---|---|---|---|---|---|
| Pro type (H7, 45 % frais, 60 % distincts) | 101 | 1 452 | 50 | **≈ 1 600** | ≈ 48 000 | ≈ 0,21 € |
| Pro intensif (H8, plafonds) | 450 | 6 050 | 1 080 | **≈ 7 580** | ≈ 227 000 | ≈ 0,98 € |
| Gratuit moyen (H9), cadence nominale | 3 | 36 | 0 | ≈ 40 | ≈ 1 200 | ≈ 0,005 € |
| Gratuit moyen, cadence lente | 3 | 10 | 0 | ≈ 13 | ≈ 390 | ≈ 0,002 € |
| Anonyme (0,3 analyse fraîche par jour et par Gratuit) | 4,5 par Gratuit | 0 | 0 | ≈ 4 | ≈ 130 | ≈ 0 € |

**Ce sont les suivis qui coûtent le plus** (≈ 90 % des crédits). Un seul Pro avec 20 suivis distincts
(≈ 2 400 crédits/jour) prend 20 % de la voie `watch` actuelle. La voie Free sature donc vers 5 Pro, plus leurs Gratuits.

## 5. Consommation totale par palier (crédits/mois, banc compris)

| Pro | Gratuits | Analyses | Wallet | Suivis nominal / lent pour les Gratuits | Total sans radar (nominal / lent) | + radar strict | Offre Helius | Coût Helius/mois |
|---|---|---|---|---|---|---|---|---|
| 10 | 200 | 0,08 M | 0,02 M | 0,87 / 0,66 M | 1,27 / 1,06 M | 1,46 / 1,25 M | Developer | 42 € |
| 100 | 2 000 | 0,63 M | 0,15 M | 6,53 / 4,93 M | 7,61 / 6,01 M | 7,81 / 6,20 M | Developer | 42 € |
| 500 | 10 000 | 2,44 M | 0,75 M | 24,5 / 18,5 M | 28,0 / 22,0 M | 28,2 / 22,2 M | Developer + surcoût | 94 à 120 € |
| 1 000 | 20 000 | 4,19 M | 1,50 M | 43,6 / 32,9 M | 49,6 / 38,9 M | 49,7 / 39,1 M | Developer + surcoût | 167 à 213 € |

Changements d'offre :
- **Free vers Developer : dès 5 à 10 Pro** pour garder la cadence nominale des suivis, ou dès la mise en service du radar, quel que soit le nombre de Pro (Free est déjà plein avec 22 000 + 10 000 par jour).
- **Fin des 10 M inclus de Developer** : vers 130 Pro en cadence nominale, vers 170 Pro avec la cadence lente des Gratuits.
- **Business** : pas avant environ 2 000 Pro pour les crédits. Il ne se justifie qu'en cas de besoin de débit DAS supérieur à 10 req/s. À 1 000 Pro, la charge moyenne reste ≈ 8 req/s RPC et < 1 req/s DAS.
- **Config** : avec Developer, il faudra relever `HELIUS_RPC_RPS` et `HELIUS_DAS_RPS`, ainsi que les budgets journaliers (10 M / 30 ≈ 333 000 par jour).

## 6. Rentabilité du Pro

### 6.1 Revenu net par Pro

| Formule | CA HT/mois | Stripe/mois (1,5 % + 0,25 € + Billing 0,7 %, sur le TTC) | Net avant cotisations | Cotisations 21,2 % du HT | **Net après cotisations** |
|---|---|---|---|---|---|
| Mensuel 9,90 € TTC | 8,25 € | 0,47 € (0,60 € avec une carte premium à 2,8 %) | 7,78 € | 1,75 € | **6,03 €** |
| Annuel 99 € TTC | 6,875 € | 0,20 € (2,43 €/an) | 6,67 € | 1,46 € | **5,22 €** |
| Mix 70/30 | 7,84 € | 0,39 € | 7,45 € | 1,66 € | **5,79 €** |

### 6.2 Coûts fixes mensuels

| Poste | Coût | Remarque |
|---|---|---|
| VPS OVH | 0 € marginal | Serveur existant (H12) |
| Domaine raijinshield.com | 0,71 €/mois la 1re année, puis 1,19 €/mois | 8,49 € puis 14,29 € HT/an (docs/COMPTES.md) |
| Resend | 0 € jusqu'à 3 000 e-mails par mois **et 100 par jour** | Le résumé hebdomadaire du lundi dépasse 100 e-mails par jour dès ≈ 100 inscrits. Ensuite Pro 20 $ (≈ 17 €, 50 000 e-mails), 35 $ (≈ 30 €, 100 000), puis 0,90 $ les 1 000. |
| Backblaze B2 | 0 € | 10 Go gratuits, puis 6,95 $ par To et par mois |
| Sentry, Zoho, GA4, Search Console | 0 € | Offres gratuites |
| Helius | 0 € (Free) ou 42 € (Developer) | Voir le §5 |

### 6.3 Résultat mensuel par palier (mix 70/30, cadence lente pour les Gratuits, radar strict inclus)

| Pro | CA HT | Stripe | Helius | Resend | Domaine | Cotisations | **Résultat** | Résultat par Pro |
|---|---|---|---|---|---|---|---|---|
| 10 | 78 € | 4 € | 42 € | 0 à 17 € | 1 € | 17 € | **≈ 0 à 14 €** | 0 à 1,4 € |
| 100 | 784 € | 39 € | 42 € | 17 € | 1 € | 166 € | **≈ 519 €** | 5,19 € |
| 500 | 3 920 € | 194 € | 95 € | 30 € | 1 € | 831 € | **≈ 2 769 €** | 5,54 € |
| 1 000 | 7 840 € | 388 € | 167 € | ≈ 53 € (130 000 e-mails) | 1 € | 1 662 € | **≈ 5 569 €** | 5,57 € |

Point mort :
- **Sans radar, en restant sur Free** (suivis dégradés au-delà de ≈ 99 mints) : 1 Pro couvre les coûts fixes (≈ 1 €).
- **Avec Developer et Resend Pro** (≈ 60 € de fixe) : **≈ 11 Pro** après cotisations (60 / 5,79), ≈ 8 Pro avant cotisations.

Marge brute par Pro à l'échelle (≥ 100 Pro) : ≈ 5,2 à 5,6 € nets par mois, soit ≈ 66 % du HT. Le coût Helius marginal
d'un Pro reste de 0,2 à 1 € par mois. Le prix tient même avec un usage intensif.

## 7. Recommandations

### 7.1 Tarif
1. **Garder Pro à 9,90 €/mois et 99 €/an, radar inclus.** Le radar a un coût fixe et mutualisé (≈ 0,2 M de crédits par mois, absorbé par le forfait Developer). Il ne coûte presque rien par Pro supplémentaire et c'est un argument de conversion. L'annuel rapporte 1,1 € net de moins par mois que le mensuel, ce qui reste acceptable pour la rétention.
2. **Option Pro+ à 14,90 €/mois ou 149 €/an** (≈ 9,2 € nets après cotisations) seulement si on ajoute des fonctions qui coûtent : alertes radar en push et par e-mail en temps réel, radar rafraîchi chaque minute contre 15 min pour Pro, 100 suivis, suivis à cadence renforcée. À ne pas lancer avant 50 à 100 Pro, pour ne pas fragmenter une petite base.
3. **Ne pas baisser le prix.** Sous ≈ 11 Pro, l'offre Developer n'est pas couverte. Le passage à Developer doit se faire au moment du lancement du radar, ou quand la voie `watch` sature, et pas avant.

### 7.2 Garde-fous de coût pour la v1.1
- Nouvelle voie de crédits **`radar`** avec son propre plafond journalier (par exemple 10 000 par jour) dans le script Lua existant, incluse dans `HELIUS_DAILY_CREDIT_BUDGET`. Une fois épuisée, les tokens s'affichent « contrôles en attente », sans erreur.
- **Budget mensuel global** à 8 M sur Developer (80 % de l'inclus), avec une alerte admin à 70 % et 90 % calculée à partir des compteurs `upstream:credits:<jour>` existants. Vérifier dans le tableau de bord Helius s'il est possible de plafonner le surcoût. Business et Professional ont l'autoscaling activé par défaut : à couper ou plafonner.
- **Pré-filtre gratuit obligatoire** avant tout crédit (liquidité ≥ 10 k$, âge ≥ 10 min, gradué ou pool AMM) et plafond de tokens entrants par heure. Pas de radar exhaustif.
- Radar servi depuis la base et Redis (TTL 60 s) : **0 appel Helius par consultation**. L'analyse complète au clic passe par la voie interactive.
- **Suivis des Gratuits à cadence lente** (holders 2 h, complète 24 h) et mise en pause des suivis des comptes Gratuits inactifs depuis plus de 30 jours. C'est le premier poste de coût (≈ -25 % de crédits à l'échelle).
- **Plafond d'usage raisonnable caché pour le Pro « illimité »** (par exemple 200 analyses fraîches par jour), avec un throttler par utilisateur.
- **Resend** : étaler le résumé hebdomadaire sur plusieurs jours, ou passer à Resend Pro dès 80 envois par jour. Compteur journalier d'envois.
- **Débit** : relever les limites `HELIUS_*_RPS` avec l'offre. Partage explicite du débit GeckoTerminal (10 appels par minute) entre les analyses et le radar, ou découverte via webhook Helius ou DexScreener.
- **Change** : Helius est facturé en USD. Prévoir 10 % de marge sur le poste Helius.

## Sources
- Helius, crédits par méthode : https://www.helius.dev/docs/billing/credits
- Helius, offres et prix : https://www.helius.dev/pricing ; https://www.helius.dev/docs/billing/plans
- Stripe France, tarifs : https://stripe.com/fr/pricing
- Resend, tarifs : https://resend.com/pricing
- Backblaze B2, tarifs : https://www.backblaze.com/cloud-storage/pricing
- Créations et graduations pump.fun par jour : https://dune.com/adam_tehc/pumpfun
- DexScreener, limites de l'API : https://docs.dexscreener.com/api/reference
- GeckoTerminal, API publique (10 appels/min) : https://www.geckoterminal.com/dex-api
- Cotisations micro-entrepreneur (vérifié le 01/01/2026) : https://entreprendre.service-public.gouv.fr/vosdroits/F36232
- Code et docs du dépôt : `libs/api/solana/src/lib/config.ts`, `collect/facts-collector.ts`, `collect/wallet-collector.ts`, `collect/watch-collector.ts`, `clients/helius-das.ts`, `clients/helius-history.ts`, `docs/ARCHITECTURE.md` §9.3, §9.5, §11.4, §12.3, `docs/COMPTES.md`, `docs/ENV.md`, `docs/PROGRESS.md` (coût mesuré du scan de wallet : 42 crédits)
