/**
 * CSS value syntax GPUI has a field for but no parser of its own: calc() and its relatives (through
 * @csstools/css-calc), the color-mix() Tailwind fades colours with, box-shadow and a two-stop
 * linear-gradient(). Each is checked on its own, then through parse_css_text, then, where a headless
 * renderer exists, by the pixels native paints for a rewritten colour.
 */

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { hasTestGpuixRenderer } from '@gpuix/native';
import { build_style, parse_css_text } from 'gpuix-svelte';
import type { Pseudo } from '../src/types.ts';
import { evaluate_math, fade_color_mix, parse_box_shadow, parse_linear_gradient } from '../src/css-values.ts';
import { supports_declaration } from '../src/style.ts';
import { decode_png } from '../src/app-bundle.ts';
import { check, finish } from 'gpuix-svelte/test';

// --- math ----------------------------------------------------------------------
check('calc() multiplies a length', evaluate_math('calc(.25rem * 4)'), '16px');
check('nested calc() resolves innermost first', evaluate_math('calc(calc(.25rem * 2) * -1)'), '-8px');
check('a bare 0 is no length, as CSS has it, while 0px adds', [evaluate_math('calc(2px + 0)'), evaluate_math('calc(2px + 0px)')], ['calc(2px + 0)', '2px']);
check('a unitless ratio stays unitless', evaluate_math('calc(1.25 / .875)'), '1.4286');
check('infinity stands in as a large radius', [evaluate_math('calc(infinity * 1px)'), evaluate_math('calc(-1px * infinity)')], ['9999px', '-9999px']);
check('min() and max()', evaluate_math('min(12px, 1rem) max(1px, 2px)'), '12px 2px');
check('clamp()', [evaluate_math('clamp(10px, 40px, 2rem)'), evaluate_math('clamp(20px, 15px, 10px)')], ['32px', '20px']);
check('the rest of CSS math works too', [evaluate_math('round(up, 10.2px, 1px)'), evaluate_math('abs(-4px)'), evaluate_math('calc(1in + 4px)')], ['11px', '4px', '100px']);
check('a rem outside any math function is left to style.ts', evaluate_math('1rem calc(1rem + 2px)'), '1rem 18px');
check('hyphenated function names are not rewritten as math or colour calls', [evaluate_math('my-calc(1px + 2px)'), fade_color_mix('my-color-mix(in srgb, red, transparent)')], ['my-calc(1px + 2px)', 'my-color-mix(in srgb, red, transparent)']);
check('% against px is left for the value check to drop', evaluate_math('calc(100% - 1px)'), 'calc(100% - 1px)');
check('resolvable call still resolves alongside an unresolvable one', [evaluate_math('calc(10px + 2px) calc(100% - 1px)'), evaluate_math('calc(100% - 1px) calc(10px + 2px)')], ['12px calc(100% - 1px)', 'calc(100% - 1px) 12px']);
check('parentheses group', [evaluate_math('calc(-1 * (1rem + 2px))'), evaluate_math('calc((2px + 3px) * 2)')], ['-18px', '10px']);
check('division by zero is infinite, as CSS has it', evaluate_math('calc(10px / 0)'), '9999px');
check('inside other text', evaluate_math('0 0 0 calc(2px + 0px) red'), '0 0 0 2px red');

