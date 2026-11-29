-- v1.1 Bot Telegram (B1) : comptes Telegram, codes de liaison (hachés, usage unique), chats, boîte d'envoi des
-- alertes, et sujet de quota `telegram` (UsageCounter.telegramUserId). docs/BOT.md §4, §6, §7.
-- Générée hors ligne (prisma migrate diff --from-schema … --to-schema …), appliquée d'abord sur la base raijin_bot.
-- Additive seulement : aucune donnée existante modifiée.

-- CreateEnum
CREATE TYPE "TelegramLang" AS ENUM ('en', 'fr');

-- CreateEnum
CREATE TYPE "TelegramChatType" AS ENUM ('private', 'group', 'supergroup');

-- CreateEnum
CREATE TYPE "TelegramChatStatus" AS ENUM ('member', 'left');

-- CreateEnum
CREATE TYPE "TelegramDeliveryStatus" AS ENUM ('pending', 'sent', 'blocked', 'failed');

-- AlterTable
ALTER TABLE "UsageCounter" ADD COLUMN     "telegramUserId" BIGINT;

-- CreateTable
CREATE TABLE "TelegramAccount" (
    "telegramUserId" BIGINT NOT NULL,
    "userId" UUID,
    "lang" "TelegramLang" NOT NULL DEFAULT 'en',
    "langExplicit" BOOLEAN NOT NULL DEFAULT false,
    "alertsEnabled" BOOLEAN NOT NULL DEFAULT true,
    "linkedAt" TIMESTAMP(3),
    "blockedAt" TIMESTAMP(3),
    "refCode" TEXT,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramAccount_pkey" PRIMARY KEY ("telegramUserId")
);

-- CreateTable
CREATE TABLE "TelegramLinkCode" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TelegramLinkCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TelegramChat" (
    "chatId" BIGINT NOT NULL,
    "type" "TelegramChatType" NOT NULL,
    "status" "TelegramChatStatus" NOT NULL DEFAULT 'member',
    "lang" "TelegramLang" NOT NULL DEFAULT 'en',
    "autoscan" BOOLEAN NOT NULL DEFAULT false,
    "analysesPerHour" INTEGER NOT NULL DEFAULT 20,
    "addedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "leftAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramChat_pkey" PRIMARY KEY ("chatId")
);

-- CreateTable
CREATE TABLE "TelegramAlertDelivery" (
    "id" UUID NOT NULL,
    "alertId" UUID NOT NULL,
    "telegramUserId" BIGINT NOT NULL,
    "delayed" BOOLEAN NOT NULL DEFAULT false,
    "status" "TelegramDeliveryStatus" NOT NULL DEFAULT 'pending',
    "availableAt" TIMESTAMP(3) NOT NULL,
    "leaseUntil" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TelegramAlertDelivery_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TelegramAccount_userId_key" ON "TelegramAccount"("userId");

-- CreateIndex
CREATE INDEX "TelegramAccount_lastSeenAt_idx" ON "TelegramAccount"("lastSeenAt");

-- CreateIndex
CREATE INDEX "TelegramAccount_linkedAt_idx" ON "TelegramAccount"("linkedAt");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLinkCode_userId_key" ON "TelegramLinkCode"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramLinkCode_codeHash_key" ON "TelegramLinkCode"("codeHash");

-- CreateIndex
CREATE INDEX "TelegramLinkCode_expiresAt_idx" ON "TelegramLinkCode"("expiresAt");

-- CreateIndex
CREATE INDEX "TelegramChat_status_idx" ON "TelegramChat"("status");

-- CreateIndex
CREATE INDEX "TelegramAlertDelivery_status_availableAt_idx" ON "TelegramAlertDelivery"("status", "availableAt");

-- CreateIndex
CREATE INDEX "TelegramAlertDelivery_telegramUserId_idx" ON "TelegramAlertDelivery"("telegramUserId");

-- CreateIndex
CREATE INDEX "TelegramAlertDelivery_createdAt_idx" ON "TelegramAlertDelivery"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TelegramAlertDelivery_alertId_telegramUserId_key" ON "TelegramAlertDelivery"("alertId", "telegramUserId");

-- CreateIndex
CREATE UNIQUE INDEX "UsageCounter_telegramUserId_kind_day_key" ON "UsageCounter"("telegramUserId", "kind", "day");

-- AddForeignKey
ALTER TABLE "TelegramAccount" ADD CONSTRAINT "TelegramAccount_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramLinkCode" ADD CONSTRAINT "TelegramLinkCode_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramAlertDelivery" ADD CONSTRAINT "TelegramAlertDelivery_alertId_fkey" FOREIGN KEY ("alertId") REFERENCES "Alert"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TelegramAlertDelivery" ADD CONSTRAINT "TelegramAlertDelivery_telegramUserId_fkey" FOREIGN KEY ("telegramUserId") REFERENCES "TelegramAccount"("telegramUserId") ON DELETE CASCADE ON UPDATE CASCADE;

