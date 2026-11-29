/**
 * Lien vers le bot Telegram (docs/BOT.md D2), **sans** dépendance à `astro:env` pour rester testable.
 * Identifiant Telegram : 5 à 32 caractères `A-Za-z0-9_`, commence par une lettre, finit par « bot ».
 * Identifiant absent ou invalide → `null` : la landing affiche « bientôt disponible », jamais de lien cassé.
 */
const BOT_USERNAME_RE = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

/** Emplacements mesurés via `/start ref_<code>` (enregistré en `utm_campaign`, docs/BOT.md D1). */
export type TelegramPlacement = 'landing-faq' | 'landing-home';

export function normalizeBotUsername(
  raw: string | undefined | null,
): string | null {
  const value = (raw ?? '').trim().replace(/^@/, '');
  if (!BOT_USERNAME_RE.test(value) || !/bot$/i.test(value)) return null;
  return value;
}

/** `https://t.me/<bot>?start=ref_<emplacement>` ou `null` si le bot n'est pas configuré. */
export function buildTelegramBotUrl(
  raw: string | undefined | null,
  placement: TelegramPlacement,
): string | null {
  const username = normalizeBotUsername(raw);
  if (!username) return null;
  return `https://t.me/${username}?start=ref_${placement}`;
}
