/*
 * Raijin Shield — préchargement de la page d'arrivée (docs/ARCHITECTURE.md §10.6 et §10.8, LCP de /analyse/<mint>,
 * /t/<mint> et /radar).
 * Script classique, chargé en `async` dans <head> (CSP script-src 'self') : sur /analyse/<mint>, il demande le
 * jeton CSRF puis lance `POST /api/v1/analyses` ; sur /t/<mint>, il lit `GET /api/v1/analyses/<mint>/latest`. Le
 * tout dès la lecture du HTML, sans attendre le JavaScript d'Angular. L'app reprend ces promesses (`window.__rjStartup`, lu puis effacé par provideStartupPrefetch) :
 * une seule requête d'analyse, la même que l'écran aurait envoyée. Aucun stockage : le jeton reste en mémoire.
 * Rejets typés : `Error('csrf')` si le POST n'est jamais parti (jeton refusé ou injoignable) : l'app refait la
 * requête normalement ; `Error('network')` si le POST est parti sans réponse lisible : le serveur a pu le traiter
 * (quota compté), l'app affiche l'erreur réseau et laisse « Réessayer » à l'utilisateur.
 */
(() => {
  'use strict';
  const path = window.location.pathname;
  if (typeof window.fetch !== 'function') return;
  const base = '/api/v1';
  const json = (response) =>
    response.json().then(
      (body) => ({ status: response.status, body }),
      () => ({ status: response.status, body: null }),
    );
  const read = (url) => {
    const request = window.fetch(url, { credentials: 'same-origin', headers: { Accept: 'application/json' } }).then(json);
    request.catch(() => undefined);
    return request;
  };
  // /radar (docs/ARCHITECTURE.md §10.8) : session et droits lus en parallèle, sans attendre Angular. L'app ne
  // reprend la session que si elle est vide (visiteur) ; sinon elle la relit normalement (refresh compris).
  if (/^\/radar\/?$/.test(path)) {
    window.__rjStartup = { kind: 'radar', startedAt: Date.now(), session: read(`${base}/auth/session`), access: read(`${base}/radar/access`) };
    return;
  }
  const match = /^\/(analyse|t)\/([^/?#]+)\/?$/.exec(path);
  if (!match) return;
  let mint;
  try {
    mint = decodeURIComponent(match[2]);
  } catch {
    return;
  }
  // Adresse base58 de 32 à 44 caractères (revalidée par l'app, `isSolanaAddress`).
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(mint)) return;

  if (match[1] === 't') {
    // Page publique : simple lecture (sans CSRF) de la dernière analyse publiée.
    const latest = read(`${base}/analyses/${encodeURIComponent(mint)}/latest`);
    window.__rjStartup = { kind: 'latest', mint, startedAt: Date.now(), latest };
    return;
  }

  const csrf = window
    .fetch(`${base}/auth/csrf`, { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then(json)
    .then((result) => {
      const token = result.status === 200 && result.body ? result.body.csrfToken : null;
      if (typeof token !== 'string' || !/^[A-Za-z0-9_.-]{32,256}$/.test(token)) throw new Error('csrf');
      return token;
    })
    .catch(() => {
      throw new Error('csrf');
    });
  const analysis = csrf.then((token) =>
    window
      .fetch(`${base}/analyses`, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'X-CSRF-Token': token },
        body: JSON.stringify({ input: mint }),
      })
      .then(json, () => {
        throw new Error('network');
      }),
  );
  // Rejets observés ici : jamais d'« unhandled rejection », l'app relit chaque promesse.
  csrf.catch(() => undefined);
  analysis.catch(() => undefined);
  window.__rjStartup = { kind: 'analyse', mint, startedAt: Date.now(), csrf, analysis };
})();
