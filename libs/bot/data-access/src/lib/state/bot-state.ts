import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import {
  BOT_GROUP_DEDUPE_SECONDS,
  BOT_LINK_CONFIRM_TTL_SECONDS,
  BOT_RESCAN_COOLDOWN_SECONDS,
  BOT_UPDATE_DEDUPE_SECONDS,
  BOT_USER_MUTE_SECONDS,
  botLinkCodeSchema,
  telegramChatIdSchema,
  telegramUserIdSchema,
  type BotLinkCode,
} from '@raijin/shared-contracts';
import type { BotStateStore } from './bot-state-store';

/** Demandes d'un utilisateur par minute au-delà desquelles il est ignoré 10 min (docs/BOT.md §8). */
export const BOT_USER_REQUESTS_PER_MINUTE = 5;
/**
 * Appuis sur « Confirmer » / « Annuler » d'une liaison par utilisateur et par minute au-delà desquels le jeton n'est
 * plus recherché dans Redis (réponse vide). Un utilisateur normal en fait 1 ou 2 (docs/BOT.md §8).
 */
export const BOT_LINK_CALLBACKS_PER_MINUTE = 10;
/** Cache du statut d'admin d'un membre de groupe (`getChatMember`). */
export const BOT_ADMIN_CACHE_SECONDS = 300;
/** Cache du `file_id` de l'image OG par (mint, ETag). */
export const BOT_FILE_ID_CACHE_SECONDS = 600;

export interface RecentGroupScan {
  readonly messageId: number;
  /** Instant de l'analyse précédente (ms). */
  readonly at: number;
}

function shortHash(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 24);
}

/** `update_id` gardés en mémoire quand Redis est indisponible (repli d'un seul processus). */
export const BOT_UPDATE_MEMORY_IDS = 4_096;

/** Jeton d'un bouton de confirmation de liaison : 16 octets aléatoires en base64url (22 caractères). */
export const LINK_CONFIRM_NONCE_PATTERN = /^[A-Za-z0-9_-]{22}$/;

/** Liaison en attente de confirmation : le code, l'utilisateur et le chat privé qui ont ouvert le lien. */
export interface LinkConfirmation {
  readonly code: BotLinkCode;
  readonly telegramUserId: string;
  readonly chatId: string;
}

function linkConfirmKey(nonce: string): string {
  return `link:confirm:${createHash('sha256').update(`key:${nonce}`).digest('hex').slice(0, 32)}`;
}

function linkConfirmCipherKey(nonce: string): Buffer {
  return createHash('sha256').update(`seal:${nonce}`).digest();
}

/**
 * Scelle la confirmation (AES-256-GCM, clé dérivée du jeton du bouton) : Redis ne contient jamais le code de liaison
 * en clair, et le jeton seul (données du bouton) ne donne pas le code.
 */
function seal(nonce: string, value: LinkConfirmation): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', linkConfirmCipherKey(nonce), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), body]).toString('base64url');
}

