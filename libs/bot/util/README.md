# bot-util

Fonctions pures : extraction d'adresse (texte et liens sur liste blanche), échappement HTML Telegram, troncature, liens UTM, légende d'analyse. Tags `scope:bot`, `type:util`.

Architecture et frontières : docs/BOT.md. Le projet ne dépend que de `scope:bot` et `scope:shared`.

- `nx test bot-util`
- `nx typecheck bot-util`
