/**
 * Tailwind CSS v4 for a GPUI window. Tailwind compiles the stylesheet as it would for a browser, then
 * every utility becomes a one-class rule in a global sheet: GPUI matches a class, a `:hover`,
 * `:active` or `:focus-visible` state and a window-size `@media`, so that is the shape each rule is
 * flattened into. Theme values are inlined; the app's palette and Tailwind's own composition
 * variables (`--tw-shadow`, `--tw-ring-color`, the gradient stops) stay variables, which the
 * renderer resolves per element as a browser would. Everything GPUI can't match is reported.
 *
 * Needs `tailwindcss`, `@tailwindcss/node` and `@tailwindcss/oxide` installed beside gpuix-svelte.
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { Features, transform } from 'lightningcss';
import { parseCss, type AST } from 'svelte/compiler';
import { args_at, evaluate_math, split_top } from './css-values.ts';
import { parse_media_query } from './media.ts';
import { define_root_vars, define_styles } from './renderer.ts';
import { parse_css_text } from './style.ts';
import type { ClassRule, GpuiStyle, Pseudo, RootRule } from './types.ts';

export interface TailwindSheet {
	/** Class name to its rules, each carrying its rank in Tailwind's stylesheet as `order`. */
	rules: Record<string, ClassRule[]>;
	/** The app's own `:root` variables and Tailwind's `@property` initial values. */
	root: RootRule[];
	/** What the stylesheet gives `html` and `body`, as CSS text; `root_style()` makes a `rootStyle` of it. */
	root_style: string;
	/** Utilities found in the sources that GPUI can't express, by class name. */
	dropped: string[];
	/** Utilities that render, but not as they would in a browser, with why. */
	approximated: Record<string, string>;
}

type Node = AST.CSS.Rule | AST.CSS.Atrule | AST.CSS.Declaration;
type Vars = Map<string, string>;
type State = Exclude<Pseudo, null>;

/** `focus` reads as `focus-visible`: GPUI tells the renderer of keyboard focus only. */
const PSEUDOS: Record<string, State> = {
	hover: 'hover',
	active: 'active',
	focus: 'focusVisible',
	'focus-visible': 'focusVisible'
};

/** What GPUI has a field for (docs/styling.md); everything else is dropped quietly. */
const SUPPORTED = new Set(
	`display flex-direction flex-wrap flex-grow flex-shrink flex-basis gap row-gap column-gap align-items align-self
	align-content justify-content grid-template-columns grid-template-rows width height min-width min-height max-width
	max-height aspect-ratio padding padding-top padding-right padding-bottom padding-left margin margin-top margin-right
	margin-bottom margin-left position top right bottom left inset overflow overflow-x overflow-y background
	background-color background-image color border-color opacity border-width border-top-width border-right-width
	border-bottom-width border-left-width border-style border-radius border-top-left-radius border-top-right-radius
	border-bottom-left-radius border-bottom-right-radius box-shadow outline-width outline-color outline-offset font-size
	font-family font-weight text-align line-height white-space text-overflow text-decoration line-clamp visibility
	cursor pointer-events user-select scrollbar-color scrollbar-width`.split(/\s+/)
);

/** Keyword properties and the values GPUI reads; anything else would be dropped with a warning at runtime. */
const KEYWORDS: Record<string, Set<string>> = Object.fromEntries(
	Object.entries({
		display: 'flex grid',
		'flex-direction': 'row column',
		'flex-wrap': 'wrap wrap-reverse nowrap',
		'align-items': 'center start end flex-start flex-end stretch baseline',
		'align-self': 'center start end flex-start flex-end stretch baseline',
		'align-content': 'center start end flex-start flex-end space-between space-around space-evenly stretch normal',
		'justify-content': 'center start end flex-start flex-end space-between space-around space-evenly',
		position: 'relative absolute fixed',
		overflow: 'hidden scroll auto',
		'overflow-x': 'hidden scroll auto',
		'overflow-y': 'hidden scroll auto',
		'border-style': 'solid dashed',
		'text-align': 'left center right start',
		'white-space': 'nowrap normal',
		'text-overflow': 'ellipsis',
		'text-decoration': 'underline line-through none',
		visibility: 'hidden visible',
		'pointer-events': 'none auto',
		'user-select': 'none text auto'
	}).map(([property, values]) => [property, new Set(values.split(' '))])
);