// --- color-mix -------------------------------------------------------------------
const faded = (color: string, alpha: number) => `oklab(from ${color} l a b / calc(alpha * ${alpha}))`;
check('a colour faded into transparent, as Tailwind writes bg-x/50', fade_color_mix('color-mix(in oklab, oklch(0.6 0.2 30) 50%, transparent)'), faded('oklch(0.6 0.2 30)', 0.5));
check('with no percentages it is half and half', fade_color_mix('color-mix(in srgb, red, transparent)'), faded('red', 0.5));
check('transparent may come first, with its own percentage', fade_color_mix('color-mix(in oklch, transparent 75%, #00f)'), faded('#00f', 0.25));
check('percentages under 100% fade it further', fade_color_mix('color-mix(in srgb, #00f 20%, transparent 20%)'), faded('#00f', 0.2));
check('all of the colour is the colour, none of it transparent', [fade_color_mix('color-mix(in oklab, red 100%, transparent)'), fade_color_mix('color-mix(in oklab, red 0%, transparent)')], ['red', 'transparent']);
check('nested mixes rewrite innermost first', fade_color_mix('color-mix(in oklab, color-mix(in oklab, red 50%, transparent) 50%, transparent)'), faded(faded('red', 0.5), 0.5));
check('inside other text', fade_color_mix('1px solid color-mix(in oklab, red 50%, transparent)'), `1px solid ${faded('red', 0.5)}`);
check('transparent faded is transparent, as shadow-transparent and shadow-x/0 write it', [
	fade_color_mix('color-mix(in oklab, transparent 100%, transparent)'),
	fade_color_mix('color-mix(in oklab, color-mix(in oklab, red 0%, transparent) 100%, transparent)')
], ['transparent', 'transparent']);
check('a polar space may name its hue method', fade_color_mix('color-mix(in oklch longer hue, red 50%, transparent)'), faded('red', 0.5));
check('two colours, an unknown or malformed space or a percentage out of range stay as written', [
	fade_color_mix('color-mix(in oklab, red, blue)'),
	fade_color_mix('color-mix(in potato, red, transparent)'),
	fade_color_mix('color-mix(in srgb garbage foo, red, transparent)'),
	fade_color_mix('color-mix(in oklab longer hue, red, transparent)'),
	fade_color_mix('color-mix(in oklch longer hue extra, red, transparent)'),
	fade_color_mix('color-mix(in oklab, red 150%, transparent)'),
	fade_color_mix('color-mix(in oklab, calc(1px) 50%, transparent)')
], [
	'color-mix(in oklab, red, blue)',
	'color-mix(in potato, red, transparent)',
	'color-mix(in srgb garbage foo, red, transparent)',
	'color-mix(in oklab longer hue, red, transparent)',
	'color-mix(in oklch longer hue extra, red, transparent)',
	'color-mix(in oklab, red 150%, transparent)',
	'color-mix(in oklab, calc(1px) 50%, transparent)'
]);

// --- box-shadow ----------------------------------------------------------------
check('one shadow', parse_box_shadow('0 1px 3px 0 #0000001a'), [{ offsetX: 0, offsetY: 1, blurRadius: 3, spreadRadius: 0, color: '#0000001a' }]);
check('inset, colour first, rem', parse_box_shadow('inset rgb(0 0 0 / 50%) 0 .125rem'), [
	{ offsetX: 0, offsetY: 2, blurRadius: 0, spreadRadius: 0, color: 'rgb(0 0 0 / 50%)', inset: true }
]);
check('inset after the lengths, as CSS allows', parse_box_shadow('0 1px 2px red inset'), [{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: 0, color: 'red', inset: true }]);
check("Tailwind's empty placeholders and transparent layers paint nothing and are left out", parse_box_shadow('0 0 #0000, 0 0 #0000, 0 1px 3px transparent, 0 1px 2px #000'), [
	{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: 0, color: '#000' }
]);
check('currentcolor, faded or not, or no colour at all, paints black', [
	parse_box_shadow('0 1px 2px currentcolor')?.[0].color,
	parse_box_shadow('0 0 0 2px oklab(from currentColor l a b / calc(alpha * 0.5))')?.[0].color,
	parse_box_shadow('0 1px 2px')?.[0].color
], ['#000000', 'oklab(from #000000 l a b / calc(alpha * 0.5))', '#000000']);
check('none clears', [parse_box_shadow('none'), parse_box_shadow('NONE')], [[], []]);
check('layers ship last first, since native paints the last on top', parse_box_shadow('0 0 0 1px red, 0 0 0 2px blue')?.map((s) => s.color), ['blue', 'red']);
check('nonsense, a calc() left unsolved and a keyword where the colour goes are null', [parse_box_shadow('1px wobble 2px'), parse_box_shadow('0 1 2px #000'), parse_box_shadow('0 2px 1em #000'), parse_box_shadow('0 1px calc(100% - 1px)'), parse_box_shadow('0 2px 4px none'), parse_box_shadow('0 2px 4px INHERIT')], [null, null, null, null, null, null]);
check('negative blur, empty layers, duplicate inset and interleaved tokens are null', [parse_box_shadow('0 2px -4px #000'), parse_box_shadow('0 1px 2px #000,'), parse_box_shadow('0 1px 2px #000, , 0 2px 4px #000'), parse_box_shadow('inset inset 0 2px 4px'), parse_box_shadow('0 2px #000 4px'), parse_box_shadow('0 2px 4px #000') !== null], [null, null, null, null, null, true]);

