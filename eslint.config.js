import tseslint from 'typescript-eslint';

// Modules that packages/core may never import: it must stay free of network and process code
// (spec/12 §12.6). Only packages/ai and apps/server may touch the network or spawn processes.
const CORE_BANNED = [
  'http', 'https', 'net', 'tls', 'dgram', 'dns', 'child_process', 'worker_threads', 'cluster',
  'node:http', 'node:https', 'node:net', 'node:tls', 'node:dgram', 'node:dns',
  'node:child_process', 'node:worker_threads', 'node:cluster',
  'undici', 'ws', 'axios', 'node-fetch',
];

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '_reference/**', 'work/**', '.claude/**', '.tools/**', 'docs/**', '**/migrations/**', 'test-results/**', 'playwright-report/**'] },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },
  {
    files: ['packages/core/src/**/*.ts'],
    ignores: ['packages/core/src/**/*.test.ts'],
    rules: {
      'no-restricted-imports': ['error', { paths: CORE_BANNED.map((name) => ({ name, message: 'packages/core must stay free of network and process code.' })) }],
      'no-restricted-globals': ['error',
        { name: 'fetch', message: 'No network in packages/core.' },
        { name: 'WebSocket', message: 'No network in packages/core.' },
        { name: 'XMLHttpRequest', message: 'No network in packages/core.' },
        { name: 'EventSource', message: 'No network in packages/core.' },
      ],
      'no-eval': 'error',
      'no-new-func': 'error',
      'no-restricted-syntax': ['error', { selector: 'ImportExpression', message: 'No dynamic import() in packages/core.' }],
    },
  },
);