/** Lengths only, so `auto` or `%` there is GPUI rejecting the value. */
const PIXEL_ONLY = /^(?:padding|margin|gap|row-gap|column-gap|top|right|bottom|left|inset|border(?:-\w+)?-(?:width|radius)|border-radius|outline-(?:width|offset)|font-size|line-height|flex-basis|scrollbar-width)/;
const SIZES = /^(?:min-|max-)?(?:width|height)$/;

const LOGICAL: Record<string, [string, string]> = {
	'padding-inline': ['padding-left', 'padding-right'],
	'padding-block': ['padding-top', 'padding-bottom'],
	'margin-inline': ['margin-left', 'margin-right'],
	'margin-block': ['margin-top', 'margin-bottom'],
	'inset-inline': ['left', 'right'],
	'inset-block': ['top', 'bottom'],
	'border-inline-width': ['border-left-width', 'border-right-width'],
	'border-block-width': ['border-top-width', 'border-bottom-width'],
	'place-content': ['align-content', 'justify-content']
};
const RENAMED: Record<string, string> = {
	'padding-inline-start': 'padding-left',
	'padding-inline-end': 'padding-right',
	'padding-block-start': 'padding-top',
	'padding-block-end': 'padding-bottom',
	'margin-inline-start': 'margin-left',
	'margin-inline-end': 'margin-right',
	'margin-block-start': 'margin-top',
	'margin-block-end': 'margin-bottom',
	'inset-inline-start': 'left',
	'inset-inline-end': 'right',
	'border-start-start-radius': 'border-top-left-radius',
	'border-start-end-radius': 'border-top-right-radius',
	'border-end-start-radius': 'border-bottom-left-radius',
	'border-end-end-radius': 'border-bottom-right-radius',
	'border-top-style': 'border-style',
	'border-right-style': 'border-style',
	'border-bottom-style': 'border-style',
	'border-left-style': 'border-style',
	'text-decoration-line': 'text-decoration',
	'place-items': 'align-items',
	'place-self': 'align-self',
	'-webkit-line-clamp': 'line-clamp'
};
const KEYWORD_ALIASES: Record<string, Record<string, string>> = {
	display: { 'inline-flex': 'flex', 'inline-grid': 'grid' },
	// GPUI has no `static`; with no offsets `relative` lays out the same, which is what `md:static` undoes a `fixed` for.
	position: { static: 'relative', sticky: 'relative' },
	overflow: { clip: 'hidden' },
	'overflow-x': { clip: 'hidden' },
	'overflow-y': { clip: 'hidden' },
	'text-align': { end: 'right' },
	'user-select': { all: 'text' }
};

/** What the base layer's `*` sets that GPUI never inherits, and the utilities that need it said again. */
const SCROLLS = /^overflow(?:-[xy])?:(?:scroll|auto)$/;
const BASE_DEFAULTS: Array<[property: string, needed_by: RegExp]> = [
	['border-color', /^border(?:-(?:top|right|bottom|left))?-width:/],
	['outline-color', /^outline-width:/],
	['scrollbar-color', SCROLLS],
	['scrollbar-width', SCROLLS]
];

/**
 * Inlines `var()`s that `inline` names, recursively, and keeps every other one as written (with a
 * `rename` applied). Null when an inlined one has no value and no fallback.
 */
