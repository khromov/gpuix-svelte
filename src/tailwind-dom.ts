/**
 * `gpuix-svelte/tailwind` without `svelte-custom-renderer` (Vite / SvelteKit DOM builds): the DOM
 * uses Tailwind's own Vite plugin, so this entry imports only types and exports typed no-ops.
 */

import type { TailwindOptions, TailwindSheet } from './tailwind.ts';
import type { GpuiStyle } from './types.ts';

export type { TailwindOptions, TailwindSheet } from './tailwind.ts';

export function use_tailwind(_sheet: TailwindSheet) {
	void _sheet;
}

export function root_style(_sheet: TailwindSheet): GpuiStyle {
	void _sheet;
	return {};
}

export function flatten(_css: string): TailwindSheet {
	void _css;
	return { rules: {}, root: [], root_style: '', dropped: [], approximated: {} };
}

export async function build_tailwind(_entry: string, _options?: TailwindOptions): Promise<TailwindSheet> {
	void _entry;
	void _options;
	return { rules: {}, root: [], root_style: '', dropped: [], approximated: {} };
}

export async function tailwind(_entry: string, _options?: TailwindOptions): Promise<TailwindSheet> {
	void _entry;
	void _options;
	return { rules: {}, root: [], root_style: '', dropped: [], approximated: {} };
}
