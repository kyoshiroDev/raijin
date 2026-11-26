import {
  BOT_START_LINK_PREFIX,
  BOT_START_PAYLOAD_MAX_LENGTH,
  BOT_START_REF_PREFIX,
  botLinkCodeSchema,
  botRefCodeSchema,
  type BotLinkCode,
  type BotRefCode,
} from '@raijin/shared-contracts';

/** Charge utile d'un deep link `/start <payload>` (Bot API : 1 à 64 caractères `A-Za-z0-9_-`). */
export type StartPayload =
  | { readonly kind: 'none' }
  | { readonly kind: 'link'; readonly code: BotLinkCode }
  | { readonly kind: 'ref'; readonly code: BotRefCode }
  | { readonly kind: 'other' };

const PAYLOAD = new RegExp(`^[A-Za-z0-9_-]{1,${BOT_START_PAYLOAD_MAX_LENGTH}}$`);

/**
 * Lit la charge utile de `/start` (`ctx.match` de grammY). Tout ce qui ne correspond pas exactement à
 * `link_<32 car.>` ou `ref_<4 à 60 car.>` devient `other` (accueil normal, rien n'est envoyé à l'API).
 * Le code de liaison n'est jamais journalisé.
 */
export function parseStartPayload(raw: string | undefined | null): StartPayload {
  const payload = typeof raw === 'string' ? raw.trim() : '';
  if (payload.length === 0) return { kind: 'none' };
  if (!PAYLOAD.test(payload)) return { kind: 'other' };
  if (payload.startsWith(BOT_START_LINK_PREFIX)) {
    const parsed = botLinkCodeSchema.safeParse(payload.slice(BOT_START_LINK_PREFIX.length));
    return parsed.success ? { kind: 'link', code: parsed.data } : { kind: 'other' };
  }
  if (payload.startsWith(BOT_START_REF_PREFIX)) {
    const parsed = botRefCodeSchema.safeParse(payload.slice(BOT_START_REF_PREFIX.length));
    return parsed.success ? { kind: 'ref', code: parsed.data } : { kind: 'other' };
  }
  return { kind: 'other' };
}
