# api-radar

Module Nest du radar des nouveaux tokens Solana (v1.1, `docs/RADAR.md`) : route `GET /api/v1/radar`,
droits (Pro et essai Pro), lecture de l'instantané mutualisé (Redis puis Postgres), job BullMQ de
rafraîchissement. La collecte (DexScreener, RugCheck) vit dans `api-solana` (`scope:solana`).

Tags : `scope:api`, `type:feature`. Tests : `pnpm nx test api-radar`.
