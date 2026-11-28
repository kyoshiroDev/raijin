# bot-data-access

Client HTTP des routes internes de l'API (`/api/v1/internal/bot/*`, jeton de service, réponses validées par Zod), état éphémère Redis (anti-spam, verrous), file BullMQ d'envoi Telegram. Tags `scope:bot`, `type:data-access`.

Architecture et frontières : docs/BOT.md. Le projet ne dépend que de `scope:bot` et `scope:shared`.

- `nx test bot-data-access`
- `nx typecheck bot-data-access`
