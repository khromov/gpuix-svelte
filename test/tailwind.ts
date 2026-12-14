/**
 * gpuix-svelte/tailwind: Tailwind v4 compiles a stylesheet, and every utility has to arrive as the
 * one-class rule GPUI can match, in Tailwind's order, with the theme inlined and the palette and
 * Tailwind's composition variables left for the renderer. The last half mounts a component styled
 * only with utilities and reads back what each element resolved to.
 */

import { compile } from '@tailwindcss/node';
import { flatten, use_tailwind, type TailwindSheet } from 'gpuix-svelte/tailwind';
import { hasTestGpuixRenderer } from '@gpuix/native';
import { build_style } from 'gpuix-svelte';
import { check, finish } from 'gpuix-svelte/test';

const CSS = `@import 'tailwindcss';
@custom-variant dark (&:is(.dark *));
:root { --background: oklch(1 0 0); --foreground: oklch(0 0 0); --border: #eeeeee; --ring: #3366ff; --radius: 0.5rem; }
.dark { --background: oklch(0 0 0); --foreground: oklch(1 0 0); }
@theme inline {
	--color-background: var(--background);
	--color-foreground: var(--foreground);
	--color-border: var(--border);
	--color-ring: var(--ring);
	--radius-lg: var(--radius);
	--radius-md: calc(var(--radius) * 0.8);
}
@layer base {
	* { border-color: var(--color-border); }
	body { background-color: var(--color-background); color: var(--color-foreground); }
}
* { scrollbar-width: thin; scrollbar-color: var(--border) transparent; }`;

async function sheet(candidates: string[]): Promise<TailwindSheet> {
	const compiler = await compile(CSS, { base: import.meta.dirname, onDependency: () => {} });
	return flatten(compiler.build(candidates));
}

/** What an element with these classes resolves to, through the renderer's own cascade. */
function style_of(s: TailwindSheet, classes: string) {
	const names = classes.split(' ');
	const rules = names
		.flatMap((name) => s.rules[name] ?? [])
		.sort((a, b) => (a.order ?? Infinity) - (b.order ?? Infinity));
	const vars = Object.assign({}, ...rules.map((rule) => rule.vars ?? {}));
	return build_style({}, rules, { vars: new Map(Object.entries(vars)), parent: { vars: new Map(Object.entries(s.root[0].vars)), parent: null } });
}

const s = await sheet([
	'p-4', 'px-2', 'mt-1.5', '-mt-2', 'size-8', 'gap-x-2', 'text-sm', 'font-semibold', 'leading-tight', 'leading-6',
	'bg-background', 'bg-background/50', 'text-foreground', 'bg-red-500', 'rounded-lg', 'rounded-md', 'rounded-full',
	'flex-1', 'border', 'border-b', 'truncate', 'w-1/2', 'h-[42px]', 'h-screen', 'grid-cols-3', 'opacity-50',
	'hover:bg-background', 'focus-visible:ring-2', 'focus-visible:ring-ring/50', 'shadow-sm', 'ring-1', 'md:flex',
	'hidden', 'overflow-y-auto', 'space-y-2', 'gap-y-2', 'bg-linear-to-r', 'from-background', 'to-foreground',
	'mx-auto', 'grid', 'static', 'sticky', 'sm:inline', '-translate-x-full', 'md:translate-x-0', 'space-y-1.5', 'space-x-[3px]', 'dark:bg-red-500', 'group-hover:flex', 'data-[state=open]:flex', 'transition', 'translate-x-1', 'dark'
]);

