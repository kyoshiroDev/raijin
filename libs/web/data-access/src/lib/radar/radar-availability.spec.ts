import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { AuthStore } from '../auth/auth.store';
import { fakeRadarAccess, fakeRadarDisabledAccess } from '../testing/radar-fixtures';
import { RadarAvailability } from './radar-availability';

const ACCESS = '/api/v1/radar/access';
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

function setup() {
  TestBed.configureTestingModule({ providers: [provideHttpClient(), provideHttpClientTesting()] });
  const auth = TestBed.inject(AuthStore);
  auth.clear();
  auth.whenReady = () => Promise.resolve();
  return { availability: TestBed.inject(RadarAvailability), ctrl: TestBed.inject(HttpTestingController) };
}

describe('RadarAvailability (décision D3)', () => {
  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('masqué par défaut, ouvert seulement après enabled: true, une seule lecture', async () => {
    const { availability, ctrl } = setup();
    expect(availability.open()).toBe(false);
    const first = availability.ensure();
    const second = availability.ensure();
    await tick();
    ctrl.expectOne(ACCESS).flush(fakeRadarAccess(false));
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(availability.open()).toBe(true);
    await availability.ensure();
    ctrl.expectNone(ACCESS);
  });

  it('coupé, réponse inattendue ou erreur réseau : reste masqué', async () => {
    const { availability, ctrl } = setup();
    const closed = availability.ensure();
    await tick();
    ctrl.expectOne(ACCESS).flush(fakeRadarDisabledAccess());
    await expect(closed).resolves.toBe(false);
    expect(availability.open()).toBe(false);

    TestBed.resetTestingModule();
    const other = setup();
    const odd = other.availability.ensure();
    await tick();
    // Droit accordé sur un radar coupé : contraire au contrat, rejeté.
    other.ctrl.expectOne(ACCESS).flush({ enabled: false, allowed: true, windowHours: 24, refreshMinutes: 5 });
    await expect(odd).resolves.toBe(false);

    const failed = other.availability.ensure();
    await tick();
    other.ctrl.expectOne(ACCESS).error(new ProgressEvent('error'));
    await expect(failed).resolves.toBe(false);
    expect(other.availability.open()).toBe(false);
  });

  it('droits transmis par l’écran radar : aucune requête', async () => {
    const { availability, ctrl } = setup();
    availability.report({ enabled: true });
    await expect(availability.ensure()).resolves.toBe(true);
    availability.report({ enabled: false });
    expect(availability.open()).toBe(false);
    ctrl.expectNone(ACCESS);
  });
});