// --- linear-gradient -----------------------------------------------------------
check('a side and two stops', parse_linear_gradient('linear-gradient(to right, #000, #fff)'), {
	type: 'linear-gradient',
	angle: 90,
	stops: [
		{ color: '#000', position: 0 },
		{ color: '#fff', position: 1 }
	],
	dropped_stops: 0
});
check('an angle, an interpolation space and positions', parse_linear_gradient('linear-gradient(45deg in oklab, oklch(1 0 0) 10%, #000 90%)'), {
	type: 'linear-gradient',
	angle: 45,
	stops: [
		{ color: 'oklch(1 0 0)', position: 0.1 },
		{ color: '#000', position: 0.9 }
	],
	colorSpace: 'oklab',
	dropped_stops: 0
});
check('no direction points down, and other angle units convert', [parse_linear_gradient('linear-gradient(#f00, #00f)')?.angle, parse_linear_gradient('linear-gradient(0.25turn, #f00, #00f)')?.angle], [180, 90]);
check('a corner', parse_linear_gradient('linear-gradient(to top right, #000, #fff)')?.angle, 45);
check('a third stop is dropped and counted', parse_linear_gradient('linear-gradient(#000, #888, #fff)')?.dropped_stops, 1);
check('a stop placed before an earlier one moves up to it, a dropped middle one included', [
	parse_linear_gradient('linear-gradient(red 100%, blue 0%)')?.stops.map((s) => s.position),
	parse_linear_gradient('linear-gradient(red 0%, green 80%, blue 20%)')?.stops.map((s) => s.position),
	parse_linear_gradient('linear-gradient(red 10%, blue 90%)')?.stops.map((s) => s.position)
], [[1, 1], [0, 0.8], [0.1, 0.9]]);
check('radial gradients are not linear ones', parse_linear_gradient('radial-gradient(#000, #fff)'), null);
check('repeating gradients are rejected case-insensitively', parse_linear_gradient('REPEATING-linear-gradient(#000, #fff)'), null);
check('opposite sides and malformed gradients are rejected', [parse_linear_gradient('linear-gradient(to top bottom, #000, #fff)'), parse_linear_gradient('linear-gradient(to left right, #000, #fff)'), parse_linear_gradient('linear-gradient(#000 foo%, #fff)'), parse_linear_gradient('linear-gradient(#000 10px, #fff)'), parse_linear_gradient('linear-gradient(calc(100% - 1px), #fff)'), parse_linear_gradient('linear-gradient(to, blue)'), parse_linear_gradient('linear-gradient(in, blue)'), parse_linear_gradient('linear-gradient()')], [null, null, null, null, null, null, null, null]);
check('hue interpolation modifier and space-before-direction are accepted while unknown spaces are rejected', [parse_linear_gradient('linear-gradient(90deg in oklch longer hue, #ff0000, #0000ff)')?.colorSpace, parse_linear_gradient('linear-gradient(in oklch to right, #ff0000, #0000ff)')?.angle, parse_linear_gradient('linear-gradient(in potato, #ff0000, #0000ff)')], ['oklab', 90, null]);

