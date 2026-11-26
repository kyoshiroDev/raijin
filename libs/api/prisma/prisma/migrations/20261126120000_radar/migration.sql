-- v1.1 Radar (R2) : table RadarEntry (docs/RADAR.md §5). Données mutualisées, aucune donnée personnelle.
-- Purge par le job radar-purge (RADAR_RETENTION_DAYS).

-- CreateEnum
CREATE TYPE "RadarEntryStatus" AS ENUM ('NEW', 'CHECKED', 'PENDING', 'EXPIRED');

-- CreateTable
CREATE TABLE "RadarEntry" (
    "mint" TEXT NOT NULL,
    "discoveredAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "discoverySource" TEXT NOT NULL,
    "status" "RadarEntryStatus" NOT NULL DEFAULT 'NEW',
    "pairAddress" TEXT,
    "dexId" TEXT,
    "poolCreatedAt" TIMESTAMP(3),
    "liquidityUsd" DOUBLE PRECISION,
    "name" TEXT,
    "symbol" TEXT,
    "facts" JSONB,
    "assessment" JSONB,
    "engineVersion" TEXT,
    "checkCount" INTEGER NOT NULL DEFAULT 0,
    "lastCheckedAt" TIMESTAMP(3),
    "nextCheckAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RadarEntry_pkey" PRIMARY KEY ("mint")
);

-- CreateIndex
CREATE INDEX "RadarEntry_discoveredAt_mint_idx" ON "RadarEntry"("discoveredAt" DESC, "mint");

-- CreateIndex
CREATE INDEX "RadarEntry_status_nextCheckAt_idx" ON "RadarEntry"("status", "nextCheckAt");

