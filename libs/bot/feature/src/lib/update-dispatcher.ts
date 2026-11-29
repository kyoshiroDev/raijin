import type { Update } from 'grammy/types';

export type DispatchResult = 'accepted' | 'duplicate' | 'busy';

export interface UpdateDispatcherOptions {
  /** Mises à jour en attente ou en cours au plus ; au-delà : `busy` (503, Telegram renverra). */
  readonly maxPending?: number;
  /** Identifiants récents gardés pour écarter un renvoi de Telegram. */
  readonly rememberIds?: number;
  readonly onError?: (error: unknown) => void;
}

/** Chat d'une mise à jour, pour sérialiser le traitement par chat. */
export function updateChatKey(update: Update): string {
  const chatId = update.message?.chat.id ?? update.callback_query?.message?.chat.id ?? update.callback_query?.from.id ?? update.my_chat_member?.chat.id;
  return chatId === undefined ? 'none' : String(chatId);
}

/**
 * Webhook : la requête de Telegram reçoit sa réponse dès que la mise à jour est acceptée (réponse
 * rapide, aucune analyse dans la requête HTTP). Les mises à jour d'un même chat sont traitées dans
 * l'ordre, une à la fois (pas de course entre deux messages du même chat) ; les chats différents en
 * parallèle. Charge bornée, doublons (`update_id` déjà vu) écartés, arrêt propre par `drain()`.
 */
export class UpdateDispatcher {
  private readonly chains = new Map<string, Promise<void>>();
  private readonly seen = new Set<number>();
  private pending = 0;
  private closed = false;
  private readonly maxPending: number;
  private readonly rememberIds: number;

  constructor(
    private readonly handle: (update: Update) => Promise<void>,
    private readonly options: UpdateDispatcherOptions = {},
  ) {
    this.maxPending = options.maxPending ?? 256;
    this.rememberIds = options.rememberIds ?? 2_048;
  }

  get size(): number {
    return this.pending;
  }

  accept(update: Update): DispatchResult {
    if (this.seen.has(update.update_id)) return 'duplicate';
    if (this.closed || this.pending >= this.maxPending) return 'busy';
    this.seen.add(update.update_id);
    if (this.seen.size > this.rememberIds) {
      const oldest = this.seen.values().next().value;
      if (oldest !== undefined) this.seen.delete(oldest);
    }
    const key = updateChatKey(update);
    this.pending += 1;
    const previous = this.chains.get(key) ?? Promise.resolve();
    const next = previous
      .then(() => this.handle(update))
      .catch((error: unknown) => this.options.onError?.(error))
      .finally(() => {
        this.pending -= 1;
        if (this.chains.get(key) === next) this.chains.delete(key);
      });
    this.chains.set(key, next);
    return 'accepted';
  }

  /** Refuse les nouvelles mises à jour et attend la fin des autres (au plus `timeoutMs`). */
  async drain(timeoutMs = 10_000): Promise<void> {
    this.closed = true;
    let handle: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<void>((resolve) => {
      handle = setTimeout(resolve, timeoutMs);
    });
    await Promise.race([Promise.allSettled([...this.chains.values()]).then(() => undefined), timeout]);
    clearTimeout(handle);
  }
}
