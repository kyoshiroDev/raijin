import { randomBytes } from 'node:crypto';
import { BOT_GROUP_ANALYSES_PER_HOUR } from '@raijin/shared-contracts';
import { isValidBotUsername, normalizeBaseUrl } from '@raijin/bot-util';
import * as z from 'zod';
import { SecretValue } from './secret-value';

/**
 * Configuration du bot (docs/ENV.md, bloc « Bot Telegram »), validée par Zod au démarrage.
 * Les secrets ne sont jamais affichés : ni dans les erreurs (seuls les noms de variables y figurent),
 * ni dans les journaux (`SecretValue`). Production : refus de `BOT_TRANSPORT=fake`, d'une racine
 * Bot API non officielle et d'un secret manquant.
 */
export const TELEGRAM_OFFICIAL_API_ROOT = 'https://api.telegram.org';
/** Racine du faux serveur Bot API local (mode `fake`). */
export const TELEGRAM_FAKE_API_ROOT = 'http://localhost:8081';
/** Token factice du mode `fake` : format valide pour grammY, inutilisable chez Telegram. */
export const TELEGRAM_FAKE_BOT_TOKEN = '1000000001:FAKE-raijin-shield-local-only-token';

export const BOT_TRANSPORTS = ['polling', 'webhook', 'fake'] as const;
export type BotTransport = (typeof BOT_TRANSPORTS)[number];

const empty = (value: unknown) => (typeof value === 'string' && value.trim() === '' ? undefined : value);
const optional = <T extends z.ZodType>(schema: T) => z.preprocess(empty, schema.optional());
const withDefault = <T extends z.ZodType>(schema: T, fallback: z.input<T>) => z.preprocess(empty, schema.default(fallback as never));
const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
const httpUrl = z.string().refine((value) => {
  try {
    normalizeBaseUrl(value);
    return true;
  } catch {
    return false;
  }
}, 'URL http(s) invalide');

const envSchema = z.object({
  NODE_ENV: withDefault(z.enum(['development', 'test', 'production']), 'development'),
  BOT_TRANSPORT: optional(z.enum(BOT_TRANSPORTS)),
  TELEGRAM_BOT_TOKEN: optional(z.string().regex(/^\d{5,16}:[A-Za-z0-9_-]{30,64}$/, 'format de token Telegram invalide')),
  TELEGRAM_WEBHOOK_SECRET: optional(z.string().regex(/^[A-Za-z0-9_-]{32,256}$/, '32 à 256 caractères A-Z a-z 0-9 _ -')),
  TELEGRAM_BOT_USERNAME: withDefault(z.string().refine(isValidBotUsername, 'identifiant de bot invalide'), 'RaijinShieldBot'),
  TELEGRAM_API_ROOT: optional(httpUrl),
  BOT_WEBHOOK_URL: optional(httpUrl),
  BOT_PORT: withDefault(int(1, 65_535), 3300),
  RAIJIN_API_INTERNAL_URL: withDefault(httpUrl, 'http://localhost:3100/api/v1'),
  BOT_SERVICE_TOKEN: optional(z.string().min(32, '32 caractères au moins').max(512)),
  BOT_LOG_SALT: optional(z.string().min(32, '32 caractères au moins').max(512)),
  BOT_REDIS_URL: optional(z.string().regex(/^rediss?:\/\/\S+$/, 'URL redis:// invalide')),
  BOT_BULLMQ_PREFIX: withDefault(z.string().regex(/^[a-z0-9-]{1,32}$/), 'raijin-bot'),
  BOT_GROUP_ANALYSES_PER_HOUR: withDefault(int(1, 200), BOT_GROUP_ANALYSES_PER_HOUR),
  BOT_ALERT_POLL_SECONDS: withDefault(int(5, 120), 10),
  /** Relève des alertes Telegram (`off` : instance sans envoi d'alertes, ex. réplique de secours). */
  BOT_ALERT_WORKER: withDefault(z.enum(['on', 'off']), 'on'),
  BOT_API_TIMEOUT_MS: withDefault(int(500, 30_000), 8_000),
  APP_URL: withDefault(httpUrl, 'https://app.raijinshield.com'),
  API_URL: withDefault(httpUrl, 'https://api.raijinshield.com'),
  LANDING_URL: withDefault(httpUrl, 'https://raijinshield.com'),
});

export interface BotConfig {
  readonly env: 'development' | 'test' | 'production';
  readonly transport: BotTransport;
  readonly port: number;
  readonly telegram: {
    readonly token: SecretValue;
    readonly apiRoot: string;
    readonly username: string;
    readonly webhookSecret: SecretValue | null;
    readonly webhookUrl: string | null;
  };
  readonly api: {
    /** URL interne de l'API (`…/api/v1`), réseau Docker interne en production. */
    readonly internalUrl: string;
    /** `null` hors production si absent : le bot ne peut alors parler qu'à un faux `RaijinApi`. */
    readonly serviceToken: SecretValue | null;
    readonly timeoutMs: number;
  };
  /** `null` hors production si absent : état en mémoire (un seul processus). */
  readonly redisUrl: SecretValue | null;
  readonly bullmqPrefix: string;
  /** Sel HMAC des identifiants de chat journalisés (aléatoire par processus hors production si absent). */
  readonly logSalt: SecretValue;
  readonly links: { readonly appUrl: string; readonly publicApiUrl: string; readonly landingUrl: string };
  readonly groupAnalysesPerHour: number;
  readonly alertPollSeconds: number;
  /** Travailleur d'alertes actif (`BOT_ALERT_WORKER`, `on` par défaut). */
  readonly alertWorkerEnabled: boolean;
}

