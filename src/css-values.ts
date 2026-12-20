/**
 * CSS value syntax GPUI has a field for but no parser: `calc()` and its relatives, the colour
 * spaces Tailwind v4 and shadcn write in (`oklch()`, `oklab()`, `color-mix()`), `box-shadow` and a
 * two-stop `linear-gradient()`. Everything here is pure, so style.ts calls it after `var()`s resolve.
 */

import type { BoxShadow, LinearGradientBackground } from '@gpuix/native/host';

/** The argument list of the call whose `(` is at `open`, and the index just past its `)`, or `[-1]` end when unclosed. */
export function args_at(value: string, open: number): [string, number] {
	let depth = 0;
	for (let i = open; i < value.length; i++) {
		if (value[i] === '(') depth++;
		else if (value[i] === ')' && --depth === 0) return [value.slice(open + 1, i), i + 1];
	}
	return [value.slice(open + 1), -1];
}

/** Splits on `sep` (a comma, or any whitespace for ' ') outside parentheses. */
export function split_top(value: string, sep: ',' | ' '): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (c === '(') depth++;
		else if (c === ')') depth--;
		else if (depth === 0 && (sep === ',' ? c === ',' : /\s/.test(c))) {
			parts.push(value.slice(start, i));
			start = i + 1;
		}
	}
	parts.push(value.slice(start));
	return parts.map((p) => p.trim()).filter((p) => p !== '');
}

// --- calc() ------------------------------------------------------------------

type Quantity = { n: number; unit: '' | 'px' | '%' };

/** Stands in for `infinity`, which Tailwind's `rounded-full` multiplies by 1px: GPUI clamps a radius to the box anyway. */
const INFINITY_PX = 9999;

function quantity(token: string): Quantity | null {
	if (/^[+-]?infinity$/i.test(token)) return { n: token.startsWith('-') ? -INFINITY_PX : INFINITY_PX, unit: '' };
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?)(px|rem|%)?$/i.exec(token);
	if (!m) return null;
	const n = parseFloat(m[1]);
	const unit = m[2]?.toLowerCase();
	// GPUI's rem is 16 px and gpuix never changes it.
	if (unit === 'rem') return { n: n * 16, unit: 'px' };
	return { n, unit: (unit ?? '') as Quantity['unit'] };
}

function combine(a: Quantity, b: Quantity, op: string): Quantity | null {
	if (op === '*') return a.unit && b.unit ? null : { n: a.n * b.n, unit: a.unit || b.unit };
	if (op === '/') return b.unit || b.n === 0 ? null : { n: a.n / b.n, unit: a.unit };
	// A bare 0 adds to any unit, as `calc(2px + var(--offset))` with the offset at its initial 0 needs.
	if (a.n === 0 && !a.unit) return op === '-' ? { n: -b.n, unit: b.unit } : b;
	if (b.n === 0 && !b.unit) return a;
	if (a.unit !== b.unit) return null;
	return { n: op === '+' ? a.n + b.n : a.n - b.n, unit: a.unit };
}

/** A math expression over numbers, px, rem and %, or null for anything else (`100% - 1px` included). */
function evaluate(expr: string): Quantity | null {
	const tokens = expr.match(/(?<![\w)])[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?(?:px|rem|%)?|[+-]?infinity|[()*/+-]|\S+/gi) ?? [];
	let i = 0;
	const primary = (): Quantity | null => {
		const token = tokens[i++];
		if ((token === '+' || token === '-') && tokens[i] === '(') {
			const inner = primary();
			return inner === null ? null : token === '-' ? { n: -inner.n, unit: inner.unit } : inner;
		}
		if (token !== '(') return token === undefined ? null : quantity(token);
		const inner = sum();
		return tokens[i++] === ')' ? inner : null;
	};
	const term = (): Quantity | null => {
		let left = primary();
		while (left && (tokens[i] === '*' || tokens[i] === '/')) {
			const op = tokens[i++];
			const right = primary();
			left = right && combine(left, right, op);
		}
		return left;
	};
	const sum = (): Quantity | null => {
		let left = term();
		while (left && (tokens[i] === '+' || tokens[i] === '-')) {
			const op = tokens[i++];
			const right = term();
			left = right && combine(left, right, op);
		}
		return left;
	};
	const result = sum();
	return i === tokens.length && result !== null && Number.isFinite(result.n) ? result : null;
}

const format = ({ n, unit }: Quantity) => `${+n.toFixed(4)}${unit}`;

