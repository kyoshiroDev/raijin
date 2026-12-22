# Piste « Liquides ×3 » : REJETÉE (2026-12-22)

> Simulation sur données passées. Pas un conseil en investissement.

**Décision** : la piste n'est pas construite. `docs/prompts/LIQUIDES-X3.md` est annulé et ne doit pas être lancé.
Les +15 % (avant le 8/12) et +64 % (depuis le 8/12) par trade de la première analyse viennent de prix invendables.

## Données
Base de l'ancien scanner (Supabase « Raijin »), en lecture seule. Filtre : `source = scan`, liquidité effective
≥ 50 000 $, coût aller-retour ≤ 3 % : 5 219 détections du 21/11 au 22/12. Bougies de 1 min regroupées en 5 min,
complétées par celles de 5 min.
Règle : entrée à la clôture de la première bougie de 5 min ouverte après la détection (30 min au plus), sortie ×3
plafonnée, stop −10 % à la clôture, 72 h au plus, frais de 3,4 % + aller-retour mesuré.
Token mort : plus aucune bougie pendant plus de 6 h avant la fin de la fenêtre.
4 408 trades évalués ; exclus : 573 sans bougie d'entrée, 96 sans bougies, 142 dont la fenêtre n'est pas terminée.

## Pourquoi c'est faux
- 1 142 trades atteignent ×3, mais **878 (76,9 %) par un saut d'au moins ×20 en une seule bougie**, après une montée
  régulière. Saut médian : environ ×717.
- **Dans 79,2 % des cas, aucune bougie ne suit dans les 30 minutes**. Le prix affiché n'est donc pas un prix de vente crédible.
- Depuis le 8/12, 629 des 745 « ×3 » sont de ce type : c'est ce qui créait la hausse apparente.

## Résultat net moyen par trade
| Hypothèse | Tout | Depuis le 8/12 |
|---|---|---|
| Naïve : ×3 toujours encaissé, morts vendus au dernier prix | +35,2 % | +63,4 % |
| Sauts ×20+ retirés, morts vendus au dernier prix (la plus favorable) | **−4,7 %** (IC 95 % −9,2 à −1,1) | **−12,4 %** (IC −22,4 à −4,3) |
| Sauts ×20+ perdus, morts vendus au dernier prix | −24,4 % | −45,5 % |
| Vente à la bougie suivant le ×3, sinon perdu ; morts à −100 % | −81,7 % | −79,4 % |

IC : bootstrap par jour de détection, 2 000 tirages. La vérité est entre les trois dernières lignes ; toutes sont négatives.

## Stratégies arrêtées
« Tout à ×2 » (Calme, Frénésie, stops −20 / −30 / −40 %), Liquides ×3, alertes « Jeune calme », score /100, modèle ×3.
Ne pas relancer de recherche de paramètres sur ces données. Toute nouvelle idée doit d'abord vérifier que la sortie était vendable
(échanges après le signal, liquidité restante).

« Autres DEX » dans l'écran Signaux (97,6 % de ×2) : essentiellement FluxBeam (682 détections). Aucune ne passe le filtre ci-dessus.

## Arrêter l'ancien scanner (action de l'utilisateur)
Supabase, projet « Raijin » (`jntknbxdpetvcmoejncm`), SQL Editor. Coupe collecte, alertes, portefeuilles, laboratoire et
purges ; aucune donnée n'est supprimée.
```sql
select cron.alter_job(job_id := jobid, active := false) from cron.job where jobname like 'raijin-%';
select jobname, active from cron.job order by jobname; -- tout doit être à false
```
Retour arrière : la même commande avec `active := true`.

## Ce que ces données peuvent apporter à Raijin Shield (à étudier)
Beaucoup de ces tokens ont une liquidité élevée et un faible coût de revente au moment du scan, puis meurent. À mesurer : le verdict
actuel les classe-t-il Sain, Prudence ou Danger ? Indice candidat : volume très régulier et montée mécanique. Aucun changement du
`risk-engine` avant cette mesure.

Code partiel du banc : branche locale `archive/liquides-x3-banc` (non terminé, ne pas fusionner).
