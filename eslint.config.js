import js from '@eslint/js';
import ts from 'typescript-eslint';
import svelte from 'eslint-plugin-svelte';
import globals from 'globals';

export default ts.config(
	js.configs.recommended,
	...ts.configs.recommended,
	...svelte.configs.recommended,
	{ files: ['**/*.svelte', '**/*.svelte.ts'], languageOptions: { parserOptions: { parser: ts.parser } } },
	{ languageOptions: { globals: { ...globals.node, Bun: 'readonly' } } },
	// The DOM build and what runs on it.
	{ files: ['src/dom.ts', 'src/components/dom/**', 'test/dom.ts', 'test/ui-dom.ts', 'examples/cross-target/**', 'packages/ui/**'], languageOptions: { globals: { ...globals.browser } } },
	{ ignores: ['**/node_modules', '.native-build', '.native-tarballs', '.native-artifacts', 'dist', 'lib', 'starter', 'packages/*/template', 'packages/*/lib', 'docs/assets', 'test/.samples-tmp', 'test/.hot-tmp', 'test/.bundle-tmp', 'test/.dom-tmp', 'test/.linked-tmp','test/.ui-tmp', 'test/.linux-icon-tmp'] });
