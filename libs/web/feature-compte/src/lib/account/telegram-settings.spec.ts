import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { fakeTelegramLinkCode, fakeTelegramLinkStatus, fakeTelegramLinked, loadContracts } from '@raijin/web-data-access';
import type { TelegramLinkStatus } from '@raijin/shared-contracts';
import { RjTelegramSettings } from './telegram-settings';

// Machine chargée (compilations en parallèle) : même marge que les autres specs de la feature.
vi.setConfig({ testTimeout: 30_000 });

const API = '/api/v1';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
const inTenMinutes = () => new Date(Date.now() + 600_000).toISOString();

async function setup(status: TelegramLinkStatus | 'error' = fakeTelegramLinkStatus()) {
  await loadContracts();
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  const fixture = TestBed.createComponent(RjTelegramSettings);
  const ctrl = TestBed.inject(HttpTestingController);
  const host = fixture.nativeElement as HTMLElement;
  await fixture.whenStable();
  expect(host.querySelector('[data-telegram-state="loading"]')?.getAttribute('role')).toBe('status');
  const req = ctrl.expectOne(`${API}/telegram/link`);
  if (status === 'error') req.flush({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500, statusText: 'Error' });
  else req.flush(status);
  const stable = async () => {
    await settle();
    await fixture.whenStable();
  };
  await stable();
  const state = () => host.querySelector('[data-telegram-state]')?.getAttribute('data-telegram-state');
  const el = <T extends HTMLElement = HTMLElement>(selector: string) => host.querySelector<T>(selector);
  return { fixture, ctrl, host, state, el, stable };
}

describe('RjTelegramSettings', () => {
  afterEach(() => document.querySelectorAll('body > #telegram').forEach((node) => node.remove()));

  it('bot non configuré : « Bientôt disponible », aucun bouton', async () => {
    const { host, state } = await setup(fakeTelegramLinkStatus({ available: false }));
    expect(state()).toBe('unavailable');
    expect(host.textContent).toContain('Bientôt disponible');
    expect(host.querySelector('button, a')).toBeNull();
  });

  it('erreur de chargement : message, puis Réessayer relit l’état', async () => {
    const { ctrl, state, el, stable } = await setup('error');
    expect(state()).toBe('error');
    expect(el('[data-telegram-state="error"]')?.getAttribute('role')).toBe('alert');
    el<HTMLButtonElement>('[data-telegram-state="error"] button')?.click();
    ctrl.expectOne(`${API}/telegram/link`).flush(fakeTelegramLinkStatus());
    await stable();
    expect(state()).toBe('unlinked');
  });

  it('non lié → Connecter : deep link t.me ouvert dans un nouvel onglet, puis liaison détectée', async () => {
    const { ctrl, host, state, el, stable } = await setup();
    expect(state()).toBe('unlinked');
    expect(host.textContent).toContain('Non relié');
    expect(host.querySelectorAll('.bg-thunder')).toHaveLength(0);
    el<HTMLButtonElement>('[data-telegram-connect]')?.click();
    const req = ctrl.expectOne(`${API}/telegram/link-code`);
    expect(req.request.method).toBe('POST');
    const code = fakeTelegramLinkCode({ expiresAt: inTenMinutes() });
    req.flush(code);
    await stable();
    expect(state()).toBe('pending');
    const open = el<HTMLAnchorElement>('[data-telegram-open]');
    expect(open?.getAttribute('href')).toBe(code.deepLink);
    expect(open?.getAttribute('target')).toBe('_blank');
    expect(open?.getAttribute('rel')).toBe('noopener noreferrer');

    el<HTMLButtonElement>('[data-telegram-check]')?.click();
    ctrl.expectOne(`${API}/telegram/link`).flush(fakeTelegramLinkStatus());
    await stable();
    expect(el('[data-telegram-not-yet]')).not.toBeNull();

    // Retour depuis Telegram : relecture automatique, alertes actives par défaut (D3).
    document.dispatchEvent(new Event('visibilitychange'));
    ctrl.expectOne(`${API}/telegram/link`).flush(fakeTelegramLinked());
    await stable();
    expect(state()).toBe('linked');
    expect(el('[data-telegram-alerts] button[role="switch"]')?.getAttribute('aria-checked')).toBe('true');
  });

  it('lien expiré : « Générer un nouveau lien »', async () => {
    const { ctrl, host, state, el, stable } = await setup();
    el<HTMLButtonElement>('[data-telegram-connect]')?.click();
    ctrl.expectOne(`${API}/telegram/link-code`).flush(fakeTelegramLinkCode({ expiresAt: new Date(Date.now() - 1000).toISOString() }));
    await stable();
    expect(state()).toBe('expired');
    expect(el('[data-telegram-connect]')?.textContent).toContain('Générer un nouveau lien');
    expect(host.querySelector('[data-telegram-open]')).toBeNull();
  });

  it('lié : statut icône + mot, alertes coupées par PATCH, rétablies si l’API refuse', async () => {
    const { ctrl, host, state, el, stable } = await setup(fakeTelegramLinked());
    expect(state()).toBe('linked');
    expect(host.textContent).toContain('Relié');
    expect(host.textContent).toContain('20 novembre 2026');
    const toggle = () => el<HTMLButtonElement>('[data-telegram-alerts] button[role="switch"]') as HTMLButtonElement;
    toggle().click();
    const req = ctrl.expectOne(`${API}/telegram/link`);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ alertsEnabled: false });
    req.flush(fakeTelegramLinked({ alertsEnabled: false }));
    await stable();
    expect(toggle().getAttribute('aria-checked')).toBe('false');

    toggle().click();
    ctrl.expectOne(`${API}/telegram/link`).flush({ code: 'INTERNAL_ERROR', message: 'x' }, { status: 500, statusText: 'Error' });
    await stable();
    expect(toggle().getAttribute('aria-checked')).toBe('false');
  });

  it('délier : confirmation dans une bottom sheet, puis DELETE telegram/link', async () => {
    const { fixture, ctrl, state, el, stable } = await setup(fakeTelegramLinked());
    el<HTMLButtonElement>('[data-telegram-unlink]')?.click();
    await fixture.whenStable();
    const dialog = document.querySelector('[role="dialog"]') as HTMLElement;
    expect(dialog.textContent).toContain('Délier Telegram ?');
    dialog.querySelector<HTMLButtonElement>('[data-telegram-unlink-confirm]')?.click();
    const req = ctrl.expectOne(`${API}/telegram/link`);
    expect(req.request.method).toBe('DELETE');
    req.flush(null, { status: 204, statusText: 'No Content' });
    await stable();
    expect(state()).toBe('unlinked');
  });
});
