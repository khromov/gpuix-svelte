/**
 * CSS value syntax GPUI has a field for but no parser of its own: calc() and friends, the oklch() and
 * color-mix() colours Tailwind v4 writes, box-shadow and a two-stop linear-gradient(). Each is
 * checked on its own and then through parse_css_text, with the variables Tailwind composes them from.
 */

import { parse_css_text } from 'gpuix-svelte';
import { convert_colors, evaluate_math, parse_box_shadow, parse_color, parse_linear_gradient, to_hex } from '../src/css-values.ts';
import { check, finish } from 'gpuix-svelte/test';

const hex = (color: string) => {
	const parsed = parse_color(color);
	return parsed && to_hex(parsed);
};

// --- math ----------------------------------------------------------------------
check('calc() multiplies a length', evaluate_math('calc(.25rem * 4)'), '16px');
check('nested calc() resolves innermost first', evaluate_math('calc(calc(.25rem * 2) * -1)'), '-8px');
check('a bare 0 adds to any unit', evaluate_math('calc(2px + 0)'), '2px');
check('a unitless ratio stays unitless', evaluate_math('calc(1.25 / .875)'), '1.4286');
check('infinity stands in as a large radius', evaluate_math('calc(infinity * 1px)'), '9999px');
check('min() and max()', evaluate_math('min(12px, 1rem) max(1px, 2px)'), '12px 2px');
check('clamp()', [evaluate_math('clamp(10px, 40px, 2rem)'), evaluate_math('clamp(20px, 15px, 10px)')], ['32px', '20px']);
check('min()/max()/clamp() allow bare 0 as the first argument', [evaluate_math('min(0, 10px)'), evaluate_math('max(0, 10px)'), evaluate_math('clamp(0, 10px, 20px)')], ['0px', '10px', '10px']);
check('hyphenated function names are not rewritten as math or colour calls', [evaluate_math('my-calc(1px + 2px)'), convert_colors('my-oklch(1 0 0)')], ['my-calc(1px + 2px)', 'my-oklch(1 0 0)']);
check('% against px is left for the value check to drop', evaluate_math('calc(100% - 1px)'), 'calc(100% - 1px)');
check('resolvable call still resolves alongside an unresolvable one', [evaluate_math('calc(10px + 2px) calc(100% - 1px)'), evaluate_math('calc(100% - 1px) calc(10px + 2px)')], ['12px calc(100% - 1px)', 'calc(100% - 1px) 12px']);
check('unary sign before parentheses', [evaluate_math('calc(-(1rem + 2px))'), evaluate_math('calc(+(2px + 3px))')], ['-18px', '5px']);
check('division by zero stays unresolvable', evaluate_math('calc(10px / 0)'), 'calc(10px / 0)');
check('inside other text', evaluate_math('0 0 0 calc(2px + 0) red'), '0 0 0 2px red');

// --- colours -------------------------------------------------------------------
check('oklch white', hex('oklch(1 0 0)'), '#ffffff');
check('oklch with a percentage lightness and alpha', hex('oklch(0% 0 0 / 10%)'), '#0000001a');
check('oklch red and achromatic none hue', [hex('oklch(0.628 0.2577 29.23)'), hex('oklch(55.6% 0 none)')], ['#ff0000', '#737373']);
check('oklab', hex('oklab(1 0 0)'), '#ffffff');
check('rgb() both syntaxes', [hex('rgb(255 0 0 / 50%)'), hex('rgba(255, 0, 0, 0.5)')], ['#ff000080', '#ff000080']);
check('hsl()', hex('hsl(120 100% 50%)'), '#00ff00');
check('negative hue and angle units', [hex('hsl(-120 100% 50%)'), hex('hsl(0.5turn 100% 50%)'), hex('oklch(0.628 0.2577 0.51rad)')], ['#0000ff', '#00ffff', '#ff0000']);
check('malformed channels and unclosed parens are null while valid ones parse', [parse_color('rgb(foo, bar, baz)'), hex('rgb(255, 0, 0)'), parse_color('oklch(0.5 0.2 bad)'), parse_color('rgb(255, 0, 0 / 0.5'), parse_color('rgb(255, 0, 0 / 0.5)'), parse_color('rgb(255 0 0 0.5)')], [null, '#ff0000', null, null, null, null]);
check('color-mix with transparent fades, as Tailwind writes bg-x/50', hex('color-mix(in oklab, #ff0000 50%, transparent)'), '#ff000080');
check('color-mix with no percentages is half and half', hex('color-mix(in srgb, #000000, #ffffff)'), '#808080');
check('color-mix percentages under 100 fade the result', hex('color-mix(in srgb, #ff0000 20%, #0000ff 20%)'), '#80008066');
check('color-mix of oklch colours', hex('color-mix(in oklch, oklch(1 0 0), oklch(1 0 0))'), '#ffffff');
check('unsupported color-mix interpolation spaces are null', [parse_color('color-mix(in srgb-linear, #000 50%, #fff 50%)'), parse_color('color-mix(in lab, #000, #fff)'), parse_color('color-mix(in potato, #000, #fff)')], [null, null, null]);
check('named colours parse and unknown ones are null', [hex('rebeccapurple'), hex('red'), parse_color('notacolor')], ['#663399', '#ff0000', null]);
check('convert_colors rewrites in place', convert_colors('1px solid oklch(1 0 0)'), '1px solid #ffffff');