function unseal(nonce: string, sealed: string): LinkConfirmation | null {
  try {
    const raw = Buffer.from(sealed, 'base64url');
    if (raw.length < 29) return null;
    const decipher = createDecipheriv('aes-256-gcm', linkConfirmCipherKey(nonce), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    const parsed = JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8')) as Record<string, unknown>;
    const code = botLinkCodeSchema.safeParse(parsed['code']);
    const user = telegramUserIdSchema.safeParse(parsed['telegramUserId']);
    const chat = telegramChatIdSchema.safeParse(parsed['chatId']);
    return code.success && user.success && chat.success ? { code: code.data, telegramUserId: user.data, chatId: chat.data } : null;
  } catch {
    return null;
  }
}

/**
 * Règles d'état du bot au-dessus d'un `BotStateStore` : anti-doublon de groupe (10 min), limite
 * horaire par groupe, mise en sourdine d'un utilisateur qui spamme, délai de « Rescan », caches
 * d'admin et de `file_id`. Les politiques (quoi répondre) restent dans `bot-feature`.
 */
export class BotState {
  /** Repli de la déduplication des mises à jour si Redis ne répond pas (ordre d'insertion = ancienneté). */
  private readonly recentUpdates = new Set<number>();

  constructor(
    private readonly store: BotStateStore,
    private readonly now: () => number = () => Date.now(),
  ) {}

  /** Mémorise l'analyse d'un token dans un groupe (message de réponse du bot). */
  async recordGroupScan(chatId: string, mint: string, messageId: number): Promise<void> {
    const value: RecentGroupScan = { messageId, at: this.now() };
    await this.store.set(`spam:scan:${chatId}:${mint}`, JSON.stringify(value), BOT_GROUP_DEDUPE_SECONDS);
  }

  /** Analyse du même token dans ce groupe il y a moins de 10 min, sinon `null`. */
  async findRecentGroupScan(chatId: string, mint: string): Promise<RecentGroupScan | null> {
    const raw = await this.store.get(`spam:scan:${chatId}:${mint}`);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<RecentGroupScan>;
      return Number.isSafeInteger(parsed.messageId) && Number.isFinite(parsed.at)
        ? { messageId: parsed.messageId as number, at: parsed.at as number }
        : null;
    } catch {
      return null;
    }
  }

  /**
   * Réserve une analyse dans la limite horaire du groupe (fenêtre fixe d'une heure) ; `false` si la
   * limite est atteinte.
   */
  async takeGroupAnalysis(chatId: string, limitPerHour: number): Promise<boolean> {
    const window = Math.floor(this.now() / 3_600_000);
    return (await this.store.increment(`spam:group:${chatId}:${window}`, 3_600)) <= limitPerHour;
  }

  /**
   * Compte une demande de l'utilisateur. Au-delà de 5 par minute, il est ignoré 10 min.
   * Renvoie `true` si la demande doit être traitée.
   */
  async admitUserRequest(telegramUserId: string): Promise<boolean> {
    if (await this.isMuted(telegramUserId)) return false;
    const window = Math.floor(this.now() / 60_000);
    const count = await this.store.increment(`spam:user:${telegramUserId}:${window}`, 60);
    if (count > BOT_USER_REQUESTS_PER_MINUTE) {
      await this.store.set(`spam:mute:${telegramUserId}`, '1', BOT_USER_MUTE_SECONDS);
      return false;
    }
    return true;
  }

  /**
   * Plafond propre aux boutons de liaison, compté avant toute recherche du jeton (`spam:linkcb:<tg>:<minute>`, TTL
   * 60 s) : une rafale de faux appuis coûte un `INCR`, jamais la lecture de la confirmation. Indépendant de
   * `admitUserRequest` : un jeton valide n'est ni compté dans les 5 demandes par minute ni bloqué par le silence (D2).
   * Renvoie `false` au-delà de 10 appuis dans la minute.
   */
  async admitLinkCallback(telegramUserId: string): Promise<boolean> {
    const window = Math.floor(this.now() / 60_000);
    return (await this.store.increment(`spam:linkcb:${telegramUserId}:${window}`, 60)) <= BOT_LINK_CALLBACKS_PER_MINUTE;
  }

  async isMuted(telegramUserId: string): Promise<boolean> {
    return (await this.store.get(`spam:mute:${telegramUserId}`)) !== null;
  }

  /** « Rescan » : 1 par minute et par token (aligné sur le cache de 60 s de l'API). */
  tryRescan(mint: string): Promise<boolean> {
    return this.store.setIfAbsent(`rescan:${mint}`, '1', BOT_RESCAN_COOLDOWN_SECONDS);
  }

  async getCachedAdmin(chatId: string, telegramUserId: string): Promise<boolean | null> {
    const value = await this.store.get(`admin:${chatId}:${telegramUserId}`);
    return value === null ? null : value === '1';
  }

  async setCachedAdmin(chatId: string, telegramUserId: string, isAdmin: boolean): Promise<void> {
    await this.store.set(`admin:${chatId}:${telegramUserId}`, isAdmin ? '1' : '0', BOT_ADMIN_CACHE_SECONDS);
  }

  /**
   * Première livraison de cette mise à jour ? `SET NX EX 3600` sur `raijin-bot:update:<id>` (partagé entre
   * redémarrages et instances) ; Redis indisponible : repli sur les derniers `update_id` vus par ce processus.
   * Un `false` signifie un renvoi de Telegram déjà traité (à ignorer).
   */
  async claimUpdate(updateId: number): Promise<boolean> {
    try {
      return await this.store.setIfAbsent(`update:${updateId}`, '1', BOT_UPDATE_DEDUPE_SECONDS);
    } catch {
      if (this.recentUpdates.has(updateId)) return false;
      this.recentUpdates.add(updateId);
      if (this.recentUpdates.size > BOT_UPDATE_MEMORY_IDS) {
        const oldest = this.recentUpdates.values().next().value;
        if (oldest !== undefined) this.recentUpdates.delete(oldest);
      }
      return true;
    }
  }

  /**
   * Annule la réservation d'un `update_id` (Redis et repli mémoire) : un renvoi de Telegram sera alors traité au lieu
   * d'être écarté comme doublon. À n'appeler que pour une erreur survenue **avant tout effet de bord** (rien d'écrit côté
   * API) : sinon le renvoi rejouerait la commande (double quota, double suivi, double réponse). Voir `dedupeMiddleware`.
   *
   * Portée réelle : en webhook, `UpdateDispatcher` répond 200 dès l'acceptation (avant le traitement) et garde
   * l'`update_id` dans `seen` ; en polling, l'offset avance. Telegram ne renvoie donc pratiquement jamais une mise à
   * jour dont le traitement a échoué : libérer la réservation ne sert qu'à un renvoi après crash ou redémarrage du bot
   * (mise à jour reçue mais non acquittée, puis relivrée à un nouveau processus dont `seen` est vide). Le mécanisme
   * est gardé pour ce cas.
   */
  async releaseUpdate(updateId: number): Promise<void> {
    this.recentUpdates.delete(updateId);
    try {
      await this.store.delete(`update:${updateId}`);
    } catch {
      // Redis indisponible : la clé garde son expiration (1 h), un renvoi sera écarté comme doublon (mise à jour perdue,
      // jamais rejouée). Le repli mémoire est déjà libéré, ce qui ne sert que si Redis reste indisponible à la réception.
    }
  }

  /**
   * Liaison en attente de confirmation (5 min au plus, et jamais au-delà de l'expiration du code) : renvoie le jeton
   * à mettre dans les boutons « Confirmer » / « Annuler ».
   */
  async createLinkConfirmation(value: LinkConfirmation, codeExpiresAt?: number): Promise<string> {
    const nonce = randomBytes(16).toString('base64url');
    const untilCode = codeExpiresAt === undefined ? BOT_LINK_CONFIRM_TTL_SECONDS : Math.floor((codeExpiresAt - this.now()) / 1000);
    const ttl = Math.max(1, Math.min(BOT_LINK_CONFIRM_TTL_SECONDS, untilCode));
    await this.store.set(linkConfirmKey(nonce), seal(nonce, value), ttl);
    return nonce;
  }

  /**
   * Confirmation à usage unique : rendue seulement à l'utilisateur et dans le chat qui ont ouvert le lien, puis
   * effacée. Jeton inconnu, expiré, déjà utilisé, ou bouton pressé par quelqu'un d'autre : `null` (dans ce dernier cas
   * la confirmation n'est pas consommée).
   */
  async takeLinkConfirmation(nonce: string, by: { readonly telegramUserId: string; readonly chatId: string }): Promise<LinkConfirmation | null> {
    if (!LINK_CONFIRM_NONCE_PATTERN.test(nonce)) return null;
    const key = linkConfirmKey(nonce);
    const peeked = await this.store.get(key);
    const pending = peeked ? unseal(nonce, peeked) : null;
    if (!pending || pending.telegramUserId !== by.telegramUserId || pending.chatId !== by.chatId) return null;
    const taken = await this.store.take(key);
    return taken ? unseal(nonce, taken) : null;
  }

  /** `file_id` Telegram de l'image OG déjà envoyée (propre à ce bot, jamais partagé entre environnements). */
  getOgFileId(mint: string, etag: string): Promise<string | null> {
    return this.store.get(`og:${mint}:${shortHash(etag)}`);
  }

  async setOgFileId(mint: string, etag: string, fileId: string): Promise<void> {
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(fileId)) return;
    await this.store.set(`og:${mint}:${shortHash(etag)}`, fileId, BOT_FILE_ID_CACHE_SECONDS);
  }
}
