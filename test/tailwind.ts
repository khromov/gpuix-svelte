/**
 * gpuix-svelte/tailwind: Tailwind v4 compiles a stylesheet, and every utility has to arrive as the
 * one-class rule GPUI can match, in Tailwind's order, with the theme inlined and the palette and
 * Tailwind's composition variables left for the renderer. The last half mounts a component styled
 * only with utilities and reads back both resolved styles and painted pixels.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compile } from '@tailwindcss/node';
import { build_tailwind, flatten, root_style, use_tailwind, type TailwindSheet } from 'gpuix-svelte/tailwind';
import * as tailwind_web from '../src/tailwind-web.ts';
import * as tailwind_dom from '../src/tailwind-dom.ts';
import { decode_png } from '../src/app-bundle.ts';
import { hasTestGpuixRenderer } from '@gpuix/native';
import { build_style, type GpuiStyle } from 'gpuix-svelte';
import { flush_var_warnings } from '../src/style.ts';
import { check, finish } from 'gpuix-svelte/test';

const CSS = `@import 'tailwindcss';
@custom-variant dark (&:is(.dark *));
:root { --background: oklch(1 0 0); --foreground: oklch(0 0 0); --border: #eeeeee; --ring: #3366ff; --radius: 0.5rem; }
.dark { --background: oklch(0 0 0); --foreground: var(--color-neutral-50); }
@theme inline {
	--color-background: var(--background);
	--color-foreground: var(--foreground);
	--color-border: var(--border);
	--color-ring: var(--ring);
	--radius-lg: var(--radius);
	--radius-md: calc(var(--radius) * 0.8);
}
@media (prefers-color-scheme: dark) {
	:root { --background: #123456; }
}
@layer base {
	* { border-color: var(--color-border); }
	body { width: 100vw; height: 100vh; background-color: var(--color-background); color: var(--color-foreground); }
}
* { scrollbar-width: thin; scrollbar-color: var(--border) transparent; }`;

async function sheet(candidates: string[], css = CSS): Promise<TailwindSheet> {
	const compiler = await compile(css, { base: import.meta.dirname, onDependency: () => {} });
	return flatten(compiler.build(candidates));
}

/** What an element with these classes resolves to, through the renderer's own cascade. */
function style_of(s: TailwindSheet, classes: string, { dark = false, media = true }: { dark?: boolean; media?: boolean } = {}) {
	const names = classes.split(' ');
	const rules = names
		.flatMap((name) => s.rules[name] ?? [])
		.filter((rule) => rule.classes.every((c) => names.includes(c)) && (media || !rule.media))
		.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
	const vars: Record<string, string> = Object.assign({}, ...rules.map((rule) => rule.vars ?? {}));
	const root = { vars: new Map(Object.entries(s.root[0].vars)), parent: null };
	const dark_vars: Record<string, string> = Object.assign({}, ...(s.rules.dark ?? []).map((rule) => rule.vars ?? {}));
	const parent = dark ? { vars: new Map(Object.entries(dark_vars)), parent: root } : root;
	return build_style({}, rules, { vars: new Map(Object.entries(vars)), parent });
}