const MATH = /(?<![\w-])(calc|min|max|clamp)\(/gi;

/**
 * Works out every `calc()`, `min()`, `max()` and `clamp()` it can, innermost first. One it can't
 * (mixed units, `%` against px) stays as written, for the value check to drop.
 */
export function evaluate_math(value: string): string {
	for (;;) {
		let replaced = false;
		for (const m of value.matchAll(MATH)) {
			const name = m[1].toLowerCase();
			const [args, end] = args_at(value, m.index + m[1].length);
			if (end === -1 || /(?<![\w-])(?:calc|min|max|clamp)\(/i.test(args)) continue;
			const parts = (name === 'calc' ? [args] : split_top(args, ',')).map(evaluate);
			let result: Quantity | null = null;
			const unit = parts.find((p) => p !== null && p.unit !== '')?.unit ?? '';
			if (parts.length > 0 && parts.every((p) => p !== null && (p.unit === unit || p.n === 0))) {
				const ns = parts.map((p) => p!.n);
				if (name === 'calc') result = parts[0];
				else if (name === 'min') result = { n: Math.min(...ns), unit };
				else if (name === 'max') result = { n: Math.max(...ns), unit };
				else if (ns.length === 3) result = { n: Math.max(ns[0], Math.min(ns[1], ns[2])), unit };
			}
			if (result === null || !Number.isFinite(result.n)) continue;
			value = value.slice(0, m.index) + format(result) + value.slice(end);
			replaced = true;
			break;
		}
		if (!replaced) return value;
	}
}

// --- colours -----------------------------------------------------------------

/** Straight (not premultiplied) sRGB, every channel 0 to 1. */
type Rgba = [r: number, g: number, b: number, a: number];

const num = (part: string, percent_of = 1) =>
	part === 'none' ? 0 : part.endsWith('%') ? (parseFloat(part) / 100) * percent_of : parseFloat(part);
const linear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const gamma = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp01 = (c: number) => Math.min(1, Math.max(0, c));

function oklab_to_rgb(l: number, a: number, b: number): [number, number, number] {
	const l_ = (l + 0.3963377774 * a + 0.2158037573 * b) ** 3;
	const m_ = (l - 0.1055613458 * a - 0.0638541728 * b) ** 3;
	const s_ = (l - 0.0894841775 * a - 1.291485548 * b) ** 3;
	return [
		clamp01(gamma(4.0767416621 * l_ - 3.3077115913 * m_ + 0.2309699292 * s_)),
		clamp01(gamma(-1.2684380046 * l_ + 2.6097574011 * m_ - 0.3413193965 * s_)),
		clamp01(gamma(-0.0041960863 * l_ - 0.7034186147 * m_ + 1.707614701 * s_))
	];
}

function rgb_to_oklab(r: number, g: number, b: number): [number, number, number] {
	[r, g, b] = [linear(r), linear(g), linear(b)];
	const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
	const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
	const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
	return [
		0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
		1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
		0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
	];
}

function hue_deg(token: string): number | null {
	const trimmed = token.trim();
	if (trimmed === 'none') return 0;
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|turn|rad|grad)?$/i.exec(trimmed);
	if (!m) return null;
	const n = parseFloat(m[1]);
	switch (m[2]?.toLowerCase()) {
		case 'turn':
			return n * 360;
		case 'rad':
			return (n * 180) / Math.PI;
		case 'grad':
			return n * 0.9;
		default:
			return n;
	}
}

function hsl_to_rgb(h: number, s: number, l: number): [number, number, number] {
	h = ((h % 360) + 360) % 360;
	const f = (n: number) => {
		const k = (n + h / 30) % 12;
		return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
	};
	return [f(0), f(8), f(4)];
}

/** `r g b / a` and the legacy `r, g, b, a` both, without mixing comma and slash syntax. */
function channels(args: string): [string[], string] | null {
	const slashed = args.split('/');
	if (slashed.length > 2) return null;
	const main = slashed[0].trim();
	const alpha = slashed[1]?.trim();
	if (main.includes(',')) {
		if (alpha !== undefined) return null;
		const parts = main.split(',').map((s) => s.trim());
		if (parts.length < 3 || parts.length > 4) return null;
		return [parts.slice(0, 3), parts[3] ?? '1'];
	}
	const parts = main.split(/\s+/).filter(Boolean);
	if (parts.length !== 3) return null;
	return [parts, alpha ?? '1'];
}

const NAMED_COLORS: Record<string, string> = {
	aliceblue: 'f0f8ff', antiquewhite: 'faebd7', aqua: '00ffff', aquamarine: '7fffd4', azure: 'f0ffff',
	beige: 'f5f5dc', bisque: 'ffe4c4', black: '000000', blanchedalmond: 'ffebcd', blue: '0000ff',
	blueviolet: '8a2be2', brown: 'a52a2a', burlywood: 'deb887', cadetblue: '5f9ea0', chartreuse: '7fff00',
	chocolate: 'd2691e', coral: 'ff7f50', cornflowerblue: '6495ed', cornsilk: 'fff8dc', crimson: 'dc143c',
	cyan: '00ffff', darkblue: '00008b', darkcyan: '008b8b', darkgoldenrod: 'b8860b', darkgray: 'a9a9a9',
	darkgreen: '006400', darkgrey: 'a9a9a9', darkkhaki: 'bdb76b', darkmagenta: '8b008b', darkolivegreen: '556b2f',
	darkorange: 'ff8c00', darkorchid: '9932cc', darkred: '8b0000', darksalmon: 'e9967a', darkseagreen: '8fbc8f',
	darkslateblue: '483d8b', darkslategray: '2f4f4f', darkslategrey: '2f4f4f', darkturquoise: '00ced1',
	darkviolet: '9400d3', deeppink: 'ff1493', deepskyblue: '00bfff', dimgray: '696969', dimgrey: '696969',
	dodgerblue: '1e90ff', firebrick: 'b22222', floralwhite: 'fffaf0', forestgreen: '228b22', fuchsia: 'ff00ff',
	gainsboro: 'dcdcdc', ghostwhite: 'f8f8ff', gold: 'ffd700', goldenrod: 'daa520', gray: '808080',
	green: '008000', greenyellow: 'adff2f', grey: '808080', honeydew: 'f0fff0', hotpink: 'ff69b4',
	indianred: 'cd5c5c', indigo: '4b0082', ivory: 'fffff0', khaki: 'f0e68c', lavender: 'e6e6fa',
	lavenderblush: 'fff0f5', lawngreen: '7cfc00', lemonchiffon: 'fffacd', lightblue: 'add8e6', lightcoral: 'f08080',
	lightcyan: 'e0ffff', lightgoldenrodyellow: 'fafad2', lightgray: 'd3d3d3', lightgreen: '90ee90',
	lightgrey: 'd3d3d3', lightpink: 'ffb6c1', lightsalmon: 'ffa07a', lightseagreen: '20b2aa',
	lightskyblue: '87cefa', lightslategray: '778899', lightslategrey: '778899', lightsteelblue: 'b0c4de',
	lightyellow: 'ffffe0', lime: '00ff00', limegreen: '32cd32', linen: 'faf0e6', magenta: 'ff00ff',
	maroon: '800000', mediumaquamarine: '66cdaa', mediumblue: '0000cd', mediumorchid: 'ba55d3',
	mediumpurple: '9370db', mediumseagreen: '3cb371', mediumslateblue: '7b68ee', mediumspringgreen: '00fa9a',
	mediumturquoise: '48d1cc', mediumvioletred: 'c71585', midnightblue: '191970', mintcream: 'f5fffa',
	mistyrose: 'ffe4e1', moccasin: 'ffe4b5', navajowhite: 'ffdead', navy: '000080', oldlace: 'fdf5e6',
	olive: '808000', olivedrab: '6b8e23', orange: 'ffa500', orangered: 'ff4500', orchid: 'da70d6',
	palegoldenrod: 'eee8aa', palegreen: '98fb98', paleturquoise: 'afeeee', palevioletred: 'db7093',
	papayawhip: 'ffefd5', peachpuff: 'ffdab9', peru: 'cd853f', pink: 'ffc0cb', plum: 'dda0dd',
	powderblue: 'b0e0e6', purple: '800080', rebeccapurple: '663399', red: 'ff0000', rosybrown: 'bc8f8f',
	royalblue: '4169e1', saddlebrown: '8b4513', salmon: 'fa8072', sandybrown: 'f4a460', seagreen: '2e8b57',
	seashell: 'fff5ee', sienna: 'a0522d', silver: 'c0c0c0', skyblue: '87ceeb', slateblue: '6a5acd',
	slategray: '708090', slategrey: '708090', snow: 'fffafa', springgreen: '00ff7f', steelblue: '4682b4',
	tan: 'd2b48c', teal: '008080', thistle: 'd8bfd8', tomato: 'ff6347', turquoise: '40e0d0', violet: 'ee82ee',
	wheat: 'f5deb3', white: 'ffffff', whitesmoke: 'f5f5f5', yellow: 'ffff00', yellowgreen: '9acd32'
};

/** Any colour this file can do arithmetic on: hex, `rgb()`, `hsl()`, `oklch()`, `oklab()`, `color-mix()`, `transparent` and CSS named colours. */
export function parse_color(color: string): Rgba | null {
	color = color.trim().toLowerCase();
	if (color === 'transparent') return [0, 0, 0, 0];
	const named = Object.hasOwn(NAMED_COLORS, color) ? `#${NAMED_COLORS[color]}` : color;
	const hex = /^#([0-9a-f]{3,8})$/.exec(named);
	if (hex) {
		let digits = hex[1];
		if (digits.length === 5 || digits.length === 7) return null;
		if (digits.length <= 4) digits = [...digits].map((d) => d + d).join('');
		const [r, g, b, a = 255] = digits.match(/../g)!.map((pair) => parseInt(pair, 16));
		return [r / 255, g / 255, b / 255, a / 255];
	}
	const call = /^([a-z-]+)\(/.exec(color);
	if (!call) return null;
	const [args, end] = args_at(color, call[1].length);
	if (end !== color.length) return null;
	if (call[1] === 'color-mix') return mix(args);
	const parsed = channels(args);
	if (parsed === null) return null;
	const [[x, y, z], alpha] = parsed;
	const a = num(alpha);
	if (!Number.isFinite(a)) return null;
	const ca = clamp01(a);
	switch (call[1]) {
		case 'rgb':
		case 'rgba': {
			const [r, g, b] = [num(x, 255) / 255, num(y, 255) / 255, num(z, 255) / 255];
			return Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b) ? [r, g, b, ca] : null;
		}
		case 'hsl':
		case 'hsla': {
			const h = hue_deg(x);
			const s = num(y.endsWith('%') ? y : `${y}%`);
			const l = num(z.endsWith('%') ? z : `${z}%`);
			return h !== null && Number.isFinite(s) && Number.isFinite(l) ? [...hsl_to_rgb(h, s, l), ca] : null;
		}
		case 'oklab': {
			const [l, la, lb] = [num(x), num(y, 0.4), num(z, 0.4)];
			return Number.isFinite(l) && Number.isFinite(la) && Number.isFinite(lb) ? [...oklab_to_rgb(l, la, lb), ca] : null;
		}
		case 'oklch': {
			const l = num(x);
			const chroma = num(y, 0.4);
			const deg = hue_deg(z);
			if (deg === null || !Number.isFinite(l) || !Number.isFinite(chroma)) return null;
			const hue = (deg * Math.PI) / 180;
			return [...oklab_to_rgb(l, chroma * Math.cos(hue), chroma * Math.sin(hue)), ca];
		}
	}
	return null;
}

const HUE_METHODS = new Set(['shorter', 'longer', 'increasing', 'decreasing']);
const MIX_SPACES = new Set(['srgb', 'oklab', 'oklch']);

function parse_color_space(tokens: string[]): 'srgb' | 'oklab' | null {
	if (tokens.length === 0 || !MIX_SPACES.has(tokens[0])) return null;
	if (tokens.length === 1) return tokens[0] === 'srgb' ? 'srgb' : 'oklab';
	if (tokens[0] === 'oklch' && tokens.length === 3 && HUE_METHODS.has(tokens[1]) && tokens[2] === 'hue') return 'oklab';
	return null;
}

/**
 * `color-mix(in <space>, A [p], B [q])` for `srgb`, `oklab` and `oklch`, with CSS's percentage
 * normalisation and premultiplied alpha. `oklch` mixes as rectangular `oklab`, which only differs
 * in the hue path between two saturated colours; other spaces are rejected as null.
 */
function mix(args: string): Rgba | null {
	const [space, ...colors] = split_top(args, ',');
	const space_tokens = space.trim().split(/\s+/);
	if (space_tokens[0] !== 'in' || colors.length !== 2) return null;
	const method = parse_color_space(space_tokens.slice(1));
	if (method === null) return null;
	const stops = colors.map((stop) => {
		const after = /^(.*?)\s+([\d.]+)%$/.exec(stop);
		const before = /^([\d.]+)%\s+(.*)$/.exec(stop);
		const [color, p] = after ? [after[1], after[2]] : before ? [before[2], before[1]] : [stop, null];
		return { color: parse_color(color), p: p === null ? null : parseFloat(p) / 100 };
	});
	const [a, b] = stops;
	if (!a.color || !b.color) return null;
	let p1 = a.p ?? (b.p === null ? 0.5 : 1 - b.p);
	let p2 = b.p ?? 1 - p1;
	const sum = p1 + p2;
	if (sum === 0) return null;
	const alpha_scale = Math.min(1, sum);
	[p1, p2] = [p1 / sum, p2 / sum];

	const lab = method === 'oklab';
	const to_space = (c: Rgba) => (lab ? rgb_to_oklab(c[0], c[1], c[2]) : [c[0], c[1], c[2]]);
	const [ca, cb] = [to_space(a.color), to_space(b.color)];
	const alpha = a.color[3] * p1 + b.color[3] * p2;
	if (alpha === 0) return [0, 0, 0, 0];
	const mixed = [0, 1, 2].map((i) => (ca[i] * a.color![3] * p1 + cb[i] * b.color![3] * p2) / alpha);
	const rgb = lab ? oklab_to_rgb(mixed[0], mixed[1], mixed[2]) : (mixed.map(clamp01) as [number, number, number]);
	return [...rgb, alpha * alpha_scale];
}

const byte = (c: number) => Math.round(clamp01(c) * 255).toString(16).padStart(2, '0');

export const to_hex = ([r, g, b, a]: Rgba) => `#${byte(r)}${byte(g)}${byte(b)}${a < 1 ? byte(a) : ''}`;

/** Rewrites every colour GPUI can't parse itself (`oklch()`, `oklab()`, `color-mix()`) as hex, in place. */
export function convert_colors(value: string): string {
	for (const m of [...value.matchAll(/(?<![\w-])(?:oklch|oklab|color-mix)\(/gi)].reverse()) {
		const open = m.index + m[0].length - 1;
		const [, end] = args_at(value, open);
		if (end === -1) continue;
		const color = parse_color(value.slice(m.index, end));
		if (color) value = value.slice(0, m.index) + to_hex(color) + value.slice(end);
	}
	return value;
}

// --- box-shadow --------------------------------------------------------------

const LENGTH = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem)?$/i;
const px = (token: string) => (/rem$/i.test(token) ? parseFloat(token) * 16 : parseFloat(token));

function split_commas_raw(value: string): string[] {
	const parts: string[] = [];
	let depth = 0;
	let start = 0;
	for (let i = 0; i < value.length; i++) {
		const c = value[i];
		if (c === '(') depth++;
		else if (c === ')') depth--;
		else if (depth === 0 && c === ',') {
			parts.push(value.slice(start, i).trim());
			start = i + 1;
		}
	}
	parts.push(value.slice(start).trim());
	return parts;
}

/**
 * `none` or a comma list of `[inset] x y [blur [spread]] [color]`. A layer that paints nothing
 * (Tailwind's `0 0 #0000` placeholders) is left out; null means a layer couldn't be read.
 */
export function parse_box_shadow(value: string): BoxShadow[] | null {
	if (value.trim().toLowerCase() === 'none') return [];
	const layers = split_commas_raw(value);
	if (layers.some((layer) => layer === '')) return null;
	const shadows: BoxShadow[] = [];
	for (const layer of layers) {
		const lengths: number[] = [];
		let inset = false;
		let color: Rgba | null = null;
		let reading_lengths = false;
		let lengths_done = false;
		for (const token of split_top(layer, ' ')) {
			if (token.toLowerCase() === 'inset') {
				if (inset || reading_lengths) return null;
				inset = true;
			} else if (LENGTH.test(token)) {
				if (lengths_done) return null;
				reading_lengths = true;
				lengths.push(px(token));
			} else if (color !== null) return null;
			// GPUI has no current colour to hand a shadow, so `currentcolor` reads as the CSS default text colour.
			else {
				if (reading_lengths) lengths_done = true;
				color = token.toLowerCase() === 'currentcolor' ? [0, 0, 0, 1] : parse_color(token);
				if (color === null) return null;
			}
		}
		if (lengths.length < 2 || lengths.length > 4) return null;
		const [offsetX, offsetY, blurRadius = 0, spreadRadius = 0] = lengths;
		if (blurRadius < 0) return null;
		color ??= [0, 0, 0, 1];
		if (color[3] === 0 || (offsetX === 0 && offsetY === 0 && blurRadius === 0 && spreadRadius === 0)) continue;
		shadows.push({ offsetX, offsetY, blurRadius, spreadRadius, color: to_hex(color), ...(inset && { inset }) });
	}
	return shadows;
}

// --- linear-gradient() -------------------------------------------------------

const SIDES: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };

