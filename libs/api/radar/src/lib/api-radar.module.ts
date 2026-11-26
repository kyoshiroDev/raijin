import { Module } from '@nestjs/common';
import { ApiAlertsModule } from '@raijin/api-alerts';
import { ApiAnalysisModule, KeyValueStore, RadarBreaker } from '@raijin/api-analysis';
import { ApiAuthModule } from '@raijin/api-auth';
import { RadarAccessModule } from '@raijin/api-billing';
import { APP_CONFIG, type AppConfig } from '@raijin/api-core';
import { SolanaDataService } from '@raijin/api-solana';
import { RadarCollector, UnavailableRadarCollector } from './collector/radar-collector.port';
import { SolanaRadarCollector } from './collector/solana-radar-collector';
import { RadarController } from './http/radar.controller';
import { RadarThrottleGuard } from './http/radar-throttle.guard';
import { RadarJobsService } from './jobs/radar-jobs.service';
import { RadarListService } from './list/radar-list.service';

/**
 * Collecteur du radar : adaptateur de `SolanaDataService.radar` (instance partagée avec les analyses : mêmes files de
 * débit, plafonds radar `raijin:radar:rl:*` et coupe-circuit `raijin:radar:breaker:*` dans Redis) quand le radar est
 * actif ; sinon (`RADAR_ENABLED=0`) ou en mode fixtures (aucun enregistrement du radar : jamais de réseau),
 * collecteur indisponible sans aucun appel externe.
 */
export function createRadarCollector(config: AppConfig, solana: SolanaDataService, breaker: RadarBreaker): RadarCollector {
  if (!config.radar.enabled || (config.analysis.fixtures && !config.isProduction)) return new UnavailableRadarCollector();
  return new SolanaRadarCollector(solana.radar, breaker);
}

/**
 * Radar des nouveaux tokens (v1.1, docs/RADAR.md) :
 * - jobs `radar-discover`, `radar-check`, `radar-purge` (table `RadarEntry`, file BullMQ `radar` d'`api-alerts`,
 *   verrous via `KeyValueStore` d'`api-analysis`) ;
 * - routes `GET radar` (session, Pro ou essai, e-mail vérifié) et `GET radar/access` (session facultative).
 * Requiert `ApiCoreModule` et `ApiPrismaModule` (globaux).
 */
@Module({
  imports: [ApiAuthModule, ApiAlertsModule, ApiAnalysisModule, RadarAccessModule],
  controllers: [RadarController],
  providers: [
    { provide: RadarBreaker, inject: [KeyValueStore], useFactory: (store: KeyValueStore) => new RadarBreaker(store) },
    { provide: RadarCollector, inject: [APP_CONFIG, SolanaDataService, RadarBreaker], useFactory: createRadarCollector },
    RadarJobsService,
    RadarListService,
    RadarThrottleGuard,
  ],
  exports: [RadarJobsService, RadarListService],
})
export class ApiRadarModule {}
