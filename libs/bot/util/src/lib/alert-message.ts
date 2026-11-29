import { BOT_CAPTION_REASONS_MAX, type Alert, type BotLang } from '@raijin/shared-contracts';
import { truncateMiddle } from '@raijin/shared-util';
import { reasonLines, tokenLine } from './caption';
import { formatPercentValue, formatUsd } from './format';
import { htmlText, trustedHtml } from './html';
import type { BotTranslate } from './text-keys';

/**
 * Message d'alerte Telegram (docs/BOT.md §7), HTML. Mêmes alertes que l'app, sur les tokens suivis
 * seulement. Gratuit (`delayed`) : mention « Pro users got this 10 min earlier » (le bouton /pro est
 * ajouté par le travailleur d'alertes). Nom et symbole du token : données hostiles échappées.
 */
export interface AlertMessageInput {
  readonly alert: Alert;
  readonly delayed: boolean;
  readonly lang: BotLang;
  readonly t: BotTranslate;
}

function detailLines(alert: Alert, lang: BotLang, t: BotTranslate): string[] {
  switch (alert.type) {
    case 'verdict_degraded':
      return [
        t('alert.verdict_change', {
          from: trustedHtml(t(`verdict.${alert.payload.from}`)),
          to: trustedHtml(t(`verdict.${alert.payload.to}`)),
        }),
        ...reasonLines(
          alert.payload.reasonCodes.filter((code) => code !== 'DATA_UNAVAILABLE').slice(0, BOT_CAPTION_REASONS_MAX),
          t,
        ),
      ];
    case 'lp_removed': {
      const lines = [t('alert.lp_removed_detail', { drop: trustedHtml(formatPercentValue(alert.payload.dropPct, lang, t) ?? '?') })];
      const before = formatUsd(alert.payload.liquidityUsdBefore, lang, t);
      const after = formatUsd(alert.payload.liquidityUsdAfter, lang, t);
      if (before && after) lines.push(t('alert.lp_removed_amounts', { before: trustedHtml(before), after: trustedHtml(after) }));
      return lines;
    }
    case 'mint_reactivated':
      return [t('alert.mint_reactivated_detail')];
    case 'freeze_reactivated':
      return [t('alert.freeze_reactivated_detail')];
    case 'holder_sold': {
      const owner = htmlText(truncateMiddle(alert.payload.owner));
      const before = trustedHtml(formatPercentValue(alert.payload.beforePct, lang, t, 1) ?? '?');
      const sold = trustedHtml(formatPercentValue(alert.payload.soldPctOfPosition, lang, t) ?? '?');
      return alert.payload.afterPct === null
        ? [t('alert.holder_sold_out', { owner, before, sold })]
        : [t('alert.holder_sold_detail', { owner, before, sold, after: trustedHtml(formatPercentValue(alert.payload.afterPct, lang, t, 1) ?? '?') })];
    }
  }
}

export function buildAlertMessage({ alert, delayed, lang, t }: AlertMessageInput): string {
  const lines = [
    `<b>${t(`alert.severity.${alert.severity}`)} ${t(`alert.title.${alert.type}`)}</b>`,
    tokenLine(alert.mint, alert.token, t),
    ...detailLines(alert, lang, t),
  ];
  if (delayed) lines.push(`<i>${t('alert.delayed_notice')}</i>`);
  lines.push(`<i>${t('caption.disclaimer')}</i>`);
  return lines.join('\n');
}
