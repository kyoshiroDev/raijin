import { Module } from '@nestjs/common';
import { ApiAlertsModule } from '@raijin/api-alerts';
import { ApiAnalysisModule } from '@raijin/api-analysis';
import { RadarCollector, UnavailableRadarCollector } from './collector/radar-collector.port';
import { RadarJobsService } from './jobs/radar-jobs.service';

/**
 * Radar des nouveaux tokens (v1.1, docs/RADAR.md). R2 : jobs `radar-discover`, `radar-check`, `radar-purge`
 * (table `RadarEntry`, file BullMQ `radar` d'`api-alerts`, verrous via `KeyValueStore` d'`api-analysis`).
 * `RadarCollector` : collecteur indisponible par défaut (aucun appel externe), remplacé par l'implémentation
 * d'`api-solana` (R1) au branchement du module dans `apps/api` (R4). Contrôleur et instantané : R4.
 * Requiert `ApiCoreModule` et `ApiPrismaModule` (globaux).
 */
@Module({
  imports: [ApiAlertsModule, ApiAnalysisModule],
  controllers: [],
  providers: [{ provide: RadarCollector, useClass: UnavailableRadarCollector }, RadarJobsService],
  exports: [RadarJobsService],
})
export class ApiRadarModule {}
