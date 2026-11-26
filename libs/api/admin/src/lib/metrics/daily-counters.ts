import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import type { Mailer } from '@raijin/api-notifications';
import type { Request, Response } from 'express';
import { Observable, tap } from 'rxjs';
import { AdminStore } from '../common/admin-store';
import { utcDay } from '../common/range';

/**
 * Compteurs techniques journaliers (jour UTC) lus par la santé et les agrégats nocturnes. Aucune donnée personnelle.
 * `analyses_failed` : `POST /analyses` terminé en 5xx (échec complet : aucun résultat rendu, rien n'est enregistré
 * dans `TokenAnalysis`) ; les refus 4xx (adresse invalide, token introuvable, quota) n'en sont pas.
 * `radar_views` : ouvertures de l'écran radar (`GET /radar/access` réussi, un appel par entrée sur l'écran, docs/RADAR.md
 * §10) ; `radar_teaser_views` : celles qui affichent l'accroche Pro (`allowed: false`). Ni utilisateur, ni mint, ni
 * cookie : un simple compteur côté serveur (aucun GA4 dans l'app, donc rien à consentir).
 */
export const DAILY_COUNTER_FIELDS = [
  'api_requests',
  'api_errors_5xx',
  'emails_sent',
  'emails_failed',
  'analyses_failed',
  'radar_views',
  'radar_teaser_views',
] as const;
export type DailyCounterField = (typeof DAILY_COUNTER_FIELDS)[number];
export type DailyCounterValues = Readonly<Record<DailyCounterField, number>>;

/** TTL 8 jours : agrégation J-1 et recalcul J-2 / J-3, avec marge. */
export const DAILY_COUNTER_TTL_S = 8 * 86_400;

export function dailyCounterKey(day: string): string {
  return `admin:counters:${day}`;
}

function toCount(value: string | undefined): number {
  return value !== undefined && /^\d{1,15}$/.test(value) ? Number(value) : 0;
}

/**
 * Compteurs Redis `admin:counters:<jour>` (requêtes et 5xx de l'API, e-mails envoyés et en échec). L'écriture n'est
 * jamais attendue par la requête et ne la fait jamais échouer.
 */
@Injectable()
export class DailyCounters {
  constructor(private readonly store: AdminStore) {}

  /** Horloge (remplacée dans les tests). */
  now(): Date {
    return new Date();
  }

  record(field: DailyCounterField, by = 1): void {
    void this.store.increment(dailyCounterKey(utcDay(this.now())), { [field]: by }, DAILY_COUNTER_TTL_S).catch(() => undefined);
  }

  /** Compteurs d'un jour ; `null` si le stockage ne répond pas. */
  async read(day: string): Promise<DailyCounterValues | null> {
    try {
      const [hash] = await this.store.readHashes([dailyCounterKey(day)]);
      return Object.fromEntries(DAILY_COUNTER_FIELDS.map((field) => [field, toCount(hash?.[field])])) as Record<DailyCounterField, number>;
    } catch {
      return null;
    }
  }
}

/** Route de l'analyse (`POST /api/v1/analyses`, préfixe global compris) : motif Express de la route résolue. */
const ANALYSIS_ROUTE = /(?:^|\/)analyses\/?$/;

/** La requête est-elle un lancement d'analyse (`POST …/analyses`) ? */
export function isAnalysisRequest(request: Pick<Request, 'method'> & { route?: { path?: unknown } } | undefined): boolean {
  const path = request?.route?.path;
  return request?.method === 'POST' && typeof path === 'string' && ANALYSIS_ROUTE.test(path);
}

/** Route des droits du radar (`GET /api/v1/radar/access`) : appelée une fois à chaque ouverture de l'écran. */
const RADAR_ACCESS_ROUTE = /(?:^|\/)radar\/access\/?$/;

/** La requête est-elle une ouverture de l'écran radar (`GET …/radar/access`) ? */
export function isRadarAccessRequest(request: Pick<Request, 'method'> & { route?: { path?: unknown } } | undefined): boolean {
  const path = request?.route?.path;
  return request?.method === 'GET' && typeof path === 'string' && RADAR_ACCESS_ROUTE.test(path);
}

/** Réponse de `GET radar/access` : seul `allowed` est lu (jamais conservé avec la requête). */
function radarAllowed(body: unknown): boolean | null {
  if (!body || typeof body !== 'object') return null;
  const allowed = (body as { allowed?: unknown }).allowed;
  return typeof allowed === 'boolean' ? allowed : null;
}

/**
 * Intercepteur global (enregistré par `ApiAdminModule`) : une requête comptée par réponse, une erreur 5xx quand le
 * statut final est ≥ 500, une analyse en échec complet quand c'est `POST /analyses` qui finit en 5xx, et une vue du
 * radar (accroche Pro ou liste) quand `GET /radar/access` répond. Ni chemin, ni IP, ni identifiant ne sont conservés.
 */
@Injectable()
export class RequestMetricsInterceptor implements NestInterceptor {
  constructor(private readonly counters: DailyCounters) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') return next.handle();
    const http = context.switchToHttp();
    const response = http.getResponse<Response>();
    const request = http.getRequest<Request | undefined>();
    this.counters.record('api_requests');
    // Le statut final (filtre d'exception compris) n'est connu qu'à la fin de la réponse.
    response.once?.('finish', () => {
      if (response.statusCode < 500) return;
      this.counters.record('api_errors_5xx');
      if (isAnalysisRequest(request)) this.counters.record('analyses_failed');
    });
    const radar = isRadarAccessRequest(request);
    return next.handle().pipe(
      tap({
        next: (body: unknown) => {
          if (!radar) return;
          const allowed = radarAllowed(body);
          if (allowed === null) return;
          this.counters.record('radar_views');
          if (!allowed) this.counters.record('radar_teaser_views');
        },
        error: () => undefined,
      }),
    );
  }
}

const COUNTED = Symbol('raijin:mail-counted');

/**
 * Décore l'instance partagée du `Mailer` (`api-notifications`) pour compter les e-mails envoyés et en échec, sans
 * modifier les services d'envoi. Idempotent (un seul habillage par instance) ; l'erreur d'envoi est relancée telle quelle.
 */
export function countMailer(mailer: Mailer, counters: DailyCounters): void {
  const target = mailer as Mailer & { [COUNTED]?: true };
  if (target[COUNTED]) return;
  const send = mailer.send.bind(mailer);
  target.send = async (message) => {
    try {
      await send(message);
      counters.record('emails_sent');
    } catch (error) {
      counters.record('emails_failed');
      throw error;
    }
  };
  target[COUNTED] = true;
}
