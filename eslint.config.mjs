// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';

/**
 * Flat config, because ESLint 9+ no longer reads .eslintrc — the repo carried
 * `eslint-disable` comments for a linter that was never actually installed, so
 * none of them were doing anything.
 *
 * Type-aware rules are deliberately left out: they need a full program per run,
 * which on a small computer turns `npm run lint` into a minutes-long job. `tsc --noEmit`
 * already covers the type side.
 */
export default tseslint.config(
  {
    ignores: ['dist/**', 'node_modules/**', 'dashboard/**', '{plugins,examples}/*/dashboard/**'],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.ts'],
    languageOptions: {
      parserOptions: { ecmaVersion: 2022, sourceType: 'module' },
    },
    rules: {
      // The proxy speaks a wire protocol: packet payloads are genuinely
      // `Record<string, unknown>` until a module narrows them, and the casts
      // that does are the normal way to read a field here.
      '@typescript-eslint/no-explicit-any': 'warn',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
      // The project is CommonJS and several libraries (prismarine-chunk, vec3)
      // are require-only, which is what the existing disable comments are for.
      '@typescript-eslint/no-var-requires': 'off',
      '@typescript-eslint/no-require-imports': 'off',
      'no-console': 'off',
      eqeqeq: ['error', 'smart'],
      'prefer-const': 'error',
    },
  },
  {
    // Plain Node scripts, run by npm rather than compiled.
    files: ['tools/**/*.js', 'examples/**/*.js', 'tests/fixtures/**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: {
        require: 'readonly', module: 'writable', exports: 'writable',
        __dirname: 'readonly', __filename: 'readonly',
        console: 'readonly', process: 'readonly', Buffer: 'readonly', Response: 'readonly',
      },
    },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
);
