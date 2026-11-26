const REDACTED = '[secret]';

/**
 * Valeur secrète (token du bot, secret du webhook, jeton de service, sel des journaux, URL Redis
 * avec mot de passe). Illisible par accident : `String()`, `JSON.stringify()`, `console.log()` et
 * `util.inspect()` affichent `[secret]`. Seul `reveal()` rend la valeur, au moment de l'utiliser.
 */
export class SecretValue {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return REDACTED;
  }

  toJSON(): string {
    return REDACTED;
  }

  [Symbol.for('nodejs.util.inspect.custom')](): string {
    return REDACTED;
  }
}