/** Erreur de configuration : noms de variables et raisons seulement, jamais de valeur. */
export class BotConfigError extends Error {
  constructor(readonly issues: readonly string[]) {
    super(`Configuration du bot invalide : ${issues.join(' ; ')}`);
    this.name = 'BotConfigError';
  }
}

function sameOrigin(a: string, b: string): boolean {
  return normalizeBaseUrl(a) === normalizeBaseUrl(b);
}

/** Lit et valide la configuration depuis un objet d'environnement (`process.env` par défaut côté app). */
export function loadBotConfig(source: Readonly<Record<string, string | undefined>>): BotConfig {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    throw new BotConfigError(parsed.error.issues.map((issue) => `${issue.path.join('.')} : ${issue.message}`));
  }
  const env = parsed.data;
  const production = env.NODE_ENV === 'production';
  const transport: BotTransport = env.BOT_TRANSPORT ?? (production ? 'webhook' : 'polling');
  const issues: string[] = [];

  if (production) {
    if (transport === 'fake') issues.push('BOT_TRANSPORT : « fake » interdit en production');
    if (env.TELEGRAM_API_ROOT !== undefined && !sameOrigin(env.TELEGRAM_API_ROOT, TELEGRAM_OFFICIAL_API_ROOT)) {
      issues.push(`TELEGRAM_API_ROOT : seule ${TELEGRAM_OFFICIAL_API_ROOT} est acceptée en production`);
    }
    for (const name of ['TELEGRAM_BOT_TOKEN', 'BOT_SERVICE_TOKEN', 'BOT_LOG_SALT', 'BOT_REDIS_URL'] as const) {
      if (env[name] === undefined) issues.push(`${name} : requis en production`);
    }
    for (const name of ['APP_URL', 'API_URL', 'LANDING_URL'] as const) {
      if (!env[name].startsWith('https://')) issues.push(`${name} : https requis en production`);
    }
  }
  if (transport === 'webhook') {
    if (env.TELEGRAM_WEBHOOK_SECRET === undefined) issues.push('TELEGRAM_WEBHOOK_SECRET : requis en mode webhook');
    if (env.BOT_WEBHOOK_URL === undefined || !env.BOT_WEBHOOK_URL.startsWith('https://')) {
      issues.push('BOT_WEBHOOK_URL : URL https requise en mode webhook');
    }
  }
  if (transport !== 'fake' && env.TELEGRAM_BOT_TOKEN === undefined && !production) {
    issues.push('TELEGRAM_BOT_TOKEN : requis en polling et en webhook (sans compte Telegram : BOT_TRANSPORT=fake)');
  }
  if (issues.length > 0) throw new BotConfigError(issues);

  const token = transport === 'fake' ? TELEGRAM_FAKE_BOT_TOKEN : (env.TELEGRAM_BOT_TOKEN as string);
  const apiRoot = env.TELEGRAM_API_ROOT ?? (transport === 'fake' ? TELEGRAM_FAKE_API_ROOT : TELEGRAM_OFFICIAL_API_ROOT);
  return {
    env: env.NODE_ENV,
    transport,
    port: env.BOT_PORT,
    telegram: {
      token: new SecretValue(token),
      apiRoot: normalizeBaseUrl(apiRoot),
      username: env.TELEGRAM_BOT_USERNAME,
      webhookSecret: env.TELEGRAM_WEBHOOK_SECRET ? new SecretValue(env.TELEGRAM_WEBHOOK_SECRET) : null,
      webhookUrl: env.BOT_WEBHOOK_URL ?? null,
    },
    api: {
      internalUrl: normalizeBaseUrl(env.RAIJIN_API_INTERNAL_URL),
      serviceToken: env.BOT_SERVICE_TOKEN ? new SecretValue(env.BOT_SERVICE_TOKEN) : null,
      timeoutMs: env.BOT_API_TIMEOUT_MS,
    },
    redisUrl: env.BOT_REDIS_URL ? new SecretValue(env.BOT_REDIS_URL) : null,
    bullmqPrefix: env.BOT_BULLMQ_PREFIX,
    logSalt: new SecretValue(env.BOT_LOG_SALT ?? randomBytes(32).toString('hex')),
    links: {
      appUrl: normalizeBaseUrl(env.APP_URL),
      publicApiUrl: normalizeBaseUrl(env.API_URL),
      landingUrl: normalizeBaseUrl(env.LANDING_URL),
    },
    groupAnalysesPerHour: env.BOT_GROUP_ANALYSES_PER_HOUR,
    alertPollSeconds: env.BOT_ALERT_POLL_SECONDS,
    alertWorkerEnabled: env.BOT_ALERT_WORKER === 'on',
  };
}
