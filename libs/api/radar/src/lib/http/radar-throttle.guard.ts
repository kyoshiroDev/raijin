import { CanActivate, ExecutionContext, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { AuthContext } from '@raijin/api-auth';
import { ApiException } from '@raijin/api-core';
import type { Request } from 'express';

export const RADAR_THROTTLER = 'radar';
/** Consultations du radar par minute et **par utilisateur** (docs/RADAR.md §7), en plus de la limite globale par IP. */
export const RADAR_PER_USER_PER_MINUTE = 60;
const WINDOW_MS = 60_000;

/**
 * Limite de `GET radar` par utilisateur (stockage du throttler global : Redis, repli mémoire). Placée après
 * `AuthGuard` (identité connue) et avant `RadarPlanGuard` (une rafale ne coûte pas de lecture des droits en base).
 */
@Injectable()
export class RadarThrottleGuard implements CanActivate {
  constructor(@Inject(ThrottlerStorage) private readonly storage: ThrottlerStorage) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const auth = context.switchToHttp().getRequest<Request & { auth?: AuthContext }>().auth;
    if (!auth) throw ApiException.auth('AUTH_SESSION_EXPIRED', HttpStatus.UNAUTHORIZED);
    const record = await this.storage.increment(`${RADAR_THROTTLER}:u:${auth.userId}`, WINDOW_MS, RADAR_PER_USER_PER_MINUTE, 0, RADAR_THROTTLER);
    if (record.totalHits > RADAR_PER_USER_PER_MINUTE) throw new ApiException('RATE_LIMITED', HttpStatus.TOO_MANY_REQUESTS);
    return true;
  }
}
