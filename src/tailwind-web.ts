/**
 * `gpuix-svelte/tailwind` under `svelte-custom-renderer` + `browser` (GPUI wasm): Tailwind's
 * compiler needs Node and native addons, so browser bundles get the runtime registration helpers
 * for a prebuilt `TailwindSheet` and typed no-ops for the compiler functions.
 */

import { define_root_vars, define_styles } from './renderer.ts';
import { parse_css_text, resolve_background } from './style.ts';
import type { TailwindOptions, TailwindSheet } from './tailwind.ts';
import type { GpuiStyle } from './types.ts';

export type { TailwindOptions, TailwindSheet } from './tailwind.ts';

const empty_sheet = (): TailwindSheet => ({ rules: {}, root: [], root_style: '', dropped: [], approximated: {} });

const registered = new Set<string>();

/** Registers a sheet with the renderer: its rules as a global sheet, its variables as a `:root` rule. */
export function use_tailwind(sheet: TailwindSheet) {
	for (const name of registered) {
		if (!Object.hasOwn(sheet.rules, name)) define_styles(name, []);
	}
	registered.clear();
	for (const [name, rules] of Object.entries(sheet.rules)) {
		registered.add(name);
		define_styles(name, rules);
	}
	define_root_vars('gpuix-svelte/tailwind', sheet.root);
}

/**
 * `render()`'s `rootStyle` for the colours and font the stylesheet gives `html` and `body`. A `rootStyle`
 * replaces the root's own style, so this keeps the root filling the window as it does without one.
 * Call it after `use_tailwind()`, which declares the variables it reads.
 */
export function root_style(sheet: TailwindSheet): GpuiStyle {
	return resolve_background({ display: 'flex', width: '100%', height: '100%', position: 'relative', ...parse_css_text(sheet.root_style) });
}

export function flatten(_css: string): TailwindSheet {
	void _css;
	return empty_sheet();
}

export async function build_tailwind(_entry: string, _options?: TailwindOptions): Promise<TailwindSheet> {
	void _entry;
	void _options;
	return empty_sheet();
}

export async function tailwind(_entry: string, _options?: TailwindOptions): Promise<TailwindSheet> {
	void _entry;
	void _options;
	return empty_sheet();
}
