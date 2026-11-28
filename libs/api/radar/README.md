# api-radar

Module Nest du radar des nouveaux tokens Solana (v1.1, `docs/RADAR.md`, `docs/API.md` §3.5 bis) : routes
`GET /api/v1/radar` et `GET /api/v1/radar/access` (droits de `RadarAccessModule` d'`api-billing`, e-mail vérifié),
lecture de la table `RadarEntry`, jobs BullMQ `radar-discover` / `radar-check` / `radar-purge`, adaptateur
`SolanaRadarCollector` du port `RadarCollector` sur `SolanaDataService.radar`. La collecte (DexScreener, RugCheck)
vit dans `api-solana` (`scope:solana`) ; plafonds et coupe-circuit Redis dans `api-analysis` (`radar-upstream.ts`).

Tags : `scope:api`, `type:feature`. Tests : `pnpm nx test api-radar`.
