import { HttpClient, HttpParams } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import type { AdminPeriod, AdminTelegramStats } from '@raijin/shared-contracts';
import { API_BASE_URL, loadContracts } from '@raijin/web-data-access';

/** Période de la carte « Telegram » (7, 30 ou 90 jours) déduite de celle de l'écran (« Aujourd'hui » → 7 jours). */
export function telegramDays(period: AdminPeriod): 7 | 30 | 90 {
  switch (period) {
    case 'today':
    case '7d':
      return 7;
    case '30d':
      return 30;
    case '90d':
      return 90;
  }
}

/**
 * Client de la carte « Telegram » (`GET /api/v1/admin/telegram?days=`, docs/BOT.md §9). Réponse validée par le
 * contrat `adminTelegramStatsSchema` (agrégats seulement).
 */
@Injectable({ providedIn: 'root' })
export class AdminTelegramApi {
  private readonly http = inject(HttpClient);
  private readonly base = inject(API_BASE_URL);

  async stats(days: 7 | 30 | 90): Promise<AdminTelegramStats> {
    const [body, contracts] = await Promise.all([
      new Promise<unknown>((resolve, reject) => {
        this.http.get(`${this.base}/admin/telegram`, { params: new HttpParams().set('days', String(days)) }).subscribe({ next: resolve, error: reject });
      }),
      loadContracts(),
    ]);
    return contracts.adminTelegramStatsSchema.parse(body);
  }
}
