import { Injectable } from '@nestjs/common';
import { AnalysisService } from '@raijin/api-analysis';
import { ApiException } from '@raijin/api-core';
import type { BotScanEventProperties, BotScanRequest, BotScanResponse } from '@raijin/shared-contracts';
import { BotAccountsService, linkedUserId } from '../accounts/bot-accounts.service';
import { BotEventsService } from '../events/bot-events.service';

/** Issue mesurée d'une analyse refusée (`bot_scan.outcome`). */
export function scanOutcomeOf(failure: unknown): BotScanEventProperties['outcome'] {
  if (!(failure instanceof ApiException)) return 'error';
  switch (failure.code) {
    case 'QUOTA_EXCEEDED':
      return 'quota';
    case 'MINT_INVALID':
      return 'invalid';
    case 'TOKEN_NOT_FOUND':
      return 'not_found';
    default:
      return 'error';
  }
}

/**
 * `POST internal/bot/scans` (docs/BOT.md §4) : même pipeline que l'app (`AnalysisService.analyze` : cache de 60 s,
 * verrou, moteur, `analysis_done`). Quota : compte lié → quotas de son plan, partagés avec l'app ; sinon sujet
 * `telegram` (`BOT_UNLINKED_ANALYSES_PER_DAY` par `telegramUserId`). `bot_scan` écrit dans tous les cas.
 */
@Injectable()
export class BotScansService {
  constructor(
    private readonly analyses: AnalysisService,
    private readonly accounts: BotAccountsService,
    private readonly events: BotEventsService,
  ) {}

  async scan(request: BotScanRequest): Promise<BotScanResponse> {
    const row = await this.accounts.touch(request.telegramUserId);
    const userId = linkedUserId(row);
    const base = { chatKind: request.chatKind, trigger: request.trigger, linked: userId !== null };
    let result;
    try {
      result = await this.analyses.analyze(
        request.mint,
        userId ? { kind: 'user', userId } : { kind: 'telegram', telegramUserId: request.telegramUserId },
      );
    } catch (failure) {
      await this.events.scan({ ...base, verdict: null, outcome: scanOutcomeOf(failure) }, userId);
      throw failure;
    }
    const { analysis, quota } = result.response;
    await this.events.scan({ ...base, verdict: analysis.verdict, outcome: analysis.degraded ? 'degraded' : 'ok' }, userId);
    return { analysis, quota, account: this.accounts.view(row) };
  }
}
