import { join } from 'node:path';
import { Test } from '@nestjs/testing';
import { JobRegistry } from '@raijin/api-alerts';
import { ApiCoreModule, testConfig } from '@raijin/api-core';
import { ApiPrismaModule } from '@raijin/api-prisma';
import { ApiRadarModule } from './api-radar.module';
import { RadarCollector, UnavailableRadarCollector } from './collector/radar-collector.port';
import { SolanaRadarCollector } from './collector/solana-radar-collector';
import { RadarController } from './http/radar.controller';
import { RadarJobsService } from './jobs/radar-jobs.service';

describe('ApiRadarModule', () => {
  it('se compile avec le socle, déclare ses jobs et fournit un collecteur sans appel externe par défaut', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [ApiCoreModule.forRoot(testConfig()), ApiPrismaModule, ApiRadarModule] }).compile();
    await moduleRef.init();
    expect(moduleRef.get(RadarJobsService)).toBeInstanceOf(RadarJobsService);
    const collector = moduleRef.get(RadarCollector, { strict: false });
    expect(collector).toBeInstanceOf(UnavailableRadarCollector);
    expect(await collector.discover()).toEqual({ candidates: [], failures: [{ source: 'dexscreener', code: 'RADAR_COLLECTOR_UNAVAILABLE' }] });
    expect(await collector.check([])).toMatchObject({ results: [] });
    const registry = moduleRef.get(JobRegistry, { strict: false });
    expect(registry.get('radar-discover')?.queue).toBe('radar');
    expect(registry.get('radar-check')?.queue).toBe('radar');
    expect(registry.get('radar-purge')?.queue).toBe('maintenance');
    await moduleRef.close();
  });

  it('radar actif : adaptateur de SolanaDataService.radar ; mode fixtures : collecteur indisponible (jamais de réseau)', async () => {
    for (const [env, expected] of [
      [{ RADAR_ENABLED: '1' }, SolanaRadarCollector],
      [{ RADAR_ENABLED: '1', ANALYSIS_FIXTURES: '1', ANALYSIS_FIXTURES_DIR: join(__dirname, '..', '..', '..', 'solana', 'src', 'fixtures') }, UnavailableRadarCollector],
    ] as const) {
      const moduleRef = await Test.createTestingModule({ imports: [ApiCoreModule.forRoot(testConfig(env)), ApiPrismaModule, ApiRadarModule] }).compile();
      expect(moduleRef.get(RadarCollector, { strict: false })).toBeInstanceOf(expected);
      expect(moduleRef.get(RadarController, { strict: false })).toBeInstanceOf(RadarController);
      await moduleRef.close();
    }
  });
});
