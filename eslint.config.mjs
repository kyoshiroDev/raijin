import nx from '@nx/eslint-plugin';

/**
 * Frontières du monorepo Raijin Shield (PROMPT.md §1, détail dans docs/ARCHITECTURE.md).
 * - feature → feature, ui, data-access, util, contracts, brand
 * - ui → ui, util, brand
 * - scope:web ↮ scope:api ; tout le monde → scope:shared
 * - aucun projet Raijin → scope:bench (seul scope:bench peut dépendre de scope:bench)
 * - scope:server (libs/server/*, Node, sans métier) : utilisable par scope:api et scope:bench,
 *   ne dépend que de scope:shared (docs/ARCHITECTURE.md §17.1)
 * - scope:bot (apps/bot, libs/bot/*) : ne dépend que de scope:bot et scope:shared ; il parle à l'API
 *   uniquement par HTTP (routes internes, docs/BOT.md §3) ; aucun autre scope ne dépend de scope:bot
 */
const depConstraints = [
  // --- Scopes ---
  { sourceTag: 'scope:web', onlyDependOnLibsWithTags: ['scope:web', 'scope:shared'] },
  { sourceTag: 'scope:api', onlyDependOnLibsWithTags: ['scope:api', 'scope:server', 'scope:solana', 'scope:shared'] },
  { sourceTag: 'scope:landing', onlyDependOnLibsWithTags: ['scope:landing', 'scope:shared'] },
  { sourceTag: 'scope:shared', onlyDependOnLibsWithTags: ['scope:shared'] },
  // Intégrations Solana (libs/api/solana) : serveur uniquement, partagées par l'API Raijin et
  // l'API du banc (PROMPT.md §4.8). Elles ne dépendent ni de scope:api ni de scope:bench.
  { sourceTag: 'scope:solana', onlyDependOnLibsWithTags: ['scope:solana', 'scope:shared'] },
  { sourceTag: 'scope:bench', onlyDependOnLibsWithTags: ['scope:bench', 'scope:server', 'scope:solana', 'scope:shared'] },
  // Briques serveur partagées par l'API Raijin et l'API du banc : jamais de scope:api ni de scope:bench.
  { sourceTag: 'scope:server', onlyDependOnLibsWithTags: ['scope:server', 'scope:shared'] },
  // Bot Telegram : jamais de scope:api, scope:web, scope:solana, scope:server ni scope:bench (docs/BOT.md §3).
  { sourceTag: 'scope:bot', onlyDependOnLibsWithTags: ['scope:bot', 'scope:shared'] },
  // --- Types ---
  {
    sourceTag: 'type:app',
    onlyDependOnLibsWithTags: ['type:feature', 'type:ui', 'type:data-access', 'type:util', 'type:contracts', 'type:brand'],
  },
  {
    sourceTag: 'type:feature',
    onlyDependOnLibsWithTags: ['type:feature', 'type:ui', 'type:data-access', 'type:util', 'type:contracts', 'type:brand'],
  },
  { sourceTag: 'type:ui', onlyDependOnLibsWithTags: ['type:ui', 'type:util', 'type:brand'] },
  { sourceTag: 'type:data-access', onlyDependOnLibsWithTags: ['type:data-access', 'type:util', 'type:contracts'] },
  { sourceTag: 'type:util', onlyDependOnLibsWithTags: ['type:util', 'type:contracts'] },
  { sourceTag: 'type:contracts', onlyDependOnLibsWithTags: ['type:contracts', 'type:util'] },
  { sourceTag: 'type:brand', onlyDependOnLibsWithTags: [] },
];

export default [
  ...nx.configs['flat/base'],
  ...nx.configs['flat/typescript'],
  ...nx.configs['flat/javascript'],
  {
    ignores: ['**/dist', '**/out-tsc', '**/.astro', '**/vite.config.*.timestamp*', '**/vitest.config.*.timestamp*'],
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mts', '**/*.cts', '**/*.mjs', '**/*.cjs'],
    rules: {
      '@nx/enforce-module-boundaries': [
        'error',
        {
          enforceBuildableLibDependency: true,
          banTransitiveDependencies: true,
          allow: ['^.*/eslint(\\.base)?\\.config\\.[cm]?[jt]s$'],
          depConstraints,
        },
      ],
    },
  },
  {
    // `import { z } from 'zod'` (ou `import z from 'zod'`) fait entrer tout Zod dans le bundle front,
    // locales et JSON Schema compris (454 kB contre 90 kB mesurés à l'esbuild) ; `import * as z from
    // 'zod'` reste éliminable. Convention appliquée partout (docs/ARCHITECTURE.md §10).
    files: ['**/*.ts', '**/*.mts', '**/*.cts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "ImportDeclaration[source.value='zod'][importKind!='type'] > ImportSpecifier[imported.name='z'][importKind!='type'], ImportDeclaration[source.value='zod'][importKind!='type'] > ImportDefaultSpecifier",
          message: "Utiliser « import * as z from 'zod' » : le namespace z importé par nom n'est pas éliminé au build (bundle front).",
        },
      ],
    },
  },
];
