// Module virtuel d'Astro, inconnu de la règle des frontières Nx.
// eslint-disable-next-line @nx/enforce-module-boundaries
import { getCollection, type CollectionEntry } from 'astro:content';
import { fillCatalogTokens } from './content';
import { PRICING } from './pricing';
import { RADAR_FAQ_ID } from './radar-flag';
import type { FaqItem } from './seo';

/**
 * Questions de la FAQ triées, valeurs du catalogue des plans insérées. L'entrée du radar n'apparaît que si le radar
 * est inclus dans Pro (`PRICING.pro.radar`, décision D3) : `/faq`, `/tarifs`, l'accueil et le JSON-LD FAQPage.
 */
export async function getFaq(options: { homeOnly?: boolean } = {}): Promise<FaqItem[]> {
  const entries = await getCollection('faq');
  return entries
    .filter((entry) => !options.homeOnly || entry.data.home)
    .filter((entry) => PRICING.pro.radar || entry.id !== RADAR_FAQ_ID)
    .sort((a, b) => a.data.order - b.data.order)
    .map((entry) => ({
      id: entry.id,
      question: fillCatalogTokens(entry.data.question, PRICING),
      answer: fillCatalogTokens(entry.data.answer, PRICING),
    }));
}

export type Guide = CollectionEntry<'guides'>;

/** Guides du plus récent au plus ancien. */
export async function getGuides(): Promise<Guide[]> {
  const guides = await getCollection('guides');
  return guides.sort((a, b) => b.data.publishedAt.getTime() - a.data.publishedAt.getTime());
}

export function guidePath(slug: string): string {
  return `/guides/${slug}`;
}
