/**
 * Doublure de `astro:env/server` pour Vitest (alias de `vitest.config.mts`) : mêmes variables que le build, lues dans
 * l'environnement du processus. La cible `test` déclare ces variables dans ses `inputs` (project.json).
 */
export const RADAR_ENABLED: '0' | '1' = process.env['RADAR_ENABLED'] === '1' ? '1' : '0';
export const APP_URL: string = process.env['APP_URL'] || 'https://app.raijinshield.com';
export const GA4_MEASUREMENT_ID: string | undefined = process.env['GA4_MEASUREMENT_ID'] || undefined;
export const GOOGLE_SITE_VERIFICATION: string | undefined = process.env['GOOGLE_SITE_VERIFICATION'] || undefined;
export const TELEGRAM_BOT_USERNAME: string | undefined = process.env['TELEGRAM_BOT_USERNAME'] || undefined;
