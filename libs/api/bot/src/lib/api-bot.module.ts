import { Module } from '@nestjs/common';

/**
 * Côté API du bot Telegram (docs/BOT.md §4, §6, §7) : routes internes `/api/v1/internal/bot/*`
 * (jeton de service), liaison depuis l'app (`/api/v1/telegram/*`), boîte d'envoi des alertes,
 * redirection mesurée `GET /api/v1/go/pro`. Vide à la génération ; rempli par B1 et B6 (nestjs-api).
 */
@Module({})
export class ApiBotModule {}
