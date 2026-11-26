import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { TelegramLinkCodeResponse, TelegramLinkStatus, TelegramLinkUpdateRequest } from '@raijin/shared-contracts';
import { firstValueFrom } from 'rxjs';
import { API_BASE_URL } from '../config/api-config';
import { loadContracts } from '../contracts';

/**
 * Liaison du compte au bot Telegram depuis l'écran Compte (docs/BOT.md §6, contrats `bot/link`).
 * Session obligatoire ; le jeton CSRF des mutations est posé par l'intercepteur.
 * - `GET    telegram/link`      → état (bot configuré, lié, date, alertes) ;
 * - `POST   telegram/link-code` → deep link `https://t.me/<bot>?start=link_<code>` (10 min, usage unique) ;
 * - `DELETE telegram/link`      → délier (idempotent) ;
 * - `PATCH  telegram/link`      → alertes Telegram on/off (`TelegramLinkUpdateRequest` → `TelegramLinkStatus`).
 * Le nom du bot n'est jamais compilé dans le front : il arrive dans le deep link renvoyé par l'API.
 */
@Injectable({ providedIn: 'root' })
export class TelegramLinkService {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL);

  async status(): Promise<TelegramLinkStatus> {
    const [body, contracts] = await Promise.all([firstValueFrom(this.http.get(`${this.base}/telegram/link`)), loadContracts()]);
    return contracts.telegramLinkStatusSchema.parse(body);
  }

  /** Nouveau code (l'ancien est invalidé). Le deep link est validé : `https://t.me/` seulement. */
  async createLinkCode(): Promise<TelegramLinkCodeResponse> {
    const [body, contracts] = await Promise.all([firstValueFrom(this.http.post(`${this.base}/telegram/link-code`, {})), loadContracts()]);
    return contracts.telegramLinkCodeResponseSchema.parse(body);
  }

  async unlink(): Promise<void> {
    await firstValueFrom(this.http.delete(`${this.base}/telegram/link`));
  }

  /**
   * Alertes Telegram on/off (activées par défaut à la liaison, décision D3) : `PATCH telegram/link`
   * `{ alertsEnabled }` → `TelegramLinkStatus`. Réactiver efface un blocage du bot ; non lié : 409
   * `BOT_ACCOUNT_NOT_LINKED`.
   */
  async setAlerts(alertsEnabled: boolean): Promise<TelegramLinkStatus> {
    const request: TelegramLinkUpdateRequest = { alertsEnabled };
    const [body, contracts] = await Promise.all([
      firstValueFrom(this.http.patch(`${this.base}/telegram/link`, request)),
      loadContracts(),
    ]);
    return contracts.telegramLinkStatusSchema.parse(body);
  }
}
