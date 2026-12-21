/**
 * Tailwind CSS v4 for a GPUI window. Tailwind compiles the stylesheet as it would for a browser, then
 * every utility becomes a one-class rule in a global sheet: GPUI matches a class, a `:hover`,
 * `:active` or `:focus-visible` state and a window-size `@media`, so that is the shape each rule is
 * flattened into. Theme values are inlined; the app's palette and Tailwind's own composition
 * variables (`--tw-shadow`, `--tw-ring-color`, the gradient stops) stay variables, which the
 * renderer resolves per element as a browser would. Everything GPUI can't match is reported.
 *
 * Needs `tailwindcss`, `@tailwindcss/node`, `@tailwindcss/oxide` and `lightningcss` installed beside gpuix-svelte.
 */

import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { compile } from '@tailwindcss/node';
import { Scanner } from '@tailwindcss/oxide';
import { Features, transform } from 'lightningcss';
import { parseCss, type AST } from 'svelte/compiler';
import { evaluate_math, split_top } from './css-values.ts';
import { media_constant, parse_media_query } from './media.ts';
import { IMPORTANT, supports_declaration } from './style.ts';
import { root_style, use_tailwind } from './tailwind-web.ts';
import type { ClassRule, Pseudo, RootRule } from './types.ts';

export { root_style, use_tailwind };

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
/** A utility's main rule: its rank in Tailwind's order and what it applies under. */
type Placed = { name: string; rank: number; pseudo: Pseudo; gate: string; at: { media?: string[] } };

/** `focus` reads as `focus-visible`: GPUI tells the renderer of keyboard focus only. */
const PSEUDOS: Record<string, State> = {
	hover: 'hover',
	active: 'active',
	focus: 'focusVisible',
	'focus-visible': 'focusVisible'
};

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
	'border-inline-start-width': 'border-left-width',
	'border-inline-end-width': 'border-right-width',
	'border-inline-start-style': 'border-style',
	'border-inline-end-style': 'border-style',
	'border-top-style': 'border-style',
	'border-right-style': 'border-style',
	'border-bottom-style': 'border-style',
	'border-left-style': 'border-style',
	'border-inline-style': 'border-style',
	'border-block-style': 'border-style',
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
/** What Tailwind leaves at `currentColor` when the base layer names no colour; not `outline-color`, since GPUI has no `outline-style: none` to take an outline away again. */
const CURRENT_COLOR = new Set(['border-color']);
const BASE_DEFAULTS: Array<[property: string, needed_by: RegExp]> = [
	['border-color', /^border(?:-(?:top|right|bottom|left))?-width:/],
	['outline-color', /^outline-width:/],
	['scrollbar-color', SCROLLS],
	['scrollbar-width', SCROLLS]
];

/** The argument list of the call whose `(` is at `open`, and the index just past its `)`, or `[-1]` end when unclosed. */
function args_at(value: string, open: number): [string, number] {
	let depth = 0;
	for (let i = open; i < value.length; i++) {
		if (value[i] === '(') depth++;
		else if (value[i] === ')' && --depth === 0) return [value.slice(open + 1, i), i + 1];
	}
	return [value.slice(open + 1), -1];
}

/**
 * Inlines `var()`s that `inline` names, recursively, and keeps every other one as written (with a
 * `rename` applied). Null when an inlined one has no value and no fallback.
 */
function substitute(value: string, inline: Vars, wrap: (name: string, own: string) => string = (_, own) => own, depth = 0): string | null {
	if (depth > 20) return null;
	let out = '';
	let at = 0;
	for (let i = value.indexOf('var(', at); i !== -1; i = value.indexOf('var(', at)) {
		const [args, end] = args_at(value, i + 3);
		if (end === -1) break;
		const comma = args.indexOf(',');
		const key = (comma === -1 ? args : args.slice(0, comma)).trim().replace(/^--/, '');
		const fallback = comma === -1 ? null : args.slice(comma + 1);
		out += value.slice(at, i);
		at = end;
		const raw = inline.get(key);
		if (raw === undefined) {
			const tail = fallback === null ? '' : `,${substitute(fallback, inline, wrap, depth + 1) ?? fallback}`;
			const own = `var(--${key}${tail})`;
			out += wrap(key, own);
			continue;
		}
		const resolved = substitute(raw.trim(), inline, wrap, depth + 1);
		if (resolved === null) return null;
		out += resolved;
	}
	return out + value.slice(at);
}

