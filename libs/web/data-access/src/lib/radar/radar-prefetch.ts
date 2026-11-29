/** Réponse brute d'une lecture lancée par `analyse-prefetch.js` (statut HTTP et corps JSON, `null` si illisible). */
export interface EarlyResponse {
  readonly status: number;
  readonly body: unknown;
}

/** Droits anticipés bruts : la promesse, et la réponse dès qu'elle est arrivée (lecture synchrone au premier rendu). */
export interface EarlyRadarAccess {
  readonly promise: Promise<EarlyResponse>;
  readonly response: EarlyResponse | null;
}

/**
 * `GET radar/access` lancé avec le HTML sur `/radar` (docs/ARCHITECTURE.md §10.8) : posé au démarrage par
 * `provideStartupPrefetch`, repris une seule fois par `RadarStore.prefetchAccess()`, qui le valide
 * (`readRadarAccess`, dans le chunk de l'écran). Simples fonctions de module, pas de service : le moins de code
 * possible dans le bundle initial. Seul un 200 conforme est retenu ; sinon les droits sont relus normalement.
 */
let pending: Promise<EarlyResponse> | null = null;
let arrived: EarlyResponse | null = null;

export function adoptEarlyRadarAccess(early: Promise<EarlyResponse>): void {
  arrived = null;
  const current = early.then((response) => {
    if (pending === current) arrived = response;
    return response;
  });
  current.catch(() => undefined);
  pending = current;
}

/** Reprend les droits anticipés (une seule fois), ou `null` s'il n'y en a pas. */
export function takeEarlyRadarAccess(): EarlyRadarAccess | null {
  const promise = pending;
  if (!promise) return null;
  const response = arrived;
  pending = null;
  arrived = null;
  return { promise, response };
}