// --- through parse_css_text ------------------------------------------------------
const warnings: string[] = [];
const prev_warn = console.warn;
console.warn = (msg) => warnings.push(String(msg));
try {
	check('calc() reaches a length key as a number', parse_css_text('padding: calc(.25rem * 4) calc(1rem / 2); height: calc(100% - 1px)'), {
		paddingTop: 16,
		paddingRight: 8,
		paddingBottom: 16,
		paddingLeft: 8
	});
	check('a box shorthand splits by CSS tokens, so an unsolved calc() is one value', parse_css_text('padding: calc(100% - 1px) 4px'), { paddingRight: 4, paddingLeft: 4 });
	check('oklch() and a faded colour reach native as written', parse_css_text('color: oklch(1 0 0); border-color: color-mix(in oklab, #000 50%, transparent)'), {
		color: 'oklch(1 0 0)',
		borderColor: faded('#000', 0.5)
	});
	warnings.length = 0;
	check('a mix of two colours is dropped, saying why', [parse_css_text('outline-color: color-mix(in oklab, red, blue)'), warnings.length, /`transparent` only/.test(warnings[0] ?? '')], [{}, 1, true]);
	check('a shadow faded to nothing leaves the ring beside it', parse_css_text('box-shadow: 0 0 0 2px #00f, 0 1px 3px color-mix(in oklab, color-mix(in oklab, red 0%, transparent) 100%, transparent)'), {
		boxShadow: [{ offsetX: 0, offsetY: 0, blurRadius: 0, spreadRadius: 2, color: '#00f' }]
	});
	check('scrollbar-color keeps the whole of a nested first colour', parse_css_text('scrollbar-color: color-mix(in oklab, oklch(0.5 0.2 30) 50%, transparent) transparent'), {
		scrollbarColor: faded('oklch(0.5 0.2 30)', 0.5)
	});
	check('supports_declaration says no to an empty value and an unsolved calc() colour, and yes beside them', [
		supports_declaration('color', ''),
		supports_declaration('color', 'red'),
		supports_declaration('box-shadow', '0 1px calc(100% - 1px)'),
		supports_declaration('box-shadow', '0 1px 2px red')
	], [false, true, false, true]);
	check('box-shadow becomes the shadow list', parse_css_text('box-shadow: 0 1px 2px #000'), {
		boxShadow: [{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: 0, color: '#000' }]
	});
	const down = { type: 'linear-gradient', angle: 180, stops: [{ color: '#000', position: 0 }, { color: '#fff', position: 1 }] };
	const shipped = (...rules: Array<[pseudo: Pseudo, css: string]>) => build_style({}, rules.map(([pseudo, css]) => ({ pseudo, style: parse_css_text(css) })));
	check('background-image: linear-gradient() ships as the background', shipped([null, 'background-image: linear-gradient(#000, #fff)']), { background: down });
	check('the image cascades apart from the colour until they ship as one fill', parse_css_text('background-color: #123; background-image: none'), { backgroundColor: '#123', backgroundImage: 'none' });
	check('background-image: none clears a gradient and keeps the colour', [
		shipped([null, 'background-image: none']),
		shipped([null, 'background: linear-gradient(#000, #fff); background-image: NONE']),
		shipped([null, 'background: #123456; background-image: none'])
	], [{}, { backgroundColor: 'transparent' }, { backgroundColor: '#123456' }]);
	check("a later rule's background-image: none takes an earlier rule's gradient away, showing the colour again", shipped(
		[null, 'background-color: #112233'],
		[null, 'background-image: linear-gradient(#000, #fff)'],
		[null, 'background-image: none']
	), { backgroundColor: '#112233' });
	check('a gradient paints in place of the colour, whichever is declared first', [
		shipped([null, 'background-color: #123; background-image: linear-gradient(#000, #fff)']),
		shipped([null, 'background-image: linear-gradient(#000, #fff); background-color: #123'])
	], [{ background: down }, { background: down }]);
	check('a hover rule repeats the fill it ends up with: the colour for bg-none, the gradient for a colour under it', [
		shipped([null, 'background-color: #123; background-image: linear-gradient(#000, #fff)'], ['hover', 'background-image: none']),
		shipped([null, 'background-image: linear-gradient(#000, #fff)'], ['hover', 'background-color: red'])
	], [{ hover: { backgroundColor: '#123' }, background: down }, { hover: { background: down }, background: down }]);
	warnings.length = 0;
	check('any other background-image is dropped, saying why', [parse_css_text('background-image: url(a.png)'), /linear-gradient\(\) only/.test(warnings[0] ?? '')], [{}, true]);
	check('the background shorthand sets the colour and resets the image', shipped([null, 'background-image: linear-gradient(#000, #fff); background: #445566']), {
		backgroundColor: '#445566'
	});
	warnings.length = 0;
	parse_css_text('background: linear-gradient(#000, #fff)');
	const two_stop_warnings = warnings.length;
	parse_css_text('background: linear-gradient(#000, #888, #fff)');
	check('a third gradient stop warns while two stops do not', [two_stop_warnings, warnings.length, /lost 1/.test(warnings[0] ?? '')], [0, 1, true]);
} finally {
	console.warn = prev_warn;
}

