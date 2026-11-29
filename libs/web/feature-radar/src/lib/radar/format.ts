import type {
  AnalysisCheckId,
  RadarAssessment,
  RadarCheckStatus,
  RadarItem,
  RadarPendingReason,
  RadarSourceState,
  RadarVerdictFilter,
  TokenMetadata,
} from '@raijin/shared-contracts';
import { ANALYSIS_CHECK_IDS, RADAR_CHECK_STATUS_LABELS, RADAR_DISCOVERY_SOURCE_LABELS, RADAR_KEY_CHECK_IDS, RADAR_UNVERIFIED_REASON_LABELS } from './labels';
import { isSolanaAddress, truncateMiddle } from '@raijin/shared-util';

const NBSP = '\u00a0';

/**
 * Page publique RugCheck d'un token, construite **côté front** à partir du mint validé
 * (base58, 32–44 caractères) : `null` si le mint est invalide, jamais d'URL reçue telle quelle.
 */
export function rugcheckTokenUrl(mint: string): string | null {
  // Même règle que `mintAddressSchema` (espaces retirés, base58 de 32 octets), sans Zod : importer un schéma des
  // contrats faisait entrer tout Zod (≈ 160 kB) dans le chunk de `/radar`, évalué avant l'accroche (TBT).
  const value = mint.trim();
  return isSolanaAddress(value) ? `https://rugcheck.xyz/tokens/${encodeURIComponent(value)}` : null;
}

/** Nombre total de contrôles d'une analyse complète. */
export const RADAR_TOTAL_CHECKS = ANALYSIS_CHECK_IDS.length;

/** `1 token`, `3 tokens`. */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count}${NBSP}${count > 1 ? pluralForm : singular}`;
}

let fullDate: Intl.DateTimeFormat | null = null;
let shortDate: Intl.DateTimeFormat | null = null;

/** Date complète (attribut `title`) : « 26 nov. 2026 à 10:00 ». */
export function formatFullDate(iso: string): string {
  fullDate ??= new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  return fullDate.format(new Date(iso)).replace(/\u202f/g, NBSP);
}

/** Temps écoulé, court et factuel : « à l’instant », « il y a 12 min », « il y a 3 h », « le 18 nov. ». */
export function formatRelative(iso: string, now: number): string {
  const minutes = Math.floor((now - Date.parse(iso)) / 60_000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return 'à l’instant';
  if (minutes < 60) return `il y a ${minutes}${NBSP}min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `il y a ${hours}${NBSP}h`;
  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? 'hier' : `il y a ${days}${NBSP}jours`;
  shortDate ??= new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'short' });
  return `le ${shortDate.format(new Date(iso))}`;
}

/** Nom affiché (texte non fiable, déjà nettoyé par le contrat, rendu par interpolation) ou adresse tronquée. */
export function tokenLabel(token: Pick<TokenMetadata, 'name' | 'symbol'>, mint: string): string {
  return token.name || token.symbol || truncateMiddle(mint, 4, 4);
}

/** Symbole affiché sous le nom (seulement si le nom existe aussi). */
export function tokenSymbol(token: Pick<TokenMetadata, 'name' | 'symbol'>): string | null {
  return token.name && token.symbol ? token.symbol : null;
}

export function hasName(token: Pick<TokenMetadata, 'name' | 'symbol'>): boolean {
  return Boolean(token.name || token.symbol);
}

/** Noms usuels des DEX connus ; un identifiant inconnu (texte nettoyé) est affiché tel quel. */
const DEX_LABELS: Readonly<Record<string, string>> = {
  pumpfun: 'pump.fun (courbe de lancement)',
  pumpswap: 'PumpSwap',
  raydium: 'Raydium',
  meteora: 'Meteora',
  orca: 'Orca',
  launchlab: 'LaunchLab',
  moonshot: 'Moonshot',
};

export function dexLabel(dexId: string): string {
  return DEX_LABELS[dexId.toLowerCase()] ?? dexId;
}

/** Ligne de provenance : « Profil DexScreener · PumpSwap ». */
export function originText(item: RadarItem): string {
  const parts: string[] = [RADAR_DISCOVERY_SOURCE_LABELS[item.discoverySource]];
  if (item.pool?.dexId) parts.push(dexLabel(item.pool.dexId));
  return parts.join(' · ');
}

/** Libellés courts des contrôles clés (carte du radar). Jamais « top » : on parle des 10 premiers holders. */
export const RADAR_KEY_CHECK_LABELS: Readonly<Record<(typeof RADAR_KEY_CHECK_IDS)[number], string>> = {
  mint_authority: 'Autorité de mint',
  freeze_authority: 'Autorité de freeze',
  liquidity: 'Liquidité et LP',
  holder_concentration: 'Concentration des holders',
  rugcheck: 'Rapport RugCheck',
};

