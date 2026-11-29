import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { loadContracts } from '../contracts';
import { fakeTelegramLinkCode, fakeTelegramLinkStatus, fakeTelegramLinked } from '../testing/telegram-fixtures';
import { TelegramLinkService } from './telegram-link.service';

const API = '/api/v1';
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('TelegramLinkService', () => {
  let service: TelegramLinkService;
  let ctrl: HttpTestingController;

  beforeEach(async () => {
    await loadContracts();
    TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
    service = TestBed.inject(TelegramLinkService);
    ctrl = TestBed.inject(HttpTestingController);
  });

  afterEach(() => ctrl.verify());

  it('status : GET telegram/link validé par le contrat', async () => {
    const pending = service.status();
    ctrl.expectOne({ method: 'GET', url: `${API}/telegram/link` }).flush(fakeTelegramLinked());
    await expect(pending).resolves.toEqual(fakeTelegramLinked());
  });

  it('status : réponse hors contrat refusée', async () => {
    const pending = service.status();
    ctrl.expectOne(`${API}/telegram/link`).flush({ available: 'oui' });
    await expect(pending).rejects.toBeTruthy();
  });

  it('createLinkCode : POST telegram/link-code, deep link t.me accepté', async () => {
    const pending = service.createLinkCode();
    const req = ctrl.expectOne(`${API}/telegram/link-code`);
    expect(req.request.method).toBe('POST');
    req.flush(fakeTelegramLinkCode());
    await expect(pending).resolves.toEqual(fakeTelegramLinkCode());
  });

  it('createLinkCode : un lien qui ne pointe pas vers https://t.me est refusé', async () => {
    for (const deepLink of ['https://evil.example/RaijinShieldBot?start=link_x', 'http://t.me/RaijinShieldBot?start=link_x', 'javascript:alert(1)']) {
      const pending = service.createLinkCode();
      ctrl.expectOne(`${API}/telegram/link-code`).flush(fakeTelegramLinkCode({ deepLink }));
      await expect(pending).rejects.toBeTruthy();
    }
  });

  it('unlink : DELETE telegram/link', async () => {
    const pending = service.unlink();
    ctrl.expectOne({ method: 'DELETE', url: `${API}/telegram/link` }).flush(null, { status: 204, statusText: 'No Content' });
    await expect(pending).resolves.toBeUndefined();
  });

  it('setAlerts : PATCH telegram/link { alertsEnabled }', async () => {
    const pending = service.setAlerts(false);
    const req = ctrl.expectOne(`${API}/telegram/link`);
    expect(req.request.method).toBe('PATCH');
    expect(req.request.body).toEqual({ alertsEnabled: false });
    req.flush(fakeTelegramLinked({ alertsEnabled: false }));
    await settle();
    await expect(pending).resolves.toEqual(fakeTelegramLinked({ alertsEnabled: false }));
  });

  it('fixtures conformes au contrat', async () => {
    const contracts = await loadContracts();
    expect(() => contracts.telegramLinkStatusSchema.parse(fakeTelegramLinkStatus())).not.toThrow();
    expect(() => contracts.telegramLinkStatusSchema.parse(fakeTelegramLinked())).not.toThrow();
    expect(() => contracts.telegramLinkCodeResponseSchema.parse(fakeTelegramLinkCode())).not.toThrow();
  });
});
