import { Module } from '@nestjs/common';

/**
 * Accès aux données du bot (docs/BOT.md §3) : client des routes internes de l'API, Redis éphémère,
 * file d'envoi BullMQ. Vide à la génération ; rempli par la tâche B3 (telegram-bot).
 */
@Module({})
export class BotDataAccessModule {}