const s = await sheet([
	'p-4', 'px-2', 'mt-1.5', '-mt-2', 'size-8', 'gap-x-2', 'gap-2', 'gap-3', 'gap-4', 'flex', 'flex-col', 'flex-row',
	'text-sm', 'font-semibold', 'leading-tight', 'leading-6',
	'bg-background', 'bg-background/50', 'bg-white', 'bg-[#f4f4f4]', 'bg-neutral-500', 'text-foreground', 'bg-red-500',
	'rounded-lg', 'rounded-md', 'rounded-full', 'rounded-tl-[50%]',
	'flex-1', 'flex-initial', 'flex-[10px]', 'flex-[1_1_calc(100%-10px)]',
	'border', 'border-b', 'border-x', 'hover:border', 'dark:border',
	'truncate', 'w-1/2', 'w-[80px]', 'w-[120px]', 'h-[42px]', 'h-[48px]', 'h-screen', 'h-[.5vh]', 'w-[50dvw]',
	'grid-cols-3', 'opacity-50',
	'hover:bg-background', 'focus:bg-background', 'focus-visible:ring-2', 'focus-visible:ring-ring/50',
	'hover:from-red-500', 'shadow-sm', 'shadow-[0_6px_8px_#000000]', 'shadow-[inset_0_0_0_6px_#ff0000]',
	'ring-1', 'ring-2', 'ring-blue-500', 'dark:ring-red-500', 'shadow-red-500/0', 'shadow-transparent', 'ring-current/50',
	'md:flex', 'lg:fixed', 'lg:flex', 'fixed', 'invisible', 'hidden', 'overflow-y-auto', 'dark:overflow-y-auto',
	'space-y-2', 'space-y-4', 'gap-y-2',
	'bg-linear-to-r', 'from-background', 'to-foreground', 'from-[#ff0000]', 'to-[#0000ff]',
	'mx-auto', 'grid', 'static', 'sticky', 'sm:inline', '-translate-x-full', 'md:translate-x-0',
	'space-y-1.5', 'space-x-[3px]', 'space-x-[1rem]', 'dark:bg-red-500', 'group-hover:flex', 'data-[state=open]:flex',
	'transition', 'translate-x-1', 'dark', 'sm:flex', 'lg:hidden', 'inset-0', 'bg-none', 'md:bg-none', 'hover:bg-none',
	'flex-none', 'basis-auto', 'bg-radial', 'bg-conic', 'border-red-500', 'hover:border-2', 'border-0', 'border-s-2', 'print:hidden'
]);

