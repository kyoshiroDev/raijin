import { Controller, Get, Header, Logger, Query, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthGuard, OptionalAuth, OptionalAuthGuard, type AuthContext } from '@raijin/api-auth';
import { RadarAccessService, RadarEnabledGuard, RadarPlanGuard } from '@raijin/api-billing';
import { errorCode, ZodValidationPipe } from '@raijin/api-core';
import { radarListQuerySchema, type RadarAccessResponse, type RadarListQuery, type RadarListResponse } from '@raijin/shared-contracts';
import { RadarListService } from '../list/radar-list.service';
import { RadarThrottleGuard } from './radar-throttle.guard';

/**
 * Radar des nouveaux tokens (`/api/v1/radar`, docs/RADAR.md §7). Lecture seule, **aucun appel externe** : les données
 * viennent des jobs (table `RadarEntry`). Droits relus en base à chaque requête : Pro, essai Pro actif ou Pro offert,
 * **e-mail vérifié** (comme le scan de wallet) ; sinon 403 `RADAR_PLAN_REQUIRED`, sans aucune donnée. Radar coupé sur
 * ce serveur (`RADAR_ENABLED` différent de `1`, décision D3) : 404 `RADAR_DISABLED` sur `GET radar`, `enabled: false`
 * sur `GET radar/access`.
 */
@ApiTags('radar')
@Controller('radar')
export class RadarController {
  private readonly logger = new Logger('Radar');

  constructor(
    private readonly radar: RadarListService,
    private readonly access: RadarAccessService,
  ) {}

  /**
   * Ordre des contrôles : radar ouvert (404 `RADAR_DISABLED`) → session (401) → débit par utilisateur (429) → plan et
   * e-mail (403) → requête (400).
   */
  @Get()
  @UseGuards(RadarEnabledGuard, AuthGuard, RadarThrottleGuard, RadarPlanGuard)
  // `no-store` : aucune donnée Pro ne reste dans le cache du navigateur après déconnexion ou retour en Gratuit ;
  // le rafraîchissement est piloté par `meta.nextRefreshAt`.
  @Header('Cache-Control', 'private, no-store')
  @ApiOperation({ summary: 'Tokens Solana récents, triés par date de découverte (Pro et essai Pro), pagination par curseur.' })
  list(@Query(new ZodValidationPipe(radarListQuerySchema)) query: RadarListQuery): Promise<RadarListResponse> {
    return this.radar.list(query);
  }

  /**
   * Session facultative ; jamais de 403 : `allowed: false` pour un visiteur, un Gratuit ou un e-mail non vérifié.
   * Radar coupé : `enabled: false` et `allowed: false` (aucune lecture en base).
   */
  @Get('access')
  @UseGuards(OptionalAuthGuard)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Droit au radar (écran d’accroche du Gratuit, sans donnée).' })
  async check(@OptionalAuth() auth: AuthContext | null): Promise<RadarAccessResponse> {
    let allowed = false;
    try {
      allowed = await this.access.isAllowed(auth?.userId ?? null);
    } catch (error) {
      this.logger.warn(`Droit au radar non lu (${errorCode(error)})`);
    }
    return this.radar.access(allowed);
  }
}
