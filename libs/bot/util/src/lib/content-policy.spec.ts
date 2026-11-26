import { findForbiddenContent, isAllowedBotText } from './content-policy';

describe('findForbiddenContent', () => {
  it('accepte 🛡 ⚠️ ⛔ et •', () => {
    expect(isAllowedBotText('🛡 SAFE · ⚠️ CAUTION · ⛔ DANGER • ok → fin…')).toBe(true);
  });

  it('refuse fusée, argent, graphique et autres emojis', () => {
    expect(findForbiddenContent('🚀 💰 📈 ✅').emojis).toEqual(['🚀', '💰', '📈', '✅']);
  });

  it('refuse les mots de hype et d’incitation à l’achat, mots entiers seulement', () => {
    expect(findForbiddenContent('Next GEM, to the moon, x10, achète vite').words).toEqual(
      expect.arrayContaining(['gem', 'moon', 'to the moon', 'x10', 'achète']),
    );
    expect(isAllowedBotText('Gemini et Moonshot ne sont pas des mots interdits')).toBe(true);
    expect(isAllowedBotText('Buy now')).toBe(false);
  });
});
