import { Controller, Get, Inject, Param, Query, Req, Res } from '@nestjs/common';
import { ApiExcludeController } from '@nestjs/swagger';
import { APP_CONFIG, type AppConfig } from '@raijin/api-core';
import { BOT_UTM_MEDIUM, BOT_UTM_SOURCE } from '@raijin/shared-contracts';
import type { Request, Response } from 'express';
import { AnalysisRepository } from '../analysis/analysis.repository';
import { OgImageService } from '../og/og-image.service';
import { SharePageService } from '../share/share-page.service';
import { parseMint } from './mint-param.pipe';

/**
 * Politique de contenu du document de l'app servi pour `/t/<mint>` (l'API impose `default-src
 * 'none'` à ses réponses JSON, ce qui bloquerait le démarrage d'Angular).
 */
export function sharePageCsp(apiUrl: string): string {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: ${apiUrl}`,
    "font-src 'self'",
    `connect-src 'self' ${apiUrl}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/**
 * Clic « Full analysis » du bot (docs/BOT.md §9) : `utm_source=telegram&utm_medium=bot`, `utm_campaign` = type de
 * chat (`group`, sinon `private`). Paramètres lus sans être recopiés : aucune valeur externe n'est stockée.
 */
export function botClickChatKind(query: unknown): 'private' | 'group' | null {
  if (!query || typeof query !== 'object') return null;
  const params = query as Record<string, unknown>;
  if (params['utm_source'] !== BOT_UTM_SOURCE || params['utm_medium'] !== BOT_UTM_MEDIUM) return null;
  return params['utm_campaign'] === 'group' ? 'group' : 'private';
}

/** Page publique et image Open Graph (robots des réseaux sociaux), docs/ARCHITECTURE.md §9.7. */
@ApiExcludeController()
@Controller()
export class ShareController {
  constructor(
    private readonly pages: SharePageService,
    private readonly images: OgImageService,
    private readonly repository: AnalysisRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('share/t/:mint')
  async page(@Param('mint') raw: string, @Query() query: unknown, @Res() res: Response): Promise<void> {
    const mint = parseMint(raw);
    const chatKind = mint ? botClickChatKind(query) : null;
    if (chatKind) await this.repository.recordBotClick(chatKind);
    const html = await this.pages.render(mint);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', sharePageCsp(this.config.apiUrl));
    // Lien du bot : jamais servi depuis un cache intermédiaire (chaque ouverture est comptée).
    res.setHeader('Cache-Control', chatKind ? 'private, no-store' : 'public, max-age=60');
    res.status(200).send(html);
  }

  @Get('og/:mint.png')
  async image(@Param('mint') raw: string, @Req() req: Request, @Res() res: Response): Promise<void> {
    const mint = parseMint(raw);
    const image = mint ? await this.images.imageFor(mint) : await this.images.generic();
    res.setHeader('ETag', image.etag);
    res.setHeader('Cache-Control', 'public, max-age=600');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    if (req.headers['if-none-match'] === image.etag) {
      res.status(304).end();
      return;
    }
    res.setHeader('Content-Type', 'image/png');
    res.status(200).send(image.png);
  }
}