function substitute(value: string, inline: Vars, rename: (name: string) => string | null = () => null, depth = 0): string | null {
	if (depth > 20) return null;
	let out = '';
	let at = 0;
	for (let i = value.indexOf('var(', at); i !== -1; i = value.indexOf('var(', at)) {
		const [args, end] = args_at(value, i + 3);
		const comma = args.indexOf(',');
		const key = (comma === -1 ? args : args.slice(0, comma)).trim().replace(/^--/, '');
		const fallback = comma === -1 ? null : args.slice(comma + 1);
		out += value.slice(at, i);
		at = end;
		const raw = inline.get(key);
		if (raw === undefined) {
			const tail = fallback === null ? '' : `,${substitute(fallback, inline, rename, depth + 1) ?? fallback}`;
			const own = `var(--${key}${tail})`;
			const renamed = rename(key);
			out += renamed === null ? own : `var(--${renamed}, ${own})`;
			continue;
		}
		const resolved = substitute(raw.trim(), inline, rename, depth + 1);
		if (resolved === null) return null;
		out += resolved;
	}
	return out + value.slice(at);
}

const px = (value: string) => (/rem$/.test(value) ? parseFloat(value) * 16 : parseFloat(value));

/** `flex: 1`, `flex: auto`, `flex: none` and `flex: <grow> <shrink> <basis>`. */
function expand_flex(value: string): Array<[string, string]> {
	if (value === 'none') return [['flex-grow', '0'], ['flex-shrink', '0']];
	if (value === 'auto') return [['flex-grow', '1'], ['flex-shrink', '1']];
	const [grow, shrink = '1', basis = '0'] = value.split(/\s+/);
	const out: Array<[string, string]> = [['flex-grow', grow], ['flex-shrink', shrink]];
	if (basis !== 'auto' && !/%$/.test(basis) && basis !== '0%') out.push(['flex-basis', basis]);
	else if (basis === '0%') out.push(['flex-basis', '0']);
	return out;
}

