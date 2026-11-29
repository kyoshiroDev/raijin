/** Identifiant Telegram : texte décimal validé par le contrat ↔ `BigInt` en base. */
export function toTelegramId(value: string): bigint {
  return BigInt(value);
}

export function fromTelegramId(value: bigint): string {
  return value.toString();
}
