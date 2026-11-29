import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, mkdirSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';

/**
 * Environnement de l'API des tests e2e (sources simulées, jobs déclenchés par les tests, push simulé,
 * e-mails groupés après 1 s, préfixe BullMQ dédié). Jamais utilisé hors de ce banc local.
 */
/**
 * Jeton de service du bot pour ce banc local seulement (bot.e2e.spec.ts) : valeur de test publique, sans rapport avec
 * le `BOT_SERVICE_TOKEN` de production (jamais lu ici). Active les routes internes `/api/v1/internal/bot/*`.
 */
export const E2E_BOT_SERVICE_TOKEN = 'e2e-bot-service-token-banc-local-0123456789abcdef';

export const E2E_API_ENV: Readonly<Record<string, string>> = {
  BOT_SERVICE_TOKEN: E2E_BOT_SERVICE_TOKEN,
  TELEGRAM_BOT_USERNAME: 'RaijinShieldBot',
  NODE_ENV: 'development',
  ANALYSIS_FIXTURES: '1',
  TRUST_PROXY: '1',
  JOBS_TEST_TRIGGER: '1',
  PUSH_PROVIDER: 'fake',
  ALERT_EMAIL_BATCH_DELAY_S: '1',
  BULLMQ_PREFIX: 'raijin-e2e',
  ALERT_COOLDOWN_MINUTES: '0',
  ANALYTICS_PROVIDER: 'fake',
  // Radar ouvert explicitement (décision D3 : seule la valeur `1` l'ouvre ; sans valeur, coupé en test et en
  // production). Le cas coupé est couvert par une seconde instance `RADAR_ENABLED=0` (radar-disabled.e2e.spec.ts).
  RADAR_ENABLED: '1',
};

const READY = 'API Raijin';
const START_TIMEOUT_MS = 60_000;
const STOP_TIMEOUT_MS = 10_000;

function portInUse(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = createConnection({ port, host });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
  });
}

/**
 * Lance `dist/apps/api/main.js` (construit par `api:build`) et attend qu'il écoute. `extraEnv` complète
 * `E2E_API_ENV` (ex. seconde instance radar coupé, `radar-disabled.e2e.spec.ts`) ; journal dans
 * `dist/api-e2e/<logName>`. Le processus est possédé par Jest (global-setup → global-teardown) : son arrêt ne dépend plus d'une tâche continue Nx
 * (« continuous but exited with code 0 », l'arrêt propre de Nest sortant avec le code 0).
 */
export async function startApi(
  workspaceRoot: string,
  port: number,
  host: string,
  extraEnv: Readonly<Record<string, string>> = {},
  logName = 'api.log',
): Promise<ChildProcess> {
  if (await portInUse(port, host)) {
    throw new Error(`Le port ${port} est déjà utilisé : arrête l'API qui l'occupe avant de lancer les tests e2e.`);
  }
  const logDir = join(workspaceRoot, 'dist', 'api-e2e');
  mkdirSync(logDir, { recursive: true });
  const log = createWriteStream(join(logDir, logName));
  const child = spawn(process.execPath, [join(workspaceRoot, 'dist', 'apps', 'api', 'main.js')], {
    cwd: workspaceRoot,
    env: { ...process.env, ...E2E_API_ENV, ...extraEnv, API_PORT: String(port) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.pipe(log);
  child.stderr?.pipe(log);
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`L’API ne démarre pas (voir dist/api-e2e/${logName}).`)), START_TIMEOUT_MS);
    const onData = (chunk: Buffer) => {
      if (chunk.toString('utf8').includes(READY)) {
        clearTimeout(timer);
        child.stdout?.off('data', onData);
        resolve();
      }
    };
    child.stdout?.on('data', onData);
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`L’API s’est arrêtée au démarrage (code ${code ?? 'signal'}, voir dist/api-e2e/${logName}).`));
    });
  });
  return child;
}

/** Arrêt propre (SIGTERM, hooks Nest), puis SIGKILL au-delà de 10 s. */
export async function stopApi(child: ChildProcess | undefined): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  await new Promise<void>((resolve) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      resolve();
    }, STOP_TIMEOUT_MS);
    child.once('exit', () => {
      clearTimeout(timer);
      resolve();
    });
    child.kill('SIGTERM');
  });
}