/** One declaration as the declarations GPUI reads, or none when it can't use it. */
function lower(property: string, value: string, approx: (why: string) => void): Array<[string, string]> {
	value = value.replace(/\s*!important$/, '').trim();
	if (property === 'flex') return expand_flex(value);
	if (LOGICAL[property]) {
		const [a, b = a] = split_top(value, ' ');
		return [...lower(LOGICAL[property][0], a, approx), ...lower(LOGICAL[property][1], b, approx)];
	}
	property = RENAMED[property] ?? property;
	if (property === 'display' && value === 'none') {
		// Absolute so it takes no room; a display utility under a variant puts both back (see `emit`).
		approx('GPUI has no `display: none`, so it is `visibility: hidden` out of the flow; use {#if} to take it out');
		return [['visibility', 'hidden'], ['position', 'absolute']];
	}
	if (!SUPPORTED.has(property)) return [];
	value = KEYWORD_ALIASES[property]?.[value] ?? value;
	if (KEYWORDS[property] && !value.includes('var(') && !KEYWORDS[property].has(value)) return [];
	if (property === 'opacity' && /%$/.test(value)) value = String(parseFloat(value) / 100);
	// lightningcss writes `calc(infinity * 1px)` as the largest float; GPUI clamps a radius to its box anyway.
	value = value.replace(/\b\d+(?:\.\d+)?e\+?\d+px\b/gi, '9999px');
	if (property === 'font-family') {
		// GPUI takes one family and its default is the system UI font, so a system stack is best left to it.
		const first = split_top(value, ',')[0]?.replace(/^["']|["']$/g, '');
		if (!first || /^(?:-apple-system|BlinkMacSystemFont|system-ui|ui-(?:sans-serif|serif|monospace|rounded)|sans-serif|serif|monospace)$/i.test(first)) return [];
		return [[property, first.includes(' ') ? `'${first}'` : first]];
	}
	// GPUI's grid takes a count of equal tracks, which is what `grid-cols-N` asks for.
	const tracks = /^repeat\((\d+),\s*minmax\(0(?:px)?,\s*1fr\)\)$/.exec(value);
	if (property.startsWith('grid-template-')) return tracks ? [[property, tracks[1]]] : [];
	// The app's root fills the window, so a full viewport is the whole of it.
	if (SIZES.test(property)) value = value.replace(/^100(?:d|s|l)?v[hw]$/, '100%');
	if (property === 'scrollbar-width') value = value === 'thin' ? '8px' : value === 'none' ? '0' : value;
	if (PIXEL_ONLY.test(property) && /%|\bauto\b/.test(value)) return [];
	if (/\b\d*\.?\d+(?:em|vh|vw|dvh|svh|lvh|ch|ex|cqw|cqh)\b/.test(value)) return [];
	if (/\b(?:inherit|initial|unset|revert)\b/.test(value)) return [];
	// GPUI reads a unitless line-height as pixels; one that came from a ratio has no font size here to scale by.
	if (property === 'line-height' && /^[\d.]+$/.test(value)) return [];
	return [[property, value]];
}

/** `.a\:b` to `a:b`, and CSS's hex escapes. */
const unescape = (name: string) =>
	name.replace(/\\([0-9a-f]{1,6}\s?|.)/gi, (_, c: string) => (/^[0-9a-f]{2,6}\s?$/i.test(c) ? String.fromCodePoint(parseInt(c, 16)) : c));

/** `.k *` in `:is(.k *)`, which is how `@custom-variant dark (&:is(.dark *))` writes `dark:`, as `k`. */
function ancestor_class(selector: AST.CSS.SimpleSelector): string | null {
	if (selector.type !== 'PseudoClassSelector' || (selector.name !== 'is' && selector.name !== 'where') || selector.args?.children.length !== 1) return null;
	const [outer, inner, ...rest] = selector.args.children[0].children;
	const [k, ...more] = outer?.selectors ?? [];
	const star = inner?.selectors[0];
	if (rest.length > 0 || more.length > 0 || k?.type !== 'ClassSelector' || inner?.combinator?.name !== ' ' || star?.type !== 'TypeSelector' || star.name !== '*') return null;
	return unescape(k.name);
}

/** `.name`, at most one state GPUI applies natively and at most one ancestor class, or null for anything else. */
function simple_selector(complex: AST.CSS.ComplexSelector): [string, Pseudo, string | null] | null {
	if (complex.children.length !== 1) return null;
	const [first, ...rest] = complex.children[0].selectors;
	if (first?.type !== 'ClassSelector') return null;
	let pseudo: Pseudo = null;
	let ancestor: string | null = null;
	for (const s of rest) {
		const k = ancestor_class(s);
		if (k !== null && ancestor === null) ancestor = k;
		else if (s.type === 'PseudoClassSelector' && s.args === null && s.name in PSEUDOS && pseudo === null) pseudo = PSEUDOS[s.name];
		else return null;
	}
	return [unescape(first.name), pseudo, ancestor];
}

/**
 * The variable an ancestor class declares, empty, for its variant to read: a declaration that starts
 * with it resolves inside the class and is dropped (an unset variable, without a fallback) outside.
 */
const marker = (ancestor: string) => `tw-in-${ancestor.replace(/[^\w-]/g, '_')}`;

/** The utility a selector belongs to: its longest class, since `group-hover:flex` also names `.group` inside. */
function first_class(node: unknown): string | null {
	if (node === null || typeof node !== 'object') return null;
	let best: string | null = (node as { type?: string }).type === 'ClassSelector' ? (node as AST.CSS.ClassSelector).name : null;
	for (const value of Object.values(node)) {
		const found = first_class(value);
		if (found !== null && (best === null || found.length > best.length)) best = found;
	}
	return best;
}

const only = (prelude: AST.CSS.SelectorList) =>
	prelude.children.length === 1 && prelude.children[0].children.length === 1 && prelude.children[0].children[0].selectors.length === 1
		? prelude.children[0].children[0].selectors[0]
		: null;
const has = (prelude: AST.CSS.SelectorList, test: (s: AST.CSS.SimpleSelector) => boolean) =>
	prelude.children.some((c) => c.children.length === 1 && c.children[0].selectors.length === 1 && test(c.children[0].selectors[0]));
const is_root = (prelude: AST.CSS.SelectorList) => has(prelude, (s) => s.type === 'PseudoClassSelector' && s.name === 'root');
const is_universal = (prelude: AST.CSS.SelectorList) => has(prelude, (s) => s.type === 'TypeSelector' && s.name === '*');
const is_tag = (prelude: AST.CSS.SelectorList, tag: string) => has(prelude, (s) => s.type === 'TypeSelector' && s.name === tag);

/** Media a window can answer: its size and orientation. A desktop always hovers with a fine pointer. */
function media_prelude(prelude: string): string | null | 'always' {
	if (/\(\s*(?:any-)?hover\s*:\s*none\s*\)|\(\s*(?:any-)?pointer\s*:\s*(?:coarse|none)\s*\)/.test(prelude)) return null;
	const rest = prelude
		.replace(/\(\s*(?:any-)?hover\s*:\s*hover\s*\)|\(\s*(?:any-)?pointer\s*:\s*fine\s*\)/g, '')
		.replace(/^\s*and\s+|\s+and\s*$|\band\s+(?=and\b)/g, '')
		.trim();
	if (rest === '') return 'always';
	return parse_media_query(rest) === null ? null : rest;
}

const declarations = (block: AST.CSS.Block) => block.children.filter((c): c is AST.CSS.Declaration => c.type === 'Declaration');

/** Turns Tailwind's compiled CSS into a sheet. */
export function flatten(css: string): TailwindSheet {
	const ast = parseCss(transform({ filename: 'tailwind.css', code: Buffer.from(css), include: Features.Nesting }).code.toString());
	const children = (node: AST.CSS.Atrule) => (node.block?.children ?? []) as Node[];

	const theme: Vars = new Map();
	const initial: Record<string, string> = {};
	const app: Record<string, string> = {};
	const base: Record<string, string> = {};
	const root_decls: Record<string, string> = {};
	/** Variables a state rule declares, per state: GPUI can't scope a variable to a state, so these get renamed. */
	const state_vars: Record<State, Set<string>> = { hover: new Set(), active: new Set(), focusVisible: new Set() };
	const element_rules: Array<{ selector: string; vars: Record<string, string> }> = [];

	// First pass: theme values, @property initial values, the app's palette, the base layer, and which variables states declare.
	const collect = (nodes: Node[], layer: string | null) => {
		for (const node of nodes) {
			if (node.type === 'Atrule') {
				if (node.name === 'property') {
					const value = node.block ? declarations(node.block).find((d) => d.property === 'initial-value')?.value : undefined;
					if (value !== undefined) initial[node.prelude.trim().slice(2)] = value;
				} else collect(children(node), node.name === 'layer' ? node.prelude.trim() : layer);
				continue;
			}
			if (node.type !== 'Rule') continue;
			const decls = declarations(node.block);
			if (is_root(node.prelude)) {
				for (const d of decls) {
					if (!d.property.startsWith('--')) continue;
					if (layer === 'theme') theme.set(d.property.slice(2), d.value);
					else app[d.property.slice(2)] = d.value;
				}
			} else if (layer === 'utilities') {
				for (const complex of node.prelude.children) {
					const pseudo = simple_selector(complex)?.[1];
					if (pseudo) for (const d of decls) if (d.property.startsWith('--')) state_vars[pseudo].add(d.property.slice(2));
				}
			} else if (is_universal(node.prelude)) {
				for (const d of decls) base[d.property] = d.value;
			} else if (is_tag(node.prelude, 'html') || is_tag(node.prelude, 'body')) {
				for (const d of decls) root_decls[d.property] = d.value;
			} else {
				// A lone class declaring only variables, such as `.dark`, works as it does in a browser: on the element that has it.
				const selector = only(node.prelude);
				const vars = Object.fromEntries(decls.filter((d) => d.property.startsWith('--')).map((d) => [d.property.slice(2), d.value]));
				if (selector?.type === 'ClassSelector' && Object.keys(vars).length === decls.length && decls.length > 0)
					element_rules.push({ selector: unescape(selector.name), vars });
			}
		}
	};
	collect(ast.children as Node[], null);

	// GPUI reads a unitless line-height as pixels, so each `--text-*--line-height` ratio becomes pixels of its own size.
	for (const [name, value] of theme) {
		const size = /^text-(.+)--line-height$/.exec(name) && theme.get(name.replace(/--line-height$/, ''));
		const ratio = evaluate_math(value);
		if (size && /^[\d.]+$/.test(ratio)) theme.set(name, `${+(parseFloat(ratio) * px(evaluate_math(size))).toFixed(2)}px`);
	}

	const sheet: TailwindSheet = { rules: {}, root: [], root_style: '', dropped: [], approximated: {} };
	const dropped = new Set<string>();
	const markers = new Set<string>();
	/** Where a dropped utility sat in Tailwind's order, for an approximation to take its place. */
	const dropped_at = new Map<string, number>();
	let order = 0;
	const add = (name: string, rule: Omit<ClassRule, 'classes' | 'tag'>) =>
		(sheet.rules[name] ??= []).push({ classes: [name], tag: null, ...rule } as ClassRule);

	const inline = (value: string, local: Vars = theme, rename?: (name: string) => string | null) => {
		const out = substitute(value, local, rename);
		return out === null ? null : evaluate_math(out);
	};
	const base_value = (property: string) => (base[property] === undefined ? null : inline(base[property]));

	const emit = (rule: AST.CSS.Rule, media: string[]) => {
		const decls = declarations(rule.block);
		for (const complex of rule.prelude.children) {
			const selector = simple_selector(complex);
			const name = selector?.[0] ?? first_class(complex);
			if (selector === null) {
				if (name !== null) {
					dropped.add(unescape(name));
					if (!dropped_at.has(unescape(name))) dropped_at.set(unescape(name), order);
				}
				continue;
			}
			const [, pseudo, ancestor] = selector;
			if (ancestor !== null) markers.add(ancestor);
			const gate = ancestor === null ? '' : `var(--${marker(ancestor)})`;
			const approx = (why: string) => (sheet.approximated[name!] = why);
			// In a state, the variables states declare read their state's copy first.
			const rename = pseudo ? (v: string) => (state_vars[pseudo].has(v) ? `${v}-${pseudo}` : null) : undefined;

			const vars: Record<string, string> = {};
			const lowered: Array<[string, string]> = [];
			for (const d of decls) {
				const value = inline(d.value, theme, rename);
				if (value === null) continue;
				if (d.property.startsWith('--')) {
					const key = d.property.slice(2);
					// A unitless leading would reach a text utility's line-height as pixels.
					if (key === 'tw-leading' && /^[\d.]+$/.test(value)) continue;
					vars[pseudo ? `${key}-${pseudo}` : key] = value;
				} else lowered.push(...lower(d.property, value, approx).map(([p, v]): [string, string] => [p, gate + v]));
			}
			// `hidden sm:inline` and `md:flex` show what `hidden` hid, even with a display GPUI lacks (`inline`, `block`).
			const shows = (media.length > 0 || pseudo !== null || ancestor !== null) && decls.some((d) => d.property === 'display' && d.value.trim() !== 'none');
			if (shows) lowered.unshift(['visibility', `${gate}visible`], ['position', `${gate}relative`]);
			// GPUI has no transforms. A drawer hides by translating itself a whole width away (`-translate-x-full`) and
			// comes back at 0 (`md:translate-x-0`), so those two read as hidden and shown; other translates are dropped.
			if (decls.some((d) => d.property === 'translate' || d.property === 'transform')) {
				const shift = decls.find((d) => /^--tw-translate-[xy]$/.test(d.property))?.value.trim();
				if (shift && /^-?100%$/.test(shift)) {
					lowered.push(['visibility', `${gate}hidden`]);
					approx('GPUI has no transforms, so a translate by the whole size hides it, as a drawer does');
				} else if (shift && /^0(?:px)?$/.test(shift)) lowered.push(['visibility', `${gate}visible`]);
			}
			if (lowered.length === 0 && Object.keys(vars).length === 0) {
				dropped.add(name!);
				continue;
			}
			const at = { ...(media.length > 0 && { media }) };
			for (const [property, needed_by] of BASE_DEFAULTS) {
				const fallback = base_value(property);
				if (fallback !== null && lowered.some(([p, v]) => needed_by.test(`${p}:${v}`)))
					for (const [p, v] of lower(property, fallback, () => {})) add(name!, { pseudo: null, css: `${p}: ${v}`, order: -1, ...at });
			}
			// A state's variables have to be declared on the element itself, under their state's name.
			if (pseudo && Object.keys(vars).length > 0) add(name!, { pseudo: null, css: '', vars, order: order++, ...at });
			if (lowered.length > 0 || !pseudo)
				add(name!, {
					pseudo,
					css: lowered.map(([p, v]) => `${p}: ${v}`).join('; '),
					...(!pseudo && Object.keys(vars).length > 0 && { vars }),
					order: order++,
					...at
				});
		}
	};

	const walk = (nodes: Node[], media: string[], layer: string | null) => {
		for (const node of nodes) {
			if (node.type === 'Rule') {
				if (layer === 'utilities') emit(node, media);
			} else if (node.type === 'Atrule') {
				if (node.name === 'layer') walk(children(node), media, node.prelude.trim());
				else if (node.name === 'supports') walk(children(node), media, layer);
				else if (node.name === 'media') {
					const prelude = media_prelude(node.prelude);
					if (prelude === 'always') walk(children(node), media, layer);
					else if (prelude !== null) walk(children(node), [...media, prelude], layer);
					else if (layer === 'utilities')
						for (const rule of children(node)) {
							const name = rule.type === 'Rule' ? first_class(rule.prelude) : null;
							if (name !== null) dropped.add(unescape(name));
						}
				}
			}
		}
	};
	walk(ast.children as Node[], [], null);

	// `space-x-*`/`space-y-*` select the children, which GPUI can't; on a flex container a gap is the same spacing.
	for (const name of [...dropped]) {
		const m = /^space-([xy])-(.+)$/.exec(name);
		if (!m) continue;
		const arbitrary = /^\[(.+)\]$/.exec(m[2])?.[1].replace(/_/g, ' ');
		const step = m[2] === 'px' ? '1px' : /^\d+(?:\.\d+)?$/.test(m[2]) ? `calc(var(--spacing) * ${m[2]})` : arbitrary;
		const gap = step === undefined ? null : inline(step);
		if (gap === null || !/^[\d.]+px$/.test(gap)) continue;
		const vertical = m[1] === 'y';
		// A block container becomes a flex column for its gap to apply, ranked before every utility so an explicit `grid` or `flex` wins.
		if (vertical) add(name, { pseudo: null, css: 'display: flex; flex-direction: column', order: -1 });
		add(name, { pseudo: null, css: `${vertical ? 'row-gap' : 'column-gap'}: ${gap}`, order: (dropped_at.get(name) ?? order) - 0.5 });
		sheet.approximated[name] = `a ${vertical ? 'flex column with a row-gap' : 'column-gap'}, since GPUI can't select the children`;
		dropped.delete(name);
	}

	// A rule that only declares variables nobody paints with (`translate-x-1` sets `--tw-translate-x` for a `translate` GPUI lacks) is dropped.
	const painted = Object.values(sheet.rules)
		.flat()
		.map((rule) => `${rule.css} ${Object.values(rule.vars ?? {}).join(' ')}`)
		.join(' ');
	for (const [name, rules] of Object.entries(sheet.rules)) {
		const reads = (v: string) => painted.includes(`--${v.replace(/-(?:hover|active|focusVisible)$/, '')}`) || painted.includes(`--${v},`) || painted.includes(`--${v})`);
		if (rules.every((rule) => rule.css === '' && Object.keys(rule.vars ?? {}).every((v) => !reads(v)))) {
			delete sheet.rules[name];
			dropped.add(name);
		}
	}

	for (const { selector, vars } of element_rules) {
		const resolved = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, inline(v, new Map()) ?? v]));
		add(selector, { pseudo: null, css: '', vars: resolved, order: -2 });
	}
	for (const ancestor of markers) add(ancestor, { pseudo: null, css: '', vars: { [marker(ancestor)]: '' }, order: -2 });

	sheet.root.push({ vars: { ...initial, ...Object.fromEntries(Object.entries(app).map(([k, v]) => [k, inline(v) ?? v])) } });
	sheet.root_style = Object.entries(root_decls)
		.flatMap(([p, v]) => {
			const value = inline(v);
			if (value === null) return [];
			// The root's `line-height: 1.5` is a ratio of the 16px default.
			if (p === 'line-height' && /^[\d.]+$/.test(value)) return [[p, `${parseFloat(value) * 16}px`]];
			return lower(p, value, () => {});
		})
		.filter(([p]) => !/^(?:min-|max-)?(?:width|height)$/.test(p))
		.map(([p, v]) => `${p}: ${v}`)
		.join('; ');
	sheet.dropped = [...dropped].filter((name) => !sheet.rules[name]).sort();
	return sheet;
}