// --- the sheet ---------------------------------------------------------------------------
check('spacing reaches GPUI in pixels', style_of(s, 'p-4'), { padding: 16 });
check('logical properties become sides', style_of(s, 'px-2'), { paddingLeft: 8, paddingRight: 8 });
check('fractions and negatives', [style_of(s, 'mt-1.5'), style_of(s, '-mt-2')], [{ marginTop: 6 }, { marginTop: -8 }]);
check('a font size brings a pixel line height', style_of(s, 'text-sm'), { fontSize: 14, lineHeight: 20 });
check('a unitless leading never reaches GPUI as pixels', style_of(s, 'text-sm leading-tight'), { fontSize: 14, lineHeight: 20 });
check('a spacing leading does', style_of(s, 'text-sm leading-6'), { fontSize: 14, lineHeight: 24 });
check('palette colours stay variables', s.rules['bg-background'][0].css, 'background-color: var(--background)');
check('and resolve from the root', style_of(s, 'bg-background'), { backgroundColor: '#ffffff' });
check('a faded palette colour', style_of(s, 'bg-background/50').backgroundColor, '#ffffff80');
check('theme colours are inlined', /^background-color: oklch\(/.test(String(s.rules['bg-red-500'][0].css)), true);
check('radii built from an app variable', [style_of(s, 'rounded-lg'), style_of(s, 'rounded-md')], [{ borderRadius: 8 }, { borderRadius: 6.4 }]);
check('rounded-full', style_of(s, 'rounded-full'), { borderRadius: 9999 });
check('flex: 1', style_of(s, 'flex-1'), { flexGrow: 1, flexShrink: 1, flexBasis: 0 });
check('border takes the base layer colour', style_of(s, 'border'), { borderColor: '#eee', borderStyle: 'solid', borderWidth: 1 });
check('so does one side', style_of(s, 'border-b').borderColor, '#eee');
check('truncate', style_of(s, 'truncate'), { textOverflow: 'ellipsis', whiteSpace: 'nowrap', overflow: 'hidden' });
check('sizes keep percent', [style_of(s, 'w-1/2'), style_of(s, 'h-[42px]'), style_of(s, 'h-screen')], [{ width: '50%' }, { height: 42 }, { height: '100%' }]);
check('a drawer translated away is hidden', style_of(s, '-translate-x-full'), { visibility: 'hidden' });
check('the breakpoint shows it', s.rules['md:translate-x-0']?.[0].css, 'visibility: visible');
check('static and sticky are relative, so md:static undoes a fixed', [style_of(s, 'static'), style_of(s, 'sticky')], [{ position: 'relative' }, { position: 'relative' }]);
check('grid columns are a count', style_of(s, 'grid-cols-3'), { gridTemplateColumns: 3 });
check('opacity percent', style_of(s, 'opacity-50'), { opacity: 0.5 });
check('a scroll container gets the scrollbar the base layer asks for', style_of(s, 'overflow-y-auto'), {
	scrollbarColor: '#eee',
	scrollbarWidth: 8,
	overflowY: 'scroll'
});

check('hover becomes a native state', style_of(s, 'hover:bg-background'), { hover: { backgroundColor: '#ffffff' } });
check('breakpoints become media', s.rules['md:flex'].at(-1)?.media, ['(width >= 48rem)']);
check('a shadow composes from Tailwind variables', style_of(s, 'shadow-sm').boxShadow, [
	{ offsetX: 0, offsetY: 1, blurRadius: 3, spreadRadius: 0, color: '#0000001a' },
	{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: -1, color: '#0000001a' }
]);
check('a focus ring takes its colour from a sibling state utility, beside the shadow', style_of(s, 'shadow-sm focus-visible:ring-2 focus-visible:ring-ring/50').focusVisible?.boxShadow, [
	{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadRadius: 2, color: '#3366ff80' },
	{ offsetX: 0, offsetY: 1, blurRadius: 3, spreadRadius: 0, color: '#0000001a' },
	{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: -1, color: '#0000001a' }
]);
check('a gradient composes from direction and stops', style_of(s, 'bg-linear-to-r from-background to-foreground').background, {
	type: 'linear-gradient',
	angle: 90,
	stops: [
		{ color: '#ffffff', position: 0 },
		{ color: '#000000', position: 1 }
	],
	colorSpace: 'oklab'
});
check('later utilities win whatever the class order', style_of(s, 'p-4 px-2'), style_of(s, 'px-2 p-4'));
check('.dark switches the palette for what is inside it', s.rules.dark[0].vars, { background: 'oklch(0% 0 0)', foreground: 'oklch(100% 0 0)' });
check('hidden is invisible and out of the flow, and says why', [style_of(s, 'hidden'), 'hidden' in s.approximated], [{ visibility: 'hidden', position: 'absolute' }, true]);
check('a display under a breakpoint shows it again, even one GPUI lacks', [s.rules['md:flex'][0].css, s.rules['sm:inline'][0].css], [
	'visibility: visible; position: relative; display: flex',
	'visibility: visible; position: relative'
]);
check('space-y becomes a gap', [style_of(s, 'space-y-2'), 'space-y-2' in s.approximated], [{ display: 'flex', flexDirection: 'column', rowGap: 8 }, true]);
check('an explicit display wins over the flex column', style_of(s, 'grid space-y-2'), { display: 'grid', flexDirection: 'column', rowGap: 8 });
check('from its own value, with no gap utility in the sources', [style_of(s, 'space-y-1.5'), style_of(s, 'space-x-[3px]')], [{ display: 'flex', flexDirection: 'column', rowGap: 6 }, { columnGap: 3 }]);
check("the html and body styles become the root style, leaving Tailwind's system font stack to GPUI", s.root_style, 'line-height: 24px; background-color: var(--background); color: var(--foreground)');
check('dark: applies inside .dark only', [style_of(s, 'dark:bg-red-500'), /^#/.test(String(style_of(s, 'dark dark:bg-red-500').backgroundColor))], [{}, true]);
check('what GPUI cannot match is reported', ['mx-auto', 'group-hover:flex', 'data-[state=open]:flex', 'transition', 'translate-x-1'].every((name) => s.dropped.includes(name)), true);
check('and only that', s.dropped.includes('p-4') || s.dropped.includes('shadow-sm'), false);

// --- registered with the renderer (Linux builds have no TestGpuixRenderer) ------------------
use_tailwind(s);
const mounted = hasTestGpuixRenderer();
if (mounted) {
const { mount_headless, find_test_id } = await import('gpuix-svelte/test');
const Fixture = (await import('./Tailwind.svelte')).default;
mount_headless(Fixture);
check('a mounted element resolves its utilities', find_test_id('card')?.style, {
	padding: 16,
	backgroundColor: '#ffffff',
	borderRadius: 8
});
check('inside .dark the palette switches', find_test_id('dark-card')?.style?.backgroundColor, '#000000');
} else console.log('tailwind: no TestGpuixRenderer here, so the mounted checks are skipped');

finish('tailwind', mounted ? 41 : 39);
