import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { RadarAccessResponse, RadarListResponse, RadarVerdictFilter } from '@raijin/shared-contracts';
import { firstValueFrom } from 'rxjs';
import { API_BASE_URL } from '../config/api-config';
import { loadContracts } from '../contracts';

/** Requête d'une page du radar. Aucun paramètre de tri : la date de découverte est le seul ordre (docs/RADAR.md §7). */
export interface RadarPageRequest {
  /** `null` = tous les verdicts. */
  readonly verdict: RadarVerdictFilter | null;
  /** Curseur opaque renvoyé par l'API, transmis tel quel ; `null` = première page. */
  readonly cursor: string | null;
  readonly limit: number;
}

/** Paramètres de `GET radar` (contrat `radarListQuerySchema`, strict). */
export function radarListParams(request: RadarPageRequest): HttpParams {
  let params = new HttpParams().set('limit', String(request.limit));
  if (request.verdict) params = params.set('verdict', request.verdict);
  if (request.cursor) params = params.set('cursor', request.cursor);
  return params;
}

/**
 * Client HTTP du radar (`/api/v1/radar`), réponses validées par les contrats Zod (chargés à la
 * demande). Lecture seule : aucune requête ne déclenche d'appel externe côté API.
 */
@Injectable({ providedIn: 'root' })
export class RadarApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL);

  async list(request: RadarPageRequest): Promise<RadarListResponse> {
    const [body, contracts] = await Promise.all([
      firstValueFrom(this.http.get(`${this.base}/radar`, { params: radarListParams(request) })),
      loadContracts(),
    ]);
    return contracts.radarListResponseSchema.parse(body);
  }

  /** Droits d'accès (session facultative) : écran d'accroche du Gratuit, sans aucune donnée de token. */
  async access(): Promise<RadarAccessResponse> {
    const [body, contracts] = await Promise.all([firstValueFrom(this.http.get(`${this.base}/radar/access`)), loadContracts()]);
    return contracts.radarAccessResponseSchema.parse(body);
  }
}