// --- what native paints (Linux builds have no TestGpuixRenderer) -------------------
const painted = hasTestGpuixRenderer();
if (painted) {
	const { mount_headless, find_test_id, screenshot } = await import('gpuix-svelte/test');
	const Swatches = (await import('./Swatches.svelte')).default;
	// Each swatch sits on white, so a colour faded to alpha a paints 255 - a * (255 - channel).
	const fills: Array<[label: string, color: string, rgb: [number, number, number]]> = [
		['half of red', 'color-mix(in oklab, rgb(255 0 0) 50%, transparent)', [255, 128, 128]],
		['a named colour with no percentages', 'color-mix(in srgb, rebeccapurple, transparent)', [179, 153, 204]],
		['a fifth of blue, the sum under 100%', 'color-mix(in oklch, #0000ff 20%, transparent 20%)', [204, 204, 255]],
		['a quarter of green, nested', 'color-mix(in oklab, color-mix(in oklab, #00ff00 50%, transparent) 50%, transparent)', [191, 255, 191]],
		["half of Tailwind's red-500, as it writes it", 'color-mix(in oklab, oklch(63.7% .237 25.331) 50%, transparent)', [253, 150, 155]],
		["half of Tailwind's neutral-500, whose hue is none", 'color-mix(in oklab, oklch(55.6% 0 none) 50%, transparent)', [185, 185, 185]]
	];
	const styles = [...fills.map(([, color]) => `background-color: ${color}`), 'box-shadow: 0 0 0 4px #0000ff, 0 0 0 8px #ff0000'];
	const { native } = mount_headless(Swatches, { props: { styles }, width: 400, height: 100 });
	const dir = mkdtempSync(join(tmpdir(), 'gpuix-css-values-'));
	try {
		const path = join(dir, 'swatches.png');
		screenshot(path);
		const png = decode_png(readFileSync(path));
		const scale = png.width / native.getWindowSize().width;
		const bounds = (i: number) => native.getElementBounds(find_test_id(`swatch-${i}`)!.id)!;
		const near = (x: number, y: number, rgb: number[]) => {
			const at = (Math.round(y * scale) * png.width + Math.round(x * scale)) * 4;
			return [png.data[at], png.data[at + 1], png.data[at + 2]].every((c, k) => Math.abs(c - rgb[k]) <= 3);
		};
		fills.forEach(([label, , rgb], i) => {
			const b = bounds(i);
			check(`native paints ${label}`, near(b.x + b.width / 2, b.y + b.height / 2, rgb), true);
		});
		const shadow = bounds(fills.length);
		const mid = shadow.y + shadow.height / 2;
		check('the first shadow paints on top, as in CSS', [near(shadow.x - 2, mid, [0, 0, 255]), near(shadow.x - 6, mid, [255, 0, 0])], [true, true]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
} else console.log('css-values: no TestGpuixRenderer here, so the painted checks are skipped');

finish('css-values', painted ? 68 : 61);