/** Contrôle clé prêt à l'affichage : icône + mot, et motif explicite quand il n'est pas vérifié. */
export interface KeyCheckView {
  readonly id: AnalysisCheckId;
  readonly label: string;
  readonly status: RadarCheckStatus;
  readonly statusLabel: string;
  readonly icon: 'circleCheck' | 'warn' | 'danger' | 'unavailable';
  readonly tone: string;
  /** « Source indisponible », « Contrôle en attente »… ; `null` si le contrôle est évalué. */
  readonly reason: string | null;
}

const STATUS_ICONS: Readonly<Record<RadarCheckStatus, KeyCheckView['icon']>> = {
  ok: 'circleCheck',
  warn: 'warn',
  danger: 'danger',
  unverified: 'unavailable',
};

const STATUS_TONES: Readonly<Record<RadarCheckStatus, string>> = {
  ok: 'text-safe',
  warn: 'text-warn',
  danger: 'text-danger',
  unverified: 'text-ink-muted',
};

/**
 * Les 5 contrôles clés d'une ligne. Sans verdict (contrôles en attente), chacun est « Non vérifié »
 * avec son motif : rien n'est deviné.
 */
export function keyChecks(assessment: RadarAssessment): KeyCheckView[] {
  return RADAR_KEY_CHECK_IDS.map((id): KeyCheckView => {
    const check = assessment.status === 'assessed' ? assessment.checks.find((c) => c.id === id) : undefined;
    const status: RadarCheckStatus = check?.status ?? 'unverified';
    const reason =
      status !== 'unverified'
        ? null
        : check?.unverifiedReason
          ? RADAR_UNVERIFIED_REASON_LABELS[check.unverifiedReason]
          : assessment.status === 'pending' && assessment.reason === 'source_unavailable'
            ? RADAR_UNVERIFIED_REASON_LABELS.source_unavailable
            : RADAR_UNVERIFIED_REASON_LABELS.pending;
    return {
      id,
      label: RADAR_KEY_CHECK_LABELS[id],
      status,
      statusLabel: RADAR_CHECK_STATUS_LABELS[status],
      icon: STATUS_ICONS[status],
      tone: STATUS_TONES[status],
      reason,
    };
  });
}

const PENDING_TEXTS: Readonly<Record<RadarPendingReason, string>> = {
  awaiting_checks: 'Raijin n’a pas encore lu les autorités de mint et de freeze de ce token : pas de verdict pour l’instant.',
  source_unavailable: 'Une source de données n’a pas répondu : pas de verdict pour l’instant. Nouvel essai au prochain passage.',
  budget: 'Contrôle prévu au prochain passage du radar : pas de verdict pour l’instant.',
};

export function pendingText(reason: RadarPendingReason): string {
  return PENDING_TEXTS[reason];
}

/** « 8 contrôles sur 9 ». */
export function coverageText(checksEvaluated: number): string {
  return `${checksEvaluated} contrôle${checksEvaluated > 1 ? 's' : ''} sur ${RADAR_TOTAL_CHECKS}`;
}

/** Filtres par verdict (puces). Aucun tri : la date de découverte reste le seul ordre. */
export interface VerdictFilterOption {
  readonly value: RadarVerdictFilter | null;
  readonly label: string;
  readonly icon: 'radar' | 'safe' | 'warn' | 'danger' | 'clock';
  readonly tone: string;
}

export const VERDICT_FILTERS: readonly VerdictFilterOption[] = [
  { value: null, label: 'Tous', icon: 'radar', tone: 'text-ink-muted' },
  { value: 'safe', label: 'Sain', icon: 'safe', tone: 'text-safe' },
  { value: 'warn', label: 'Prudence', icon: 'warn', tone: 'text-warn' },
  { value: 'danger', label: 'Danger', icon: 'danger', tone: 'text-danger' },
  { value: 'pending', label: 'En attente', icon: 'clock', tone: 'text-ink-muted' },
];

const SOURCE_NAMES: Readonly<Record<RadarSourceState['id'], string>> = { dexscreener: 'DexScreener', rugcheck: 'RugCheck' };

/** Bandeau « dégradé » : « RugCheck ne répond pas. » / « DexScreener répond mal. » */
export function troubledSourcesText(sources: readonly RadarSourceState[]): string {
  if (sources.length === 0) return 'Une source de données répond mal.';
  return sources.map((source) => `${SOURCE_NAMES[source.id]} ${source.state === 'down' ? 'ne répond pas' : 'répond mal'}.`).join(' ');
}

/** Libellé du filtre courant, pour l'état vide et les annonces. */
export function filterLabel(verdict: RadarVerdictFilter | null): string {
  return VERDICT_FILTERS.find((option) => option.value === verdict)?.label ?? 'Tous';
}