function angle(token: string): number | null {
	const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(deg|turn|rad|grad)?$/i.exec(token);
	if (!m) return null;
	const n = parseFloat(m[1]);
	switch (m[2]?.toLowerCase()) {
		case 'turn':
			return n * 360;
		case 'rad':
			return (n * 180) / Math.PI;
		case 'grad':
			return n * 0.9;
		default:
			return m[2] || n === 0 ? n : null;
	}
}

/** `to right`, `to top left` and so on; a corner is read as the 45° diagonal. */
function side_angle(words: string[]): number | null {
	const angles = words.map((w) => SIDES[w]);
	if (angles.length === 0 || angles.length > 2 || angles.some((a) => a === undefined)) return null;
	if (angles.length === 1) return angles[0];
	const [a, b] = angles.sort((x, y) => x - y);
	if (b - a === 0 || b - a === 180) return null;
	return b - a === 270 ? 315 : (a + b) / 2;
}

export type Gradient = LinearGradientBackground & { dropped_stops: number };

/**
 * `linear-gradient([<angle> | to <side>] [in <space>], <stop>, <stop>...)`. GPUI paints two stops,
 * so with more the first and last are kept and `dropped_stops` says how many went.
 */
export function parse_linear_gradient(value: string): Gradient | null {
	const trimmed = value.trim();
	const m = /^(?:repeating-)?linear-gradient\(/i.exec(trimmed);
	if (!m || /^repeating-/i.test(m[0])) return null;
	const [args, end] = args_at(trimmed, m[0].length - 1);
	if (end !== trimmed.length) return null;
	const parts = split_commas_raw(args);
	if (parts.length === 0 || parts.some((p) => p === '')) return null;

	let degrees = 180;
	let colorSpace: LinearGradientBackground['colorSpace'];
	const first = parts[0].toLowerCase().split(/\s+/);
	const space_at = first.indexOf('in');
	let direction: string[];
	let space_tokens: string[];
	if (space_at === 0) {
		const dir_at = first.findIndex((t, i) => i > 1 && (t === 'to' || angle(t) !== null));
		if (dir_at === -1) {
			space_tokens = first.slice(1);
			direction = [];
		} else {
			space_tokens = first.slice(1, dir_at);
			direction = first.slice(dir_at);
		}
	} else {
		direction = space_at === -1 ? first : first.slice(0, space_at);
		space_tokens = space_at === -1 ? [] : first.slice(space_at + 1);
	}
	if (space_at !== -1) {
		const parsed_space = parse_color_space(space_tokens);
		if (parsed_space === null) return null;
		colorSpace = parsed_space;
	}
	const is_direction = colorSpace !== undefined || direction[0] === 'to' || (direction.length === 1 && angle(direction[0]) !== null);
	if (is_direction) {
		parts.shift();
		if (direction.length > 0) {
			const read = direction[0] === 'to' ? side_angle(direction.slice(1)) : direction.length === 1 ? angle(direction[0]) : null;
			if (read === null) return null;
			degrees = read;
		}
	}

	const stops = parts.map((part) => {
		const tokens = split_top(part, ' ');
		const position = tokens.length > 1 && /^[+-]?(?:\d+\.?\d*|\.\d+)%$/.test(tokens.at(-1)!) ? parseFloat(tokens.pop()!) / 100 : null;
		return { color: parse_color(tokens.join(' ')), position };
	});
	if (stops.length < 2 || stops.some((s) => s.color === null || (s.position !== null && !Number.isFinite(s.position)))) return null;
	const [from, to] = [stops[0], stops.at(-1)!];
	return {
		type: 'linear-gradient',
		angle: degrees,
		stops: [
			{ color: to_hex(from.color!), position: clamp01(from.position ?? 0) },
			{ color: to_hex(to.color!), position: clamp01(to.position ?? 1) }
		],
		...(colorSpace && { colorSpace }),
		dropped_stops: stops.length - 2
	};
}
