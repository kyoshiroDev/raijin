import { BOT_FIXTURE_MINTS } from '../testing/analysis-fixtures';
import { extractMintFromMessage } from './message-address';

const MINT = BOT_FIXTURE_MINTS.warn;

describe('extractMintFromMessage', () => {
  it('adresse seule', () => {
    expect(extractMintFromMessage(`  ${MINT}  `)).toEqual({ address: MINT, source: 'raw', kind: 'mint', bare: true });
  });

  it('adresse dans une phrase, avec ponctuation', () => {
    expect(extractMintFromMessage(`regarde ça : (${MINT}), sérieux ?`)).toMatchObject({ address: MINT, bare: false });
  });

  it('ignore la commande et la mention', () => {
    expect(extractMintFromMessage(`/scan@RaijinShieldBot ${MINT}`)).toMatchObject({ address: MINT, bare: true });
    expect(extractMintFromMessage(`@RaijinShieldBot ${MINT}`)).toMatchObject({ address: MINT, bare: true });
  });

  it.each([
    [`https://dexscreener.com/solana/${MINT}`, 'dexscreener'],
    [`dexscreener.com/solana/${MINT}?maker=x`, 'dexscreener'],
    [`https://pump.fun/coin/${MINT}`, 'pumpfun'],
    [`https://www.pump.fun/${MINT}`, 'pumpfun'],
    [`https://solscan.io/token/${MINT}`, 'solscan'],
    [`https://birdeye.so/token/${MINT}?chain=solana`, 'birdeye'],
  ])('lien autorisé %s', (link, source) => {
    expect(extractMintFromMessage(link)).toMatchObject({ address: MINT, source });
  });

  it.each([
    `https://dexscreener.com.evil.io/solana/${MINT}`,
    `https://evil-dexscreener.com/solana/${MINT}`,
    `https://pump.fun.attacker.net/coin/${MINT}`,
    `javascript:alert('${MINT}')`,
    `ftp://solscan.io/token/${MINT}`,
    `https://user@solscan.io/token/${MINT}`,
    `https://solscan.io:8443/token/${MINT}`,
    `https://solscan.io/token/${MINT}?cluster=devnet`,
    `https://birdeye.so/token/${MINT}?chain=ethereum`,
    'https://example.com/',
  ])('refuse %s', (text) => {
    expect(extractMintFromMessage(text)).toBeNull();
  });

  it('refuse une adresse invalide (base58 incorrect, trop courte)', () => {
    expect(extractMintFromMessage('0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl0OIl')).toBeNull();
    expect(extractMintFromMessage('abc')).toBeNull();
  });

  it('lit un message de 4096 caractères sans planter et sans aller au-delà de 64 mots', () => {
    expect(extractMintFromMessage(`${'a '.repeat(2048)}${MINT}`)).toBeNull();
    expect(extractMintFromMessage('x'.repeat(10_000))).toBeNull();
  });

  it('lit les liens cachés (text_link) après le texte visible', () => {
    expect(extractMintFromMessage('regarde ce token', [`https://dexscreener.com/solana/${MINT}`])).toMatchObject({ address: MINT, bare: false });
    expect(extractMintFromMessage('regarde', ['https://evil.io/x'])).toBeNull();
  });
});
