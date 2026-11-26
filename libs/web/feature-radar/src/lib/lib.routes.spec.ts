import { webFeatureRadarRoutes } from './lib.routes';

describe('webFeatureRadarRoutes', () => {
  it('reste un tableau de routes chargées à la demande', () => {
    expect(Array.isArray(webFeatureRadarRoutes)).toBe(true);
  });
});