// --- box-shadow ----------------------------------------------------------------
check('one shadow', parse_box_shadow('0 1px 3px 0 #0000001a'), [{ offsetX: 0, offsetY: 1, blurRadius: 3, spreadRadius: 0, color: '#0000001a' }]);
check('inset, colour first, rem', parse_box_shadow('inset rgb(0 0 0 / 50%) 0 .125rem'), [
	{ offsetX: 0, offsetY: 2, blurRadius: 0, spreadRadius: 0, color: '#00000080', inset: true }
]);
check("Tailwind's empty placeholders paint nothing and are left out", parse_box_shadow('0 0 #0000, 0 0 #0000, 0 1px 2px #000'), [
	{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: 0, color: '#000000' }
]);
check('none clears', [parse_box_shadow('none'), parse_box_shadow('NONE')], [[], []]);
check('nonsense is null', parse_box_shadow('1px wobble 2px'), null);
check('negative blur, empty layers, duplicate inset and interleaved tokens are null', [parse_box_shadow('0 2px -4px #000'), parse_box_shadow('0 1px 2px #000,'), parse_box_shadow('0 1px 2px #000, , 0 2px 4px #000'), parse_box_shadow('inset inset 0 2px 4px #000'), parse_box_shadow('0 2px #000 4px'), parse_box_shadow('0 2px 4px #000') !== null], [null, null, null, null, null, true]);

// --- linear-gradient -----------------------------------------------------------
check('a side and two stops', parse_linear_gradient('linear-gradient(to right, #000, #fff)'), {
	type: 'linear-gradient',
	angle: 90,
	stops: [
		{ color: '#000000', position: 0 },
		{ color: '#ffffff', position: 1 }
	],
	dropped_stops: 0
});
check('an angle, an interpolation space and positions', parse_linear_gradient('linear-gradient(45deg in oklab, oklch(1 0 0) 10%, #000 90%)'), {
	type: 'linear-gradient',
	angle: 45,
	stops: [
		{ color: '#ffffff', position: 0.1 },
		{ color: '#000000', position: 0.9 }
	],
	colorSpace: 'oklab',
	dropped_stops: 0
});
check('no direction points down', parse_linear_gradient('linear-gradient(#f00, #00f)')?.angle, 180);
check('a corner', parse_linear_gradient('linear-gradient(to top right, #000, #fff)')?.angle, 45);
check('a third stop is dropped and counted', parse_linear_gradient('linear-gradient(#000, #888, #fff)')?.dropped_stops, 1);
check('radial gradients are not linear ones', parse_linear_gradient('radial-gradient(#000, #fff)'), null);
check('repeating gradients are rejected case-insensitively', parse_linear_gradient('REPEATING-linear-gradient(#000, #fff)'), null);
check('opposite sides and malformed gradients are rejected', [parse_linear_gradient('linear-gradient(to top bottom, #000, #fff)'), parse_linear_gradient('linear-gradient(to left right, #000, #fff)'), parse_linear_gradient('linear-gradient(#000 foo%, #fff)'), parse_linear_gradient('linear-gradient()')], [null, null, null, null]);
check('hue interpolation modifier and space-before-direction are accepted while unknown spaces are rejected', [parse_linear_gradient('linear-gradient(90deg in oklch longer hue, #ff0000, #0000ff)')?.colorSpace, parse_linear_gradient('linear-gradient(in oklch to right, #ff0000, #0000ff)')?.angle, parse_linear_gradient('linear-gradient(in potato, #ff0000, #0000ff)')], ['oklab', 90, null]);

// --- through parse_css_text ------------------------------------------------------
check('calc() reaches a length key as a number', parse_css_text('padding: calc(.25rem * 4) calc(1rem / 2); height: calc(100% - 1px)'), {
	paddingTop: 16,
	paddingRight: 8,
	paddingBottom: 16,
	paddingLeft: 8
});
check('oklch() reaches a colour key as hex', parse_css_text('color: oklch(1 0 0); border-color: color-mix(in oklab, #000 50%, transparent)'), {
	color: '#ffffff',
	borderColor: '#00000080'
});
check('box-shadow becomes the shadow list', parse_css_text('box-shadow: 0 1px 2px #000'), {
	boxShadow: [{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: 0, color: '#000000' }]
});
check('background-image: linear-gradient() lands on background', parse_css_text('background-image: linear-gradient(to bottom, #000, #fff)'), {
	background: {
		type: 'linear-gradient',
		angle: 180,
		stops: [
			{ color: '#000000', position: 0 },
			{ color: '#ffffff', position: 1 }
		]
	}
});
check('background-image: none clears a gradient while preserving a solid background', [parse_css_text('background-image: none'), parse_css_text('background: linear-gradient(to right, #000, #fff); background-image: none'), parse_css_text('background: linear-gradient(to right, #000, #fff); background-image: NONE'), parse_css_text('background: #123456; background-image: none')], [{}, {}, {}, { background: '#123456' }]);
check('background gradient supersedes an earlier background-color', parse_css_text('background-color: #112233; background-image: linear-gradient(to right, #000, #fff)'), {
	background: {
		type: 'linear-gradient',
		angle: 90,
		stops: [
			{ color: '#000000', position: 0 },
			{ color: '#ffffff', position: 1 }
		]
	}
});
check('background shorthand colour supersedes an earlier background-color', parse_css_text('background-color: #112233; background: #445566'), {
	background: '#445566'
});
const grad_warnings: string[] = [];
const prev_warn = console.warn;
let two_stop_warnings: number;
try {
	console.warn = (msg) => grad_warnings.push(String(msg));
	parse_css_text('background: linear-gradient(#000, #fff)');
	two_stop_warnings = grad_warnings.length;
	parse_css_text('background: linear-gradient(#000, #888, #fff)');
	check('a third gradient stop warns while two stops do not', [two_stop_warnings, grad_warnings.length, /lost 1/.test(grad_warnings[0] ?? '')], [0, 1, true]);
} finally {
	console.warn = prev_warn;
}

finish('css-values', 52);
