import type { BotConfig, BotState, BotStateStore, RaijinApi, TelegramSender } from '@raijin/bot-data-access';
import type { BotChatKind, BotChatType, BotLang } from '@raijin/shared-contracts';
import type { Context } from 'grammy';

/**
 * Journal du bot (docs/BOT.md §10) : messages courts écrits par Raijin, jamais de contenu de message,
 * jamais de token. Implémenté par le `Logger` de Nest dans `apps/bot`, silencieux en test.
 */
export interface BotLogger {
  log(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export const SILENT_BOT_LOGGER: BotLogger = { log: () => undefined, warn: () => undefined, error: () => undefined };

/** Dépendances des composers : tout passe par des ports (API interne, état, envoi limité). */
export interface BotDeps {
  readonly config: BotConfig;
  readonly api: RaijinApi;
  readonly state: BotState;
  /** Magasin brut de l'état (caches de compte et de réglages de groupe). */
  readonly store: BotStateStore;
  readonly sender: TelegramSender;
  readonly logger: BotLogger;
  readonly now: () => number;
  /** Délai avant le message « Analyse en cours… » (1 s, docs/BOT.md §5). */
  readonly progressDelayMs: number;
}

/** Chat pris en charge (les canaux et types inconnus sont ignorés avant d'arriver ici). */
export interface RaijinChat {
  readonly id: string;
  readonly type: BotChatType;
  readonly kind: BotChatKind;
}

/** État d'une mise à jour, posé par le premier middleware. */
export interface RaijinRequest {
  readonly chat: RaijinChat;
  /** Auteur (utilisateur Telegram), `null` pour une mise à jour sans auteur exploitable. */
  readonly userId: string | null;
  readonly languageCode: string | undefined;
  /** Langue de la réponse : compte (privé) ou groupe ; résolue au premier besoin, une seule fois. */
  lang(): Promise<BotLang>;
  /** Type de demande et issue, pour le journal (jamais de contenu). */
  kind: string;
  outcome: string;
  /**
   * Un effet de bord a été enregistré côté API (analyse décomptée du quota, suivi, liaison, réglage…) : la réservation
   * de l'`update_id` n'est alors jamais annulée, pour qu'un renvoi de Telegram ne rejoue pas la commande.
   */
  committed: boolean;
}

export type RaijinContext = Context & { raijin: RaijinRequest };

/** Note qu'un appel d'écriture de l'API a abouti pour cette mise à jour (voir `RaijinRequest.committed`). */
export function markCommitted(ctx: RaijinContext): void {
  if (ctx.raijin) ctx.raijin.committed = true;
}

/** Attend un appel d'écriture de l'API puis le note comme effet de bord de la mise à jour (`markCommitted`). */
export async function committedWrite<T>(ctx: RaijinContext, write: Promise<T>): Promise<T> {
  const result = await write;
  markCommitted(ctx);
  return result;
}