const px = (value: string) => (/rem$/.test(value) ? parseFloat(value) * 16 : parseFloat(value));
const is_flex_basis = (token: string) => token === 'auto' || token === 'content' || /%|px$|rem$|em$|ch$|vw$|vh$/.test(token);

/** `flex: 1`, `flex: auto`, `flex: none`, `flex: 0 auto`, `flex: 10px` and `flex: <grow> <shrink> <basis>`. */
function expand_flex(value: string): Array<[string, string]> {
	if (value === 'none') return [['flex-grow', '0'], ['flex-shrink', '0'], ['flex-basis', 'auto']];
	if (value === 'auto') return [['flex-grow', '1'], ['flex-shrink', '1'], ['flex-basis', 'auto']];
	const parts = split_top(value, ' ');
	let grow = '1';
	let shrink = '1';
	let basis = '0';
	if (parts.length === 1) {
		if (is_flex_basis(parts[0]) || /^calc\(/.test(parts[0])) basis = parts[0];
		else grow = parts[0];
	} else if (parts.length === 2) {
		grow = parts[0];
		if (is_flex_basis(parts[1]) || /^calc\(/.test(parts[1])) basis = parts[1];
		else shrink = parts[1];
	} else {
		[grow, shrink, basis] = parts;
	}
	const out: Array<[string, string]> = [];
	if (/^[\d.]+$/.test(grow)) out.push(['flex-grow', grow]);
	if (/^[\d.]+$/.test(shrink)) out.push(['flex-shrink', shrink]);
	if (basis === '0%') out.push(['flex-basis', '0']);
	else if (basis === 'auto' || basis === 'content') out.push(['flex-basis', 'auto']);
	else if (!/%/.test(basis)) out.push(['flex-basis', basis]);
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
	value = KEYWORD_ALIASES[property]?.[value] ?? value;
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
	if (/(?<![\w.])(?:\d+\.?\d*|\.\d+)(?:em|vh|vw|dvh|dvw|svh|svw|lvh|lvw|vmin|vmax|vi|vb|ch|ex|cqw|cqh)\b/.test(value)) return [];
	if (/\b(?:inherit|initial|unset|revert)\b/.test(value)) return [];
	// GPUI reads a unitless line-height as pixels, a `var()` fallback's too; one that came from a ratio has no font size here to scale by.
	if (property === 'line-height' && /^(?:var\(--[\w-]+,\s*)*[\d.]+\)*$/.test(value)) return [];
	return supports_declaration(property, value) ? [[property, value]] : [];
}

/** `.a\:b` to `a:b`, and CSS's hex escapes. */
const unescape = (name: string) =>
	name.replace(/\\([0-9a-f]{1,6}\s?|.)/gi, (_, c: string) => (/^[0-9a-f]{2,6}\s?$/i.test(c) ? String.fromCodePoint(parseInt(c, 16)) : c));

function is_star_descendant(complex: AST.CSS.ComplexSelector): string | null {
	const [outer, inner, ...rest] = complex.children;
	const [k, ...more] = outer?.selectors ?? [];
	const star = inner?.selectors[0];
	if (rest.length > 0 || more.length > 0 || k?.type !== 'ClassSelector' || inner?.combinator?.name !== ' ' || star?.type !== 'TypeSelector' || star.name !== '*') return null;
	return unescape(k.name);
}

/** `.k *` in `:is(.k *)`, or `.k, .k *` in Tailwind's documented `:where(.dark, .dark *)`, as `k`. */
function ancestor_class(selector: AST.CSS.SimpleSelector): string | null {
	if (selector.type !== 'PseudoClassSelector' || (selector.name !== 'is' && selector.name !== 'where') || !selector.args) return null;
	const list = selector.args.children;
	if (list.length === 1) return is_star_descendant(list[0]);
	if (list.length === 2) {
		const [a, b] = list;
		const self = a.children.length === 1 && a.children[0].selectors.length === 1 && a.children[0].selectors[0].type === 'ClassSelector'
			? unescape(a.children[0].selectors[0].name)
			: null;
		const desc = is_star_descendant(b);
		return self !== null && self === desc ? self : null;
	}
	return null;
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

const has = (prelude: AST.CSS.SelectorList, test: (s: AST.CSS.SimpleSelector) => boolean) =>
	prelude.children.some((c) => c.children.length === 1 && c.children[0].selectors.length === 1 && test(c.children[0].selectors[0]));
const is_root = (prelude: AST.CSS.SelectorList) => has(prelude, (s) => s.type === 'PseudoClassSelector' && s.name === 'root');
const is_universal = (prelude: AST.CSS.SelectorList) => has(prelude, (s) => s.type === 'TypeSelector' && s.name === '*');
const is_tag = (prelude: AST.CSS.SelectorList, tag: string) => has(prelude, (s) => s.type === 'TypeSelector' && s.name === tag);

/**
 * Media a window can answer: its size and orientation. A desktop always hovers with a fine pointer, so each
 * alternative of a comma list that asks for one holds and one that asks for neither never does. Null for a
 * query that can't or never holds (`print`), which drops what it wraps.
 */
function media_prelude(prelude: string): string | null | 'always' {
	const alternatives: string[] = [];
	for (const alternative of split_top(prelude, ',')) {
		if (/\(\s*(?:any-)?hover\s*:\s*none\s*\)|\(\s*(?:any-)?pointer\s*:\s*(?:coarse|none)\s*\)/.test(alternative)) continue;
		const rest = alternative
			.replace(/\(\s*(?:any-)?hover\s*:\s*hover\s*\)|\(\s*(?:any-)?pointer\s*:\s*fine\s*\)/g, '')
			.replace(/^\s*and\s+|\s+and\s*$|\band\s+(?=and\b)/g, '')
			.trim();
		if (rest === '') return 'always';
		alternatives.push(rest);
	}
	const query = alternatives.join(', ');
	const list = alternatives.length === 0 ? null : parse_media_query(query);
	const constant = list === null ? false : media_constant(list);
	return constant === false ? null : constant === true ? 'always' : query;
}

const declarations = (block: AST.CSS.Block) => block.children.filter((c): c is AST.CSS.Declaration => c.type === 'Declaration');

/** Turns Tailwind's compiled CSS into a sheet. */
export function flatten(css: string): TailwindSheet {
	const ast = parseCss(transform({ filename: 'tailwind.css', code: Buffer.from(css), include: Features.Nesting }).code.toString());
	const children = (node: AST.CSS.Atrule) => (node.block?.children ?? []) as Node[];

	const theme: Vars = new Map();
	const initial: Record<string, string> = {};
	const app: Record<string, string> = {};
	const app_important: Record<string, string> = {};
	const base: Record<string, string> = {};
	const root_decls: Record<string, string> = {};
	/** Variables a state or ancestor rule declares, so GPUI never applies them unconditionally or drops sibling state reads. */
	const state_vars: Record<State, Set<string>> = { hover: new Set(), active: new Set(), focusVisible: new Set() };
	const ancestor_vars = new Map<string, Set<string>>();
	const state_ancestor_vars: Record<State, Map<string, Set<string>>> = { hover: new Map(), active: new Map(), focusVisible: new Map() };
	const element_rules: Array<{ selector: string; vars: Record<string, string> }> = [];
	/** `:root` variables under a media query a window can answer, each set its own `RootRule`. */
	const media_roots: Array<{ media: string[]; vars: Record<string, string>; important: Record<string, string> }> = [];
	const add_scoped_var = (map: Map<string, Set<string>>, scope: string, name: string) => {
		let set = map.get(scope);
		if (!set) map.set(scope, (set = new Set()));
		set.add(name);
	};

	// First pass: theme values, @property initial values, the app's palette, the base layer, and which variables states/ancestors declare.
	const collect = (nodes: Node[], layer: string | null, media: string[] = []) => {
		for (const node of nodes) {
			if (node.type === 'Atrule') {
				if (node.name === 'property') {
					const decls = node.block ? declarations(node.block) : [];
					const value = decls.find((d) => d.property === 'initial-value')?.value;
					const syntax = decls.find((d) => d.property === 'syntax')?.value ?? '';
					// lightningcss prints a registered length's `0px` as `0`, which `calc(2px + var(--tw-ring-offset-width))` can't add to.
					if (value !== undefined) initial[node.prelude.trim().slice(2)] = value.trim() === '0' && syntax.includes('<length') ? '0px' : value;
				} else if (node.name === 'layer') {
					collect(children(node), layer === 'utilities' ? layer : node.prelude.trim(), media);
				} else if (node.name === 'supports') {
					collect(children(node), layer, media);
				} else if (node.name === 'media') {
					const prelude = media_prelude(node.prelude);
					if (prelude === 'always') collect(children(node), layer, media);
					else if (prelude !== null) collect(children(node), layer, layer === 'utilities' ? media : [...media, prelude]);
				}
				continue;
			}
			if (node.type !== 'Rule') continue;
			const decls = declarations(node.block);
			if (is_root(node.prelude)) {
				if (layer === 'theme' && media.length > 0) continue;
				const into = media.length === 0 ? { vars: app, important: app_important } : { vars: {}, important: {} };
				if (media.length > 0) media_roots.push({ media, ...into });
				for (const d of decls) {
					if (!d.property.startsWith('--')) continue;
					const name = d.property.slice(2);
					if (layer === 'theme') theme.set(name, d.value);
					else if (IMPORTANT.test(d.value)) into.important[name] = d.value.replace(IMPORTANT, '');
					else into.vars[name] = d.value;
				}
			} else if (layer === 'utilities') {
				for (const complex of node.prelude.children) {
					const parsed = simple_selector(complex);
					if (!parsed) continue;
					const [, pseudo, ancestor] = parsed;
					for (const d of decls) {
						if (!d.property.startsWith('--')) continue;
						const key = d.property.slice(2);
						if (pseudo && ancestor) add_scoped_var(state_ancestor_vars[pseudo], ancestor, key);
						else if (pseudo) state_vars[pseudo].add(key);
						else if (ancestor) add_scoped_var(ancestor_vars, ancestor, key);
					}
				}
			} else if (media.length > 0) {
				continue;
			} else if (is_universal(node.prelude)) {
				for (const d of decls) base[d.property] = d.value;
			} else if (is_tag(node.prelude, 'html') || is_tag(node.prelude, 'body')) {
				for (const d of decls) root_decls[d.property] = d.value;
			} else {
				// A class's variables, such as `.dark`'s palette, hold on the element that has it, as in a browser; its other declarations are not followed.
				const vars = Object.fromEntries(decls.filter((d) => d.property.startsWith('--')).map((d) => [d.property.slice(2), d.value.replace(IMPORTANT, '')]));
				if (Object.keys(vars).length === 0) continue;
				for (const complex of node.prelude.children) {
					const [compound, ...rest] = complex.children;
					const [selector, ...more] = compound?.selectors ?? [];
					if (rest.length === 0 && more.length === 0 && selector?.type === 'ClassSelector') element_rules.push({ selector: unescape(selector.name), vars });
				}
			}
		}
	};
	collect(ast.children as Node[], null);

	// GPUI reads a unitless line-height as pixels, so each `--text-*--line-height` ratio becomes pixels of its own size.
	// A size that is no fixed length (`2em`, a `clamp()` over `vw`) leaves the ratio for `lower` to drop.
	for (const [name, value] of theme) {
		const size = /^text-(.+)--line-height$/.exec(name) && theme.get(name.replace(/--line-height$/, ''));
		if (!size) continue;
		const ratio = evaluate_math(value);
		const length = evaluate_math(substitute(size, theme) ?? size);
		if (/^[\d.]+$/.test(ratio) && /^[\d.]+(?:px|rem)$/i.test(length)) theme.set(name, `${+(parseFloat(ratio) * px(length)).toFixed(2)}px`);
	}

	// A theme variable that a `:root` or class rule declares again stays a variable, or the utilities reading it never see that.
	const redeclared: Record<string, string> = {};
	const declared_again = [app, app_important, ...media_roots.flatMap((root) => [root.vars, root.important]), ...element_rules.map((rule) => rule.vars)];
	for (const name of declared_again.flatMap((vars) => Object.keys(vars))) {
		const value = theme.get(name);
		if (value === undefined) continue;
		redeclared[name] = value;
		theme.delete(name);
	}

	// Plain records would take `constructor` or `toString`, both valid utility names, from Object.prototype.
	const sheet: TailwindSheet = { rules: Object.create(null), root: [], root_style: '', dropped: [], approximated: Object.create(null) };
	const dropped = new Set<string>();
	const markers = new Set<string>();
	/** Where a dropped utility sat in Tailwind's order, for an approximation to take its place. */
	const dropped_at = new Map<string, number>();
	const display_hides: Placed[] = [];
	const display_shows: Placed[] = [];
	const translate_hides: Placed[] = [];
	const translate_shows: Placed[] = [];
	/** Utilities that set a position or visibility themselves, which a restore must not overwrite. */
	const keepers: Array<Placed & { property: string; value: string }> = [];
	let order = 0;
	const add = (name: string, rule: Omit<ClassRule, 'classes' | 'tag'>) =>
		(sheet.rules[name] ??= []).push({ classes: [name], tag: null, ...rule } as ClassRule);

	const inline = (value: string, local: Vars = theme, wrap?: (name: string, own: string) => string) => {
		const out = substitute(value, local, wrap);
		return out === null ? null : evaluate_math(out);
	};
	const base_value = (property: string) => (base[property] === undefined ? null : inline(base[property]));
	const current_color = () => (root_decls.color === undefined ? null : inline(root_decls.color)) ?? '#000000';
	const scope_suffix = (pseudo: Pseudo, ancestor: string | null) => {
		const anc = ancestor === null ? null : `in-${ancestor.replace(/[^\w-]/g, '_')}`;
		if (pseudo && anc) return `${pseudo}-${anc}`;
		return pseudo ?? anc;
	};
	const make_wrap = (pseudo: Pseudo, ancestor: string | null, self_key?: string) => (v: string, own: string) => {
		if (v === self_key || v.startsWith('tw-in-')) return own;
		let expr = own;
		for (const [anc, names] of ancestor_vars) {
			if (names.has(v)) expr = `var(--${v}-in-${anc.replace(/[^\w-]/g, '_')}, ${expr})`;
		}
		if (pseudo) {
			if (state_vars[pseudo].has(v)) expr = `var(--${v}-${pseudo}, ${expr})`;
			for (const [anc, names] of state_ancestor_vars[pseudo]) {
				if (names.has(v)) expr = `var(--${v}-${pseudo}-in-${anc.replace(/[^\w-]/g, '_')}, ${expr})`;
			}
		}
		return expr;
	};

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
				order++;
				continue;
			}
			const [, pseudo, ancestor] = selector;
			if (ancestor !== null) markers.add(ancestor);
			const gate = ancestor === null ? '' : `var(--${marker(ancestor)})`;
			const approx = (why: string) => (sheet.approximated[name!] = why);
			const suffix = scope_suffix(pseudo, ancestor);
			const wrap = make_wrap(pseudo, ancestor);

			const vars: Record<string, string> = {};
			const lowered: Array<[string, string]> = [];
			for (const d of decls) {
				const rhs_wrap = d.property.startsWith('--') ? make_wrap(pseudo, ancestor, d.property.slice(2)) : wrap;
				const value = inline(d.value, theme, rhs_wrap);
				if (value === null) continue;
				if (d.property.startsWith('--')) {
					const key = d.property.slice(2);
					// A unitless leading would reach a text utility's line-height as pixels.
					if (key === 'tw-leading' && /^[\d.]+$/.test(value)) continue;
					vars[suffix ? `${key}-${suffix}` : key] = gate + value.replace(IMPORTANT, '');
				} else lowered.push(...lower(d.property, value, approx).map(([p, v]): [string, string] => [p, gate + v]));
			}
			const at = { ...(media.length > 0 && { media }) };
			// The rank the main rule gets below, after the variables-only rule a state utility adds first.
			const placed: Placed = { name: name!, rank: order + (pseudo && Object.keys(vars).length > 0 ? 1 : 0), pseudo, gate, at };
			const is_hide = decls.some((d) => d.property === 'display' && d.value.trim() === 'none');
			const shows = (media.length > 0 || pseudo !== null || ancestor !== null) && decls.some((d) => d.property === 'display' && d.value.trim() !== 'none');
			if (shows) display_shows.push(placed);
			let hides_by_translate = false;
			// GPUI has no transforms. A drawer hides by translating itself a whole width away (`-translate-x-full`) and
			// comes back at 0 (`md:translate-x-0`), so those two read as hidden and shown; other translates are dropped.
			if (decls.some((d) => d.property === 'translate' || d.property === 'transform')) {
				const shift = decls.find((d) => /^--tw-translate-[xy]$/.test(d.property))?.value.trim();
				if (shift && /^-?100%$/.test(shift)) {
					lowered.push(['visibility', `${gate}hidden`]);
					approx('GPUI has no transforms, so a translate by the whole size hides it, as a drawer does');
					translate_hides.push(placed);
					hides_by_translate = true;
				} else if (shift && /^0(?:px)?$/.test(shift)) translate_shows.push(placed);
			}
			// A utility whose own declarations all fail is dropped even if it declares variables, as `bg-radial` does for its stops.
			if (lowered.length === 0 && (Object.keys(vars).length === 0 || decls.some((d) => !d.property.startsWith('--')))) {
				dropped.add(name!);
				order++;
				continue;
			}
			if (is_hide) display_hides.push(placed);
			else if (!hides_by_translate)
				for (const [property, value] of lowered) if (property === 'position' || property === 'visibility') keepers.push({ ...placed, property, value });
			for (const [property, needed_by] of BASE_DEFAULTS) {
				const declared = base_value(property);
				const fallback = declared ?? (CURRENT_COLOR.has(property) ? current_color() : null);
				const needs = lowered.some(([p, v]) => {
					const own = gate && v.startsWith(gate) ? v.slice(gate.length) : v;
					return needed_by.test(`${p}:${own}`) && !/^0(?:px)?$/.test(own);
				});
				if (fallback === null || !needs) continue;
				if (declared === null) approx(`its \`${property}\` is \`currentColor\`, which GPUI can't follow, so it is the root's text colour`);
				// On the element outside any state, as `*` sets it, or `hover:border-2` would paint over a `border-red-500` on hover.
				for (const [p, v] of lower(property, fallback, () => {})) add(name!, { pseudo: null, css: `${p}: ${gate}${v}`, order: -1, ...at });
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

	const drop_subtree = (nodes: Node[]) => {
		for (const node of nodes) {
			if (node.type === 'Rule') {
				for (const complex of node.prelude.children) {
					const name = first_class(complex);
					if (name !== null) dropped.add(unescape(name));
				}
			} else if (node.type === 'Atrule') {
				drop_subtree(children(node));
			}
		}
	};

	const walk = (nodes: Node[], media: string[], layer: string | null) => {
		for (const node of nodes) {
			if (node.type === 'Rule') {
				if (layer === 'utilities') emit(node, media);
			} else if (node.type === 'Atrule') {
				if (node.name === 'layer') walk(children(node), media, layer === 'utilities' ? layer : node.prelude.trim());
				else if (node.name === 'supports') walk(children(node), media, layer);
				else if (node.name === 'media') {
					const prelude = media_prelude(node.prelude);
					if (prelude === 'always') walk(children(node), media, layer);
					else if (prelude !== null) walk(children(node), [...media, prelude], layer);
					else if (layer === 'utilities') drop_subtree(children(node));
				}
			}
		}
	};
	walk(ast.children as Node[], [], null);

	/**
	 * A show undoes what an earlier hide set, only beside that hide, so `fixed md:flex` stays untouched; ranked at the show,
	 * so a later hide (`sm:flex lg:hidden`) still wins where it applies. A position or visibility that another utility gave
	 * the element (`fixed`, `invisible`) is then put back over that reset by a rule naming all three classes.
	 */
	const restore = (shows: Placed[], hides: Placed[], reset: Array<[string, string]>) => {
		for (const show of shows) {
			for (const hide of hides) {
				if (hide.rank > show.rank) continue;
				const push = (classes: string[], css: string, media: string[], rank: number) =>
					(sheet.rules[show.name] ??= []).push({ classes, tag: null, pseudo: show.pseudo, css, order: rank, ...(media.length > 0 && { media }) } as ClassRule);
				push([hide.name, show.name], reset.map(([p, v]) => `${p}: ${show.gate}${v}`).join('; '), show.at.media ?? [], show.rank + 0.5);
				for (const keep of keepers) {
					if (keep.pseudo !== null || keep.rank > show.rank || !reset.some(([p]) => p === keep.property)) continue;
					const media = [...(show.at.media ?? []), ...(keep.at.media ?? [])];
					const gate = keep.value.startsWith(show.gate) ? '' : show.gate;
					push([hide.name, show.name, keep.name], `${keep.property}: ${gate}${keep.value}`, media, show.rank + 0.5 + (keep.rank + 1) / (order + 2) / 2);
				}
				dropped.delete(show.name);
			}
		}
	};
	restore(display_shows, display_hides, [['visibility', 'visible'], ['position', 'relative']]);
	restore(translate_shows, translate_hides, [['visibility', 'visible']]);

	// `space-x-*`/`space-y-*` select the children, which GPUI can't; on a flex container a gap is the same spacing.
	for (const name of [...dropped]) {
		const m = /^space-([xy])-(.+)$/.exec(name);
		if (!m) continue;
		const arbitrary = /^\[(.+)\]$/.exec(m[2])?.[1].replace(/_/g, ' ');
		const step = m[2] === 'px' ? '1px' : /^\d+(?:\.\d+)?$/.test(m[2]) ? `calc(var(--spacing) * ${m[2]})` : arbitrary;
		const raw_gap = step === undefined ? null : inline(step);
		const gap = raw_gap === null ? null : /^-?[\d.]+rem$/i.test(raw_gap) ? `${+px(raw_gap).toFixed(4)}px` : raw_gap;
		if (gap === null || !/^[\d.]+px$/.test(gap)) continue;
		const vertical = m[1] === 'y';
		// A block container becomes a flex column for its gap to apply, ranked before every utility so an explicit `grid` or `flex` wins.
		if (vertical) add(name, { pseudo: null, css: 'display: flex; flex-direction: column', order: -1 });
		add(name, { pseudo: null, css: `${vertical ? 'row-gap' : 'column-gap'}: ${gap}`, order: (dropped_at.get(name) ?? order) - 0.5 });
		sheet.approximated[name] = `a ${vertical ? 'flex column with a row-gap' : 'column-gap'}, since GPUI can't select the children`;
		dropped.delete(name);
	}

	// A rule that only declares variables no reachable CSS declaration reads (under the same state) is dropped.
	const var_refs = (text: string) => [...text.matchAll(/--([\w-]+)(?=[,)\s]|$)/g)].map((m) => m[1]);
	const var_defs = new Map<string, string[]>();
	for (const rules of Object.values(sheet.rules)) {
		for (const rule of rules) {
			for (const [k, v] of Object.entries(rule.vars ?? {})) {
				const list = var_defs.get(k) ?? [];
				list.push(v);
				var_defs.set(k, list);
			}
		}
	}
	const live_for = (pseudo: Pseudo) => {
		const live = new Set<string>();
		const queue: string[] = [];
		const push = (name: string) => {
			if (!live.has(name)) {
				live.add(name);
				queue.push(name);
			}
		};
		for (const rules of Object.values(sheet.rules)) {
			for (const rule of rules) {
				if (rule.pseudo !== pseudo || !rule.css) continue;
				for (const ref of var_refs(rule.css)) push(ref);
			}
		}
		while (queue.length > 0) {
			const name = queue.pop()!;
			for (const val of var_defs.get(name) ?? []) {
				for (const ref of var_refs(val)) push(ref);
			}
		}
		return live;
	};
	const live_by_pseudo = new Map<Pseudo, Set<string>>([
		[null, live_for(null)],
		['hover', live_for('hover')],
		['active', live_for('active')],
		['focusVisible', live_for('focusVisible')]
	]);
	const is_live_var = (v: string) => {
		for (const live of live_by_pseudo.values()) if (live.has(v)) return true;
		return false;
	};
	for (const [name, rules] of Object.entries(sheet.rules)) {
		if (rules.every((rule) => rule.css === '' && Object.keys(rule.vars ?? {}).every((v) => !is_live_var(v)))) {
			delete sheet.rules[name];
			dropped.add(name);
		}
	}

	for (const { selector, vars } of element_rules) {
		const resolved = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, inline(v, theme) ?? v]));
		add(selector, { pseudo: null, css: '', vars: resolved, order: -2 });
	}
	for (const ancestor of markers) add(ancestor, { pseudo: null, css: '', vars: { [marker(ancestor)]: '' }, order: -2 });

	const resolved = (vars: Record<string, string>) => Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, inline(v) ?? v]));
	sheet.root.push({
		// An ancestor variant's marker is unset outside its class on purpose, which `initial` says without a warning.
		vars: { ...initial, ...Object.fromEntries([...markers].map((ancestor) => [marker(ancestor), 'initial'])), ...resolved(redeclared), ...resolved(app) },
		...(Object.keys(app_important).length > 0 && { important: resolved(app_important) })
	});
	for (const { media, vars, important } of media_roots)
		sheet.root.push({ vars: resolved(vars), media, ...(Object.keys(important).length > 0 && { important: resolved(important) }) });
	sheet.root_style = Object.entries(root_decls)
		.flatMap(([p, v]) => {
			const value = inline(v);
			// `lower` drops the root's unitless line-height too, which is right here: every text inherits it, and as pixels
			// it would overlap any larger size, where GPUI's own default is a ratio.
			return value === null ? [] : lower(p, value, () => {});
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

/** Builds and registers the sheet in one call, before `render()`. */
export async function tailwind(entry: string, options?: TailwindOptions): Promise<TailwindSheet> {
	const sheet = await build_tailwind(entry, options);
	use_tailwind(sheet);
	return sheet;
}