export interface TailwindOptions {
	/** Directories to scan for class names, beside the `@source`s the stylesheet names. Defaults to the stylesheet's own directory. */
	sources?: string[];
}

/** Compiles `entry`, a stylesheet with `@import 'tailwindcss'`, against the class names found in `sources`. */
export async function build_tailwind(entry: string, { sources = [dirname(resolve(entry))] }: TailwindOptions = {}): Promise<TailwindSheet> {
	const path = resolve(entry);
	const compiler = await compile(await readFile(path, 'utf8'), { base: dirname(path), onDependency: () => {} });
	const scanner = new Scanner({
		sources: [...sources.map((base) => ({ base: resolve(base), pattern: '**/*', negated: false })), ...compiler.sources]
	});
	return flatten(compiler.build(scanner.scan()));
}

/** Registers a sheet with the renderer: its rules as a global sheet, its variables as a `:root` rule. */
export function use_tailwind(sheet: TailwindSheet) {
	for (const [name, rules] of Object.entries(sheet.rules)) define_styles(name, rules);
	define_root_vars('gpuix-svelte/tailwind', sheet.root);
}

/**
 * `render()`'s `rootStyle` for the colours and font the stylesheet gives `html` and `body`. A `rootStyle`
 * replaces the root's own style, so this keeps the root filling the window as it does without one.
 * Call it after `use_tailwind()`, which declares the variables it reads.
 */
export function root_style(sheet: TailwindSheet): GpuiStyle {
	return { display: 'flex', width: '100%', height: '100%', position: 'relative', ...parse_css_text(sheet.root_style) };
}

/** Builds and registers the sheet in one call, before `render()`. */
export async function tailwind(entry: string, options?: TailwindOptions): Promise<TailwindSheet> {
	const sheet = await build_tailwind(entry, options);
	use_tailwind(sheet);
	return sheet;
}
