import { Global, Module, type ExecutionContext } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { APP_CONFIG, ApiException, testConfig } from '@raijin/api-core';
import { PrismaService } from '@raijin/api-prisma';
import { RADAR_ERROR_MESSAGES } from '@raijin/shared-contracts';
import { MemoryBillingPrisma } from '../../testing/memory-billing-prisma';
import { BillingClock } from '../domain/billing-ports';
import { radarDisabled, radarPlanRequired, RadarAccessModule, RadarAccessService, RadarEnabledGuard, RadarPlanGuard } from './radar-access';

const NOW = new Date('2026-11-26T12:00:00.000Z');
const DAY = 86_400_000;
const at = (ms: number) => new Date(NOW.getTime() + ms);

function setup(env: Record<string, string> = { RADAR_ENABLED: '1' }) {
  const prisma = new MemoryBillingPrisma();
  const clock = { now: () => NOW } as BillingClock;
  const service = new RadarAccessService(prisma as unknown as PrismaService, clock, testConfig(env));
  const guard = new RadarPlanGuard(service);
  const ctx = (auth?: { userId: string }) => ({ switchToHttp: () => ({ getRequest: () => ({ auth }) }) }) as unknown as ExecutionContext;
  const user = (data: Record<string, unknown>) => prisma.addUser(data)['id'] as string;
  return { service, guard, ctx, user, prisma };
}

async function expectPlanRequired(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(ApiException);
  expect((error as ApiException).code).toBe('RADAR_PLAN_REQUIRED');
  expect((error as ApiException).getStatus()).toBe(403);
}

describe('RadarAccessService et RadarPlanGuard (radar v1.1, O1 et O4)', () => {
  it('Pro payé : autorisé', async () => {
    const { service, guard, ctx, user } = setup();
    const id = user({ plan: 'PRO' });
    expect(await service.isAllowed(id)).toBe(true);
    await expect(guard.canActivate(ctx({ userId: id }))).resolves.toBe(true);
  });

  it('essai Pro actif : autorisé ; essai échu ou terminé : refusé', async () => {
    const { service, guard, ctx, user } = setup();
    const active = user({ trialStatus: 'ACTIVE', trialStartedAt: at(-DAY), trialEndsAt: at(6 * DAY) });
    const lapsed = user({ trialStatus: 'ACTIVE', trialStartedAt: at(-7 * DAY), trialEndsAt: NOW });
    const ended = user({ trialStatus: 'ENDED', trialStartedAt: at(-8 * DAY), trialEndsAt: at(-DAY) });
    expect(await service.isAllowed(active)).toBe(true);
    await expect(guard.canActivate(ctx({ userId: active }))).resolves.toBe(true);
    expect(await service.isAllowed(lapsed)).toBe(false);
    expect(await service.isAllowed(ended)).toBe(false);
    await expectPlanRequired(guard.canActivate(ctx({ userId: ended })));
  });

  it('Pro offert en cours : autorisé', async () => {
    const { service, user } = setup();
    expect(await service.isAllowed(user({ proGrantedUntil: at(DAY) }))).toBe(true);
    expect(await service.isAllowed(user({ proGrantedUntil: at(-1) }))).toBe(false);
  });

  it('Gratuit : 403 RADAR_PLAN_REQUIRED avec le message neutre du contrat', async () => {
    const { service, guard, ctx, user } = setup();
    const id = user({});
    expect(await service.isAllowed(id)).toBe(false);
    await expectPlanRequired(service.requireAccess(id));
    await expectPlanRequired(guard.canActivate(ctx({ userId: id })));
    expect(radarPlanRequired().getResponse()).toEqual({ code: 'RADAR_PLAN_REQUIRED', message: RADAR_ERROR_MESSAGES.RADAR_PLAN_REQUIRED });
  });

  it('e-mail non vérifié (Pro ou essai) : refusé, comme le scan de wallet', async () => {
    const { service, guard, ctx, user } = setup();
    const pro = user({ plan: 'PRO', emailVerifiedAt: null });
    const trial = user({ trialStatus: 'ACTIVE', trialStartedAt: at(-DAY), trialEndsAt: at(6 * DAY), emailVerifiedAt: null });
    expect(await service.isAllowed(pro)).toBe(false);
    expect(await service.isAllowed(trial)).toBe(false);
    await expectPlanRequired(guard.canActivate(ctx({ userId: pro })));
  });

  it('visiteur anonyme ou compte inconnu : refusé (jamais d’erreur sur isAllowed)', async () => {
    const { service, guard, ctx } = setup();
    expect(await service.isAllowed(null)).toBe(false);
    expect(await service.isAllowed(undefined)).toBe(false);
    expect(await service.isAllowed('0195a0c4-0000-7000-8000-0000000000ff')).toBe(false);
    await expectPlanRequired(guard.canActivate(ctx()));
  });

  it('radar coupé (RADAR_ENABLED=0, décision D3) : 404 RADAR_DISABLED avant le plan, même pour un Pro, sans lecture en base', async () => {
    const { service, guard, ctx, user, prisma } = setup({ RADAR_ENABLED: '0' });
    const pro = user({ plan: 'PRO' });
    const findUnique = jest.spyOn(prisma.user, 'findUnique');
    expect(service.enabled).toBe(false);
    expect(await service.isAllowed(pro)).toBe(false);
    for (const promise of [service.requireAccess(pro), guard.canActivate(ctx({ userId: pro })), service.requireAccess(null)]) {
      const error = await promise.then(() => null, (e: unknown) => e);
      expect(error).toBeInstanceOf(ApiException);
      expect((error as ApiException).code).toBe('RADAR_DISABLED');
      expect((error as ApiException).getStatus()).toBe(404);
    }
    expect(findUnique).not.toHaveBeenCalled();
    expect(radarDisabled().getResponse()).toEqual({ code: 'RADAR_DISABLED', message: RADAR_ERROR_MESSAGES.RADAR_DISABLED });
    expect(() => new RadarEnabledGuard(service).canActivate()).toThrow(ApiException);
  });

  it('RadarEnabledGuard : laisse passer quand le radar est ouvert ; sans valeur en test, radar coupé', () => {
    expect(new RadarEnabledGuard(setup().service).canActivate()).toBe(true);
    expect(setup({}).service.enabled).toBe(false);
  });

  it('RadarAccessModule fournit le service et la garde (Prisma et configuration globaux)', async () => {
    @Global()
    @Module({ providers: [{ provide: PrismaService, useValue: new MemoryBillingPrisma() }, { provide: APP_CONFIG, useValue: testConfig() }], exports: [PrismaService, APP_CONFIG] })
    class GlobalsModule {}
    const moduleRef = await Test.createTestingModule({ imports: [GlobalsModule, RadarAccessModule] }).compile();
    expect(moduleRef.get(RadarPlanGuard)).toBeInstanceOf(RadarPlanGuard);
    expect(moduleRef.get(RadarEnabledGuard)).toBeInstanceOf(RadarEnabledGuard);
    expect(await moduleRef.get(RadarAccessService).isAllowed(null)).toBe(false);
  });
});
