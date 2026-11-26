# bot-feature

Commandes, réponses d'analyse, groupes, anti-spam, liaison de compte, envoi des alertes (grammY, Nest). Tags `scope:bot`, `type:feature`.

Architecture et frontières : docs/BOT.md. Le projet ne dépend que de `scope:bot` et `scope:shared`.

- `nx test bot-feature`
- `nx typecheck bot-feature`

## Contenu
- `create-bot.ts` : bot grammY (middleware de requête, frontière d'erreur, journaux sans contenu), `registerBotProfile` (`setMyCommands` et descriptions en/fr).
- `commands.ts` : `/start` (`link_`, `ref_`), `/scan`, `/watch` `/unwatch` `/watchlist`, `/alerts`, `/unlink`, `/lang`, `/autoscan`, `/pro`, `/help`.
- `conversation.ts` : adresse collée (privé), mention / réponse / autoscan (groupe), boutons `w:` et `r:`, `my_chat_member`.
- `analysis.ts` : anti-doublon et limite horaire de groupe, « typing », « Analyse en cours… » après 1 s, image OG (cache `file_id`) ou texte.
- `bot-runtime.ts` : transports webhook / polling / fake ; `update-dispatcher.ts` : file du webhook (ordre par chat, doublons, charge bornée).
- `testing/` : faux Telegram (transformateur de la Bot API), mises à jour simulées, `createTestBot`.

## Démonstration sans compte Telegram
```
pnpm nx run bot:fake-telegram                 # faux serveur Bot API sur 127.0.0.1:8081
BOT_TRANSPORT=fake pnpm nx serve bot           # bot contre ce serveur et un faux RaijinApi
curl -s localhost:8081/_raijin/say -d '{"text":"/start"}'
curl -s localhost:8081/_raijin/say -d '{"chat":"group","text":"@RaijinShieldBot EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"}'
curl -s localhost:8081/_raijin/added           # ajout à un groupe ; /_raijin/click -d '{"data":"r:<mint>"}'
```
