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
check('clamp()', evaluate_math('clamp(10px, 40px, 2rem)'), '32px');
check('% against px is left for the value check to drop', evaluate_math('calc(100% - 1px)'), 'calc(100% - 1px)');
check('inside other text', evaluate_math('0 0 0 calc(2px + 0) red'), '0 0 0 2px red');

// --- colours -------------------------------------------------------------------
check('oklch white', hex('oklch(1 0 0)'), '#ffffff');
check('oklch with a percentage lightness and alpha', hex('oklch(0% 0 0 / 10%)'), '#0000001a');
check('oklch red', hex('oklch(0.628 0.2577 29.23)'), '#ff0000');
check('oklab', hex('oklab(1 0 0)'), '#ffffff');
check('rgb() both syntaxes', [hex('rgb(255 0 0 / 50%)'), hex('rgba(255, 0, 0, 0.5)')], ['#ff000080', '#ff000080']);
check('hsl()', hex('hsl(120 100% 50%)'), '#00ff00');
check('color-mix with transparent fades, as Tailwind writes bg-x/50', hex('color-mix(in oklab, #ff0000 50%, transparent)'), '#ff000080');
check('color-mix with no percentages is half and half', hex('color-mix(in srgb, #000000, #ffffff)'), '#808080');
check('color-mix percentages under 100 fade the result', hex('color-mix(in srgb, #ff0000 20%, #0000ff 20%)'), '#80008066');
check('color-mix of oklch colours', hex('color-mix(in oklch, oklch(1 0 0), oklch(1 0 0))'), '#ffffff');
check('an unknown colour is null', parse_color('rebeccapurple'), null);
check('convert_colors rewrites in place', convert_colors('1px solid oklch(1 0 0)'), '1px solid #ffffff');

// --- box-shadow ----------------------------------------------------------------
check('one shadow', parse_box_shadow('0 1px 3px 0 #0000001a'), [{ offsetX: 0, offsetY: 1, blurRadius: 3, spreadRadius: 0, color: '#0000001a' }]);
check('inset, colour first, rem', parse_box_shadow('inset rgb(0 0 0 / 50%) 0 .125rem'), [
	{ offsetX: 0, offsetY: 2, blurRadius: 0, spreadRadius: 0, color: '#00000080', inset: true }
]);
check("Tailwind's empty placeholders paint nothing and are left out", parse_box_shadow('0 0 #0000, 0 0 #0000, 0 1px 2px #000'), [
	{ offsetX: 0, offsetY: 1, blurRadius: 2, spreadRadius: 0, color: '#000000' }
]);
check('none clears', parse_box_shadow('none'), []);
check('nonsense is null', parse_box_shadow('1px wobble 2px'), null);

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
check('background-image: none is quietly nothing', parse_css_text('background-image: none'), {});

finish('css-values', 37);
