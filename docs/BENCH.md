# BENCH — banc de test retiré (2026-12-22)

Le banc de test (`apps/raijin-banc-de-test*`, `libs/bench/*`, `infra/bench-migrate.sh`) a été abandonné par décision de
l'utilisateur, puis retiré du dépôt. Il n'a jamais été déployé sur le VPS.

- Pourquoi : [`docs/LIQUIDES-X3.md`](LIQUIDES-X3.md) (stratégies arrêtées, piste rejetée, arrêt de l'ancien scanner).
- Code et ancien contenu de ce document : historique Git (dernier commit qui les contient : `4ed3bc3`).
- Référence de l'ancien scanner et de sa base Supabase, conservée : `legacy/`.
- VPS déjà installé : les variables `BENCH_*` et `REDIS_BENCH_PASSWORD`, la base et le rôle Postgres `raijin_bench` peuvent
  rester ; ils sont ignorés (docs/DEPLOY.md A14).
