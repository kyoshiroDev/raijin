import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable, Module } from '@nestjs/common';
import { APP_CONFIG, ApiException, hasRadarAccess, PLAN_POLICY_USER_SELECT, planPolicyLimits, resolvePlanPolicy, type AppConfig, type PlanPolicy } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';
import { RADAR_ERROR_MESSAGES } from '@raijin/shared-contracts';
import { BillingClock } from '../domain/billing-ports';

/** 403 `RADAR_PLAN_REQUIRED` (message neutre du contrat, aucune donnée du radar). */
export function radarPlanRequired(): ApiException {
  return new ApiException('RADAR_PLAN_REQUIRED', HttpStatus.FORBIDDEN, RADAR_ERROR_MESSAGES.RADAR_PLAN_REQUIRED);
}

/** 404 `RADAR_DISABLED` : radar coupé sur ce serveur (décision D3), message neutre, aucune donnée ni instantané. */
export function radarDisabled(): ApiException {
  return new ApiException('RADAR_DISABLED', HttpStatus.NOT_FOUND, RADAR_ERROR_MESSAGES.RADAR_DISABLED);
}

/**
 * Droits au radar (v1.1, docs/RADAR.md §7), relus en base à chaque requête (jamais depuis le jeton ni le front) :
 * Pro, essai Pro actif et Pro offert = oui ; Gratuit et visiteur anonyme = non. La seule règle de plan est le droit
 * `entitlements.radar` de `resolvePlanPolicy` (aucune duplication), complétée par l'e-mail vérifié (`emailVerified`).
 */
@Injectable()
export class RadarAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly clock: BillingClock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  /** Politique effective de l'utilisateur, `null` pour un visiteur anonyme ou un compte disparu. */
  private async policy(userId: string | null | undefined): Promise<PlanPolicy | null> {
    if (!userId) return null;
    const user = await this.prisma.user.findUnique({ where: { id: userId }, select: PLAN_POLICY_USER_SELECT });
    if (!user) return null;
    return resolvePlanPolicy(user, planPolicyLimits(this.config), this.clock.now());
  }

  /** Radar ouvert sur ce serveur (`RADAR_ENABLED=1`, décision D3). */
  get enabled(): boolean {
    return this.config.radar.enabled;
  }

  /**
   * `GET radar/access` (session facultative) : `false` pour un visiteur anonyme. Ne lève jamais de 403.
   * E-mail vérifié exigé en plus du droit `radar`, comme le scan de wallet (`WalletAccessService`) : un compte non
   * confirmé (essai compris) voit l'écran d'accroche et reçoit 403 `RADAR_PLAN_REQUIRED` sur `GET radar`.
   */
  async isAllowed(userId: string | null | undefined): Promise<boolean> {
    // Radar coupé : personne n'y a droit (et aucune lecture en base).
    if (!this.enabled) return false;
    const policy = await this.policy(userId);
    return policy !== null && policy.emailVerified && hasRadarAccess(policy);
  }

  /**
   * `GET radar` : radar coupé → 404 `RADAR_DISABLED`, vérifié **avant** le plan (un Pro ne lit jamais « fait partie du
   * plan Pro ») ; sinon droit manquant → 403 `RADAR_PLAN_REQUIRED`.
   */
  async requireAccess(userId: string | null | undefined): Promise<void> {
    if (!this.enabled) throw radarDisabled();
    if (!(await this.isAllowed(userId))) throw radarPlanRequired();
  }
}

/**
 * Garde de route : à placer **après** `AuthGuard` (`@UseGuards(AuthGuard, RadarPlanGuard)`), qui pose
 * `req.auth`. Sans `req.auth` (garde utilisée seule), la requête est refusée en 403 `RADAR_PLAN_REQUIRED`.
 */
@Injectable()
export class RadarPlanGuard implements CanActivate {
  constructor(private readonly access: RadarAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ auth?: { userId?: string } }>();
    await this.access.requireAccess(req.auth?.userId ?? null);
    return true;
  }
}

/**
 * Garde de route à placer **en premier** sur `GET radar` (avant la session, le débit et le plan) : radar coupé →
 * 404 `RADAR_DISABLED` pour tout le monde, visiteur compris, sans lecture en base.
 */
@Injectable()
export class RadarEnabledGuard implements CanActivate {
  constructor(private readonly access: RadarAccessService) {}

  canActivate(): boolean {
    if (!this.access.enabled) throw radarDisabled();
    return true;
  }
}

/**
 * Module léger à importer par `ApiRadarModule` (sans charger tout `ApiBillingModule`). Requiert
 * `ApiCoreModule` et `ApiPrismaModule` (globaux).
 */
@Module({
  providers: [BillingClock, RadarAccessService, RadarEnabledGuard, RadarPlanGuard],
  exports: [BillingClock, RadarAccessService, RadarEnabledGuard, RadarPlanGuard],
})
export class RadarAccessModule {}
