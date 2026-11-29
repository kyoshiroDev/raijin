import { ClickDeduplicator } from '@raijin/api-analytics';
import { testConfig } from '@raijin/api-core';
import type { Request, Response } from 'express';
import type { BotEventsService } from '../events/bot-events.service';
import { GoProController, proRedirectUrl } from './go-pro.controller';

const BROWSER = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile Safari/604.1';
const request = (ip: string, ua: string | null = BROWSER) => ({ ip, headers: ua ? { 'user-agent': ua } : {} }) as unknown as Request;
const response = () => ({ redirect: jest.fn() });

describe('GoProController (bot_pro_click filtré)', () => {
  const config = testConfig({ LANDING_URL: 'https://raijinshield.com' });
  const target = proRedirectUrl(config.landingUrl, 'group');

  function setup(clicks?: ClickDeduplicator) {
    const events = { proClick: jest.fn(async () => undefined) };
    return { events, controller: new GoProController(events as unknown as BotEventsService, config, clicks) };
  }

  it('robots d’aperçu : redirection identique, aucun événement', async () => {
    const { events, controller } = setup(new ClickDeduplicator(null, 'sel'));
    for (const ua of ['TelegramBot (like TwitterBot)', 'Twitterbot/1.0', 'facebookexternalhit/1.1', 'Slackbot 1.0', 'Discordbot/2.0']) {
      const res = response();
      await controller.pro('group', request('203.0.113.9', ua), res as unknown as Response);
      expect(res.redirect).toHaveBeenCalledWith(302, target);
    }
    expect(events.proClick).not.toHaveBeenCalled();
  });

  it('clics répétés de la même IP : un seul événement sur 10 min ; autre IP ou autre chat : compté', async () => {
    const { events, controller } = setup();
    for (let i = 0; i < 4; i += 1) {
      const res = response();
      await controller.pro('group', request('203.0.113.9'), res as unknown as Response);
      expect(res.redirect).toHaveBeenCalledWith(302, target);
    }
    expect(events.proClick).toHaveBeenCalledTimes(1);
    await controller.pro('private', request('203.0.113.9'), response() as unknown as Response);
    await controller.pro('group', request('203.0.113.10'), response() as unknown as Response);
    expect(events.proClick).toHaveBeenCalledTimes(3);
  });

  it('Redis indisponible : redirection servie, événement perdu', async () => {
    const down = new ClickDeduplicator({ set: jest.fn(async () => Promise.reject(new Error('down'))) } as never, 'sel');
    const { events, controller } = setup(down);
    const res = response();
    await controller.pro('group', request('203.0.113.9'), res as unknown as Response);
    expect(res.redirect).toHaveBeenCalledWith(302, target);
    expect(events.proClick).not.toHaveBeenCalled();
  });
});