// --- the sheet ---------------------------------------------------------------------------
check('spacing reaches GPUI in pixels', style_of(s, 'p-4'), { padding: 16 });
check('logical properties become sides', style_of(s, 'px-2'), { paddingLeft: 8, paddingRight: 8 });
check('fractions and negatives', [style_of(s, 'mt-1.5'), style_of(s, '-mt-2')], [{ marginTop: 6 }, { marginTop: -8 }]);
check('a font size brings a pixel line height', style_of(s, 'text-sm'), { fontSize: 14, lineHeight: 20 });
check('a unitless leading never reaches GPUI as pixels', style_of(s, 'text-sm leading-tight'), { fontSize: 14, lineHeight: 20 });
check('a spacing leading does', style_of(s, 'text-sm leading-6'), { fontSize: 14, lineHeight: 24 });
check('palette colours stay variables', s.rules['bg-background'][0].css, 'background-color: var(--background)');
check('and resolve from the root', style_of(s, 'bg-background'), { backgroundColor: 'oklch(100% 0 0)' });
check('a faded palette colour becomes relative colour syntax', style_of(s, 'bg-background/50').backgroundColor, 'oklab(from oklch(100% 0 0) l a b / calc(alpha * 0.5))');
check('theme colours are inlined', /^background-color: oklch\(/.test(String(s.rules['bg-red-500'][0].css)), true);
check('radii built from an app variable', [style_of(s, 'rounded-lg'), style_of(s, 'rounded-md')], [{ borderRadius: 8 }, { borderRadius: 6.4 }]);
check('rounded-full', style_of(s, 'rounded-full'), { borderRadius: 9999 });
check('flex shorthands handle 1, initial, basis length and calc', [style_of(s, 'flex-1'), style_of(s, 'flex-initial'), style_of(s, 'flex-[10px]'), style_of(s, 'flex-[1_1_calc(100%-10px)]'), s.rules['flex-[1_1_calc(100%-10px)]']?.[0].css], [
	{ flexGrow: 1, flexShrink: 1, flexBasis: 0 },
	{ flexGrow: 0, flexShrink: 1 },
	{ flexGrow: 1, flexShrink: 1, flexBasis: 10 },
	{ flexGrow: 1, flexShrink: 1 },
	'flex-grow: 1; flex-shrink: 1'
]);
check('border takes the base layer colour', style_of(s, 'border'), { borderColor: '#eee', borderStyle: 'solid', borderWidth: 1 });
check('border-x keeps border-style solid', style_of(s, 'border-x'), { borderColor: '#eee', borderStyle: 'solid', borderLeftWidth: 1, borderRightWidth: 1 });
check('a border default sits on the element outside any state, and a dark one stays scoped', [
	style_of(s, 'hover:border'),
	style_of(s, 'dark:border'),
	style_of(s, 'dark:border', { dark: true }),
	style_of(s, 'dark:overflow-y-auto', { dark: true }).scrollbarWidth
], [
	{ borderColor: '#eee', hover: { borderStyle: 'solid', borderWidth: 1 } },
	{},
	{ borderColor: '#eee', borderStyle: 'solid', borderWidth: 1 },
	8
]);
check('theme oklch() colours reach native as written', style_of(s, 'bg-neutral-500').backgroundColor, 'oklch(55.6% 0 none)');
check('so does one side', style_of(s, 'border-b').borderColor, '#eee');
check('truncate', style_of(s, 'truncate'), { textOverflow: 'ellipsis', whiteSpace: 'nowrap', overflow: 'hidden' });
check('sizes keep percent', [style_of(s, 'w-1/2'), style_of(s, 'h-[42px]'), style_of(s, 'h-screen')], [{ width: '50%' }, { height: 42 }, { height: '100%' }]);
check('a drawer translated away is hidden and restored only when paired', [
	style_of(s, '-translate-x-full'),
	style_of(s, '-translate-x-full md:translate-x-0'),
	style_of(s, 'invisible md:translate-x-0')
], [
	{ visibility: 'hidden' },
	{ visibility: 'visible' },
	{ visibility: 'hidden' }
]);
check('static and sticky are relative, so md:static undoes a fixed', [style_of(s, 'static'), style_of(s, 'sticky')], [{ position: 'relative' }, { position: 'relative' }]);
check('grid columns are a count', style_of(s, 'grid-cols-3'), { gridTemplateColumns: 3 });
check('opacity percent', style_of(s, 'opacity-50'), { opacity: 0.5 });
check('a scroll container gets the scrollbar the base layer asks for', style_of(s, 'overflow-y-auto'), {
	scrollbarColor: '#eee',
	scrollbarWidth: 8,
	overflowY: 'scroll'
});

check('hover becomes a native state', style_of(s, 'hover:bg-background'), { hover: { backgroundColor: 'oklch(100% 0 0)' } });
check('focus maps to focusVisible', style_of(s, 'focus:bg-background'), { focusVisible: { backgroundColor: 'oklch(100% 0 0)' } });
check('breakpoints become media', s.rules['md:flex'].at(-1)?.media, ['(width >= 48rem)']);
// Native paints the last shadow on top, so these lists run opposite to CSS's.
check('a shadow composes from Tailwind variables', style_of(s, 'shadow-sm').boxShadow, [
	{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: -1, color: '#0000001a' },
	{ offsetX: 0, offsetY: 1, blurRadius: 3, spreadRadius: 0, color: '#0000001a' }
]);
check('a focus ring takes its colour from a sibling state utility, beside the shadow', style_of(s, 'shadow-sm focus-visible:ring-2 focus-visible:ring-ring/50').focusVisible?.boxShadow, [
	{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: -1, color: '#0000001a' },
	{ offsetX: 0, offsetY: 1, blurRadius: 3, spreadRadius: 0, color: '#0000001a' },
	{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadRadius: 2, color: 'oklab(from #36f l a b / calc(alpha * 0.5))' }
]);
check('a gradient composes from direction and stops', style_of(s, 'bg-linear-to-r from-background to-foreground').background, {
	type: 'linear-gradient',
	angle: 90,
	stops: [
		{ color: 'oklch(100% 0 0)', position: 0 },
		{ color: 'oklch(0% 0 0)', position: 1 }
	],
	colorSpace: 'oklab'
});
check('later utilities win whatever the class order', [style_of(s, 'p-4 px-2'), style_of(s, 'px-2 p-4')], [
	{ padding: 16, paddingLeft: 8, paddingRight: 8 },
	{ padding: 16, paddingLeft: 8, paddingRight: 8 }
]);
check('.dark inlines theme variables', s.rules.dark[0].vars, { background: 'oklch(0% 0 0)', foreground: 'oklch(98.5% 0 none)' });
check('prefers-color-scheme media block does not overwrite light :root', s.root[0].vars.background, 'oklch(100% 0 0)');
check('hidden is invisible and out of the flow, and says why', [style_of(s, 'hidden'), 'hidden' in s.approximated], [{ visibility: 'hidden', position: 'absolute' }, true]);
check('a display under a breakpoint restores only hidden, leaving fixed and invisible intact', [
	style_of(s, 'hidden md:flex'),
	style_of(s, 'hidden sm:inline'),
	style_of(s, 'fixed md:flex'),
	style_of(s, 'hidden lg:fixed lg:flex'),
	style_of(s, 'invisible md:flex')
], [
	{ visibility: 'visible', position: 'relative', display: 'flex' },
	{ visibility: 'visible', position: 'relative' },
	{ position: 'fixed', display: 'flex' },
	{ visibility: 'visible', position: 'fixed', display: 'flex' },
	{ visibility: 'hidden', display: 'flex' }
]);
check('dark: ring variable never leaks outside .dark', [
	(style_of(s, 'ring-2 ring-blue-500 dark:ring-red-500').boxShadow as Array<unknown> | undefined)?.[0],
	(style_of(s, 'ring-2 ring-blue-500 dark:ring-red-500', { dark: true }).boxShadow as Array<unknown> | undefined)?.[0]
], [
	{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadRadius: 2, color: 'oklch(62.3% .214 259.815)' },
	{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadRadius: 2, color: 'oklch(63.7% .237 25.331)' }
]);
const ring = { offsetX: 0, offsetY: 0, blurRadius: 0, spreadRadius: 2, color: 'oklch(62.3% .214 259.815)' };
check('a shadow coloured away to nothing leaves the ring beside it', [
	style_of(s, 'shadow-sm shadow-red-500/0 ring-2 ring-blue-500').boxShadow,
	style_of(s, 'shadow-sm shadow-transparent ring-2 ring-blue-500').boxShadow
], [[ring], [ring]]);
check('a faded current-colour ring paints a faded black one', style_of(s, 'ring-2 ring-current/50').boxShadow, [
	{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadRadius: 2, color: 'oklab(from #000000 l a b / calc(alpha * 0.5))' }
]);
check('space-y becomes a gap', [style_of(s, 'space-y-2'), 'space-y-2' in s.approximated], [{ display: 'flex', flexDirection: 'column', rowGap: 8 }, true]);
check('competing space-y utilities rank in stylesheet order', [style_of(s, 'space-y-2 space-y-4'), style_of(s, 'space-y-4 space-y-2')], [
	{ display: 'flex', flexDirection: 'column', rowGap: 16 },
	{ display: 'flex', flexDirection: 'column', rowGap: 16 }
]);
check('an explicit display wins over the flex column', style_of(s, 'grid space-y-2'), { display: 'grid', flexDirection: 'column', rowGap: 8 });
check('from its own value, with no gap utility in the sources, including rem', [style_of(s, 'space-y-1.5'), style_of(s, 'space-x-[3px]'), style_of(s, 'space-x-[1rem]')], [{ display: 'flex', flexDirection: 'column', rowGap: 6 }, { columnGap: 3 }, { columnGap: 16 }]);
check("the html and body styles become the root style, dropping sizes, the line-height ratio and Tailwind's system font stack, all left to GPUI", s.root_style, 'background-color: var(--background); color: var(--foreground)');
check('dark: applies to descendants inside .dark only', [style_of(s, 'dark:bg-red-500'), style_of(s, 'dark:bg-red-500', { dark: true }).backgroundColor], [{}, 'oklch(63.7% .237 25.331)']);
const heard: string[] = [];
const warn_before = console.warn;
console.warn = (message) => heard.push(String(message));
try {
	style_of(s, 'dark:bg-red-500');
	const unset = build_style({ style: 'color: var(--g); background-color: var(--g, red)' }, [], { vars: new Map([['g', 'initial']]), parent: null });
	flush_var_warnings();
	const quiet = heard.length;
	build_style({ style: 'color: var(--never-declared)' });
	flush_var_warnings();
	check("a variable declared initial is unset for var() but declared, so dark:'s marker warns nothing outside .dark, while an undeclared one does", [s.root[0].vars['tw-in-dark'], unset, quiet, heard.length], ['initial', { backgroundColor: 'red' }, 0, 1]);
} finally {
	console.warn = warn_before;
}
const where_dark = await sheet(['dark', 'dark:bg-red-500'], `@import 'tailwindcss';\n@custom-variant dark (&:where(.dark, .dark *));`);
check('Tailwind documented :where(.dark, .dark *) variant works', [style_of(where_dark, 'dark:bg-red-500'), style_of(where_dark, 'dark:bg-red-500', { dark: true }).backgroundColor], [{}, 'oklch(63.7% .237 25.331)']);
check('what GPUI cannot match is reported', ['mx-auto', 'group-hover:flex', 'data-[state=open]:flex', 'transition', 'translate-x-1', 'hover:from-red-500', 'rounded-tl-[50%]', 'h-[.5vh]', 'w-[50dvw]'].every((name) => s.dropped.includes(name)), true);
check('and only that', s.dropped.includes('p-4') || s.dropped.includes('shadow-sm'), false);

const picked = (style: GpuiStyle) => [style.display, style.position, style.visibility];
check('a hide ranked after a show wins where both apply, and only the hide it follows is undone', [
	picked(style_of(s, 'sm:flex lg:hidden')),
	picked(style_of(s, 'hidden md:flex lg:hidden')),
	picked(style_of(s, 'hidden md:flex lg:hidden', { media: false }))
], [['flex', 'absolute', 'hidden'], ['flex', 'absolute', 'hidden'], [undefined, 'absolute', 'hidden']]);
check("a show puts back the element's own position and visibility, not defaults", [
	picked(style_of(s, 'fixed inset-0 hidden md:flex')),
	picked(style_of(s, 'invisible hidden md:flex')),
	picked(style_of(s, 'invisible -translate-x-full md:translate-x-0')),
	picked(style_of(s, 'hidden md:flex'))
], [['flex', 'fixed', 'visible'], ['flex', 'relative', 'hidden'], [undefined, undefined, 'hidden'], ['flex', 'relative', 'visible']]);
const gradient = style_of(s, 'bg-red-500 bg-linear-to-r from-background to-foreground', { media: false }).background;
check('bg-none takes a gradient from another utility away, in a variant or a state too, showing the colour', [
	style_of(s, 'bg-red-500 bg-linear-to-r from-background to-foreground md:bg-none'),
	style_of(s, 'bg-red-500 bg-linear-to-r from-background to-foreground hover:bg-none').hover,
	typeof gradient
], [{ backgroundColor: 'oklch(63.7% .237 25.331)' }, { backgroundColor: 'oklch(63.7% .237 25.331)' }, 'object']);

check('flex-none undoes an earlier basis, as basis-auto can now', [style_of(s, 'flex-1 flex-none'), s.dropped.includes('basis-auto')], [{ flexGrow: 0, flexShrink: 0 }, false]);
check('a gradient GPUI cannot paint is reported, though its stops are variables', [s.dropped.includes('bg-radial'), s.dropped.includes('bg-conic'), s.dropped.includes('bg-linear-to-r')], [true, true, false]);
check('a state border keeps the colour the element has, and a zero width asks for none', [
	style_of(s, 'border border-red-500 hover:border-2').hover,
	s.rules['border-0']?.map((rule) => rule.css)
], [{ borderStyle: 'solid', borderWidth: 2 }, ['border-style: var(--tw-border-style); border-width: 0']]);
check('a logical side width maps to its physical side, and print is reported', [style_of(s, 'border-s-2').borderLeftWidth, s.dropped.includes('border-s-2'), s.dropped.includes('print:hidden')], [2, false, true]);

const themed = await sheet(['bg-brand', 'bg-red-500', 'dark', 'night', 'border', 'constructor', 'text-hero', 'text-em', 'wide-or-touch', 'sub-cls', 'hidden', 'dark:fixed', 'dark:md:flex'], `@import 'tailwindcss';
@custom-variant dark (&:where(.dark, .dark *));
@theme { --color-brand: #ffffff; --base: 20px; --text-hero: var(--base); --text-hero--line-height: 1.5; --text-em: 2em; --text-em--line-height: 1.5; }
@utility constructor { color: red; }
:root { --color-red-500: #00ff00; --x: blue !important; }
@media (min-width: 768px) { :root { --wide: 1px; } }
@supports (color: red) { :root { --supported: 2px; } }
.dark { --color-brand: #000000; --y: red !important; color: #ffffff; }
.night, [data-theme='night'] { --color-brand: #111111; }
@layer utilities {
	@media (hover: none), (min-width: 768px) { .wide-or-touch { color: blue; } }
	@layer nested { .sub-cls { color: green; } }
}`);
check(':root variables under @media keep their query, and under @supports are read', [themed.root.find((root) => root.media)?.vars, themed.root[0].vars.supported], [{ wide: '1px' }, '2px']);
check('a class declares its variables beside other declarations, and each class of a selector list does', [style_of(themed, 'bg-brand', { dark: true }), themed.rules.night?.[0]?.vars], [{ backgroundColor: '#000' }, { 'color-brand': '#111' }]);
check("a theme size's line height is in pixels when the size is a length, and left out when it is not", [themed.rules['text-hero']?.[0]?.css, themed.dropped.includes('text-em')], ['font-size: 20px; line-height: var(--tw-leading, 30px)', true]);
check('a comma media list keeps the alternatives a window can answer, and a nested layer stays a utility', [themed.rules['wide-or-touch']?.[0]?.media, themed.rules['sub-cls']?.[0]?.css], [['(width >= 768px)'], 'color: green']);
check('a restore names an ancestor gate once', Object.values(themed.rules).flat().some((rule) => rule.css?.includes(')var(--tw-in-dark)')), false);
check('a theme variable a rule declares again stays a variable, so the rule reaches its utilities', [
	style_of(themed, 'bg-brand'),
	style_of(themed, 'bg-brand', { dark: true }),
	style_of(themed, 'bg-red-500')
], [{ backgroundColor: '#fff' }, { backgroundColor: '#000' }, { backgroundColor: '#0f0' }]);
check('!important leaves a variable for the important layer, never its value', [themed.root[0].important, themed.rules.dark?.find((rule) => rule.vars?.y)?.vars?.y], [{ x: 'blue' }, 'red']);
check("Tailwind's currentColor border takes the text colour, black here, and says so", [style_of(themed, 'border').borderColor, 'border' in themed.approximated], ['#000000', true]);
check('a utility may be named after an Object.prototype member', themed.rules['constructor' as string]?.[0]?.css, 'color: red');

// --- build_tailwind on the demo + target splits ------------------------------------------
const demo = await build_tailwind(fileURLToPath(new URL('../examples/tailwind/app.css', import.meta.url)));
check('examples/tailwind compiles with zero dropped utilities', [demo.dropped, 'bg-background' in demo.rules, 'shadow-lg' in demo.rules, 'bg-linear-to-br' in demo.rules], [[], true, true, true]);

use_tailwind(s);
check('root_style keeps fill defaults alongside stylesheet root declarations', root_style(s), {
	display: 'flex',
	width: '100%',
	height: '100%',
	position: 'relative',
	backgroundColor: 'oklch(100% 0 0)',
	color: 'oklch(0% 0 0)'
});

const web_empty = await tailwind_web.tailwind('ignored.css');
check('tailwind-web compiler functions return empty sheets and root_style keeps defaults', [
	web_empty,
	tailwind_web.flatten('.a { color: red }'),
	await tailwind_web.build_tailwind('ignored.css'),
	tailwind_web.root_style({ rules: {}, root: [], root_style: 'color: #123456', dropped: [], approximated: {} })
], [
	{ rules: {}, root: [], root_style: '', dropped: [], approximated: {} },
	{ rules: {}, root: [], root_style: '', dropped: [], approximated: {} },
	{ rules: {}, root: [], root_style: '', dropped: [], approximated: {} },
	{ display: 'flex', width: '100%', height: '100%', position: 'relative', color: '#123456' }
]);

const dom_empty = await tailwind_dom.tailwind('ignored.css');
tailwind_dom.use_tailwind(s);
check('tailwind-dom exports typed no-ops', [
	dom_empty,
	tailwind_dom.flatten('.a { color: red }'),
	await tailwind_dom.build_tailwind('ignored.css'),
	tailwind_dom.root_style(s)
], [
	{ rules: {}, root: [], root_style: '', dropped: [], approximated: {} },
	{ rules: {}, root: [], root_style: '', dropped: [], approximated: {} },
	{ rules: {}, root: [], root_style: '', dropped: [], approximated: {} },
	{}
]);

// --- registered with the renderer (Linux builds have no TestGpuixRenderer) ------------------
const mounted = hasTestGpuixRenderer();
if (mounted) {
	const { mount_headless, find_test_id, screenshot } = await import('gpuix-svelte/test');
	const Fixture = (await import('./Tailwind.svelte')).default;
	const { native } = mount_headless(Fixture, { width: 520, height: 320 });
	check('a mounted element resolves its utilities', find_test_id('card')?.style, {
		width: 80,
		height: 48,
		padding: 16,
		backgroundColor: 'oklch(100% 0 0)',
		borderRadius: 8
	});
	check('inside .dark the palette switches', find_test_id('dark-card')?.style?.backgroundColor, 'oklch(0% 0 0)');
	check('order ranks utilities regardless of class order in the renderer', [find_test_id('order-a')?.style, find_test_id('order-b')?.style], [
		{ padding: 16, paddingRight: 8, paddingLeft: 8 },
		{ padding: 16, paddingRight: 8, paddingLeft: 8 }
	]);
	check('a component scoped rule outranks Tailwind utilities', find_test_id('order-scoped')?.style?.paddingLeft, 33);
	check('inset shadow survives onto the mounted element', find_test_id('shadow-inset')?.style?.boxShadow, [
		{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadRadius: 6, color: 'red', inset: true }
	]);

	const dir = mkdtempSync(join(tmpdir(), 'gpuix-tailwind-shot-'));
	try {
		const path = join(dir, 'tailwind.png');
		screenshot(path);
		const png = decode_png(readFileSync(path));
		const scale = png.width / native.getWindowSize().width;
		const at = (x: number, y: number): [number, number, number, number] => {
			const px = Math.min(png.width - 1, Math.max(0, Math.round(x * scale)));
			const py = Math.min(png.height - 1, Math.max(0, Math.round(y * scale)));
			const i = (py * png.width + px) * 4;
			return [png.data[i], png.data[i + 1], png.data[i + 2], png.data[i + 3]];
		};
		const bounds = (id: string) => native.getElementBounds(find_test_id(id)!.id)!;
		const center = (b: { x: number; y: number; width: number; height: number }) => at(b.x + b.width / 2, b.y + b.height / 2);

		const card_px = center(bounds('card'));
		const dark_px = center(bounds('dark-card'));
		check('light card paints white and dark card paints black', [card_px[0] > 240 && card_px[1] > 240 && card_px[2] > 240, dark_px[0] < 15 && dark_px[1] < 15 && dark_px[2] < 15], [true, true]);

		const grad = bounds('grad-box');
		const grad_left = at(grad.x + 3, grad.y + grad.height / 2);
		const grad_right = at(grad.x + grad.width - 3, grad.y + grad.height / 2);
		// Channels against each other, not a level: DirectX paints an oklab gradient darker than Metal (203 against 242 of red, 5% in).
		check('linear-gradient paints red on the left and blue on the right', [grad_left[0] - grad_left[2] > 150, grad_right[2] - grad_right[0] > 150], [true, true]);

		const canvas = bounds('canvas');
		const outer = bounds('shadow-outer');
		const bg_ref = at(canvas.x + canvas.width - 8, outer.y + outer.height + 6);
		const shadow_px = at(outer.x + outer.width / 2, outer.y + outer.height + 4);
		check('outer box-shadow darkens pixels below the box', shadow_px[0] < bg_ref[0] - 20 && shadow_px[1] < bg_ref[1] - 20 && shadow_px[2] < bg_ref[2] - 20, true);

		const inset = bounds('shadow-inset');
		const inset_edge = at(inset.x + inset.width / 2, inset.y + 3);
		const inset_mid = center(inset);
		check('inset box-shadow paints red inside the edge while leaving the centre white', [inset_edge[0] > 200 && inset_edge[1] < 60 && inset_edge[2] < 60, inset_mid[0] > 240 && inset_mid[1] > 240 && inset_mid[2] > 240], [true, true]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
} else console.log('tailwind: no TestGpuixRenderer here, so the mounted checks are skipped');

finish('tailwind', mounted ? 78 : 69);
