/**
 * CSS value syntax GPUI has a field for but no parser: `calc()` and its relatives, the colour
 * spaces Tailwind v4 and shadcn write in (`oklch()`, `oklab()`, `color-mix()`), `box-shadow` and a
 * two-stop `linear-gradient()`. Everything here is pure, so style.ts calls it after `var()`s resolve.
 */

import type { BoxShadow, LinearGradientBackground } from '@gpuix/native/host';

/** The argument list of the call whose `(` is at `open`, and the index just past its `)`. */
export function args_at(value: string, open: number): [string, number] {
	let depth = 0;
	for (let i = open; i < value.length; i++) {
		if (value[i] === '(') depth++;
		else if (value[i] === ')' && --depth === 0) return [value.slice(open + 1, i), i + 1];
	}
	return [value.slice(open + 1), value.length];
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
	return i === tokens.length ? result : null;
}

const format = ({ n, unit }: Quantity) => `${+n.toFixed(4)}${unit}`;

const MATH = /\b(calc|min|max|clamp)\(/gi;

/**
 * Works out every `calc()`, `min()`, `max()` and `clamp()` it can, innermost first. One it can't
 * (mixed units, `%` against px) stays as written, for the value check to drop.
 */
export function evaluate_math(value: string): string {
	for (;;) {
		let last: RegExpExecArray | null = null;
		for (const m of value.matchAll(MATH)) {
			// The innermost call is the last one whose arguments hold no other call.
			const [args] = args_at(value, m.index + m[1].length);
			if (!/\b(?:calc|min|max|clamp)\(/i.test(args)) last = m as RegExpExecArray;
		}
		if (last === null) return value;
		const name = last[1].toLowerCase();
		const [args, end] = args_at(value, last.index + last[1].length);
		const parts = (name === 'calc' ? [args] : split_top(args, ',')).map(evaluate);
		let result: Quantity | null = null;
		if (parts.every((p) => p !== null) && parts.every((p) => p!.unit === parts[0]!.unit || p!.n === 0)) {
			const ns = parts.map((p) => p!.n);
			const unit = parts.find((p) => p!.unit)?.unit ?? '';
			if (name === 'calc') result = parts[0];
			else if (name === 'min') result = { n: Math.min(...ns), unit };
			else if (name === 'max') result = { n: Math.max(...ns), unit };
			else if (ns.length === 3) result = { n: Math.min(Math.max(ns[0], ns[1]), ns[2]), unit };
		}
		if (result === null) return value;
		value = value.slice(0, last.index) + format(result) + value.slice(end);
	}
}

// --- colours -----------------------------------------------------------------

/** Straight (not premultiplied) sRGB, every channel 0 to 1. */
type Rgba = [r: number, g: number, b: number, a: number];

const num = (part: string, percent_of = 1) => (part.endsWith('%') ? (parseFloat(part) / 100) * percent_of : parseFloat(part));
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

function hsl_to_rgb(h: number, s: number, l: number): [number, number, number] {
	const f = (n: number) => {
		const k = (n + h / 30) % 12;
		return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
	};
	return [f(0), f(8), f(4)];
}

/** `r g b / a` and the legacy `r, g, b, a` both. */
function channels(args: string): [string[], string] {
	const [main, alpha] = args.split('/').map((s) => s.trim());
	const parts = main.includes(',') ? main.split(',').map((s) => s.trim()) : main.split(/\s+/);
	return [parts.slice(0, 3), alpha ?? parts[3] ?? '1'];
}

/** Any colour this file can do arithmetic on: hex, `rgb()`, `hsl()`, `oklch()`, `oklab()`, `color-mix()`, `transparent`, `black`, `white`. */
export function parse_color(color: string): Rgba | null {
	color = color.trim().toLowerCase();
	if (color === 'transparent') return [0, 0, 0, 0];
	if (color === 'black') return [0, 0, 0, 1];
	if (color === 'white') return [1, 1, 1, 1];
	const hex = /^#([0-9a-f]{3,8})$/.exec(color);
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
	const [[x, y, z], alpha] = channels(args);
	if (z === undefined) return null;
	const a = clamp01(num(alpha));
	switch (call[1]) {
		case 'rgb':
		case 'rgba':
			return [num(x, 255) / 255, num(y, 255) / 255, num(z, 255) / 255, a];
		case 'hsl':
		case 'hsla':
			return [...hsl_to_rgb(parseFloat(x), num(y.endsWith('%') ? y : `${y}%`), num(z.endsWith('%') ? z : `${z}%`)), a];
		case 'oklab':
			return [...oklab_to_rgb(num(x), num(y, 0.4), num(z, 0.4)), a];
		case 'oklch': {
			const hue = (parseFloat(z) * Math.PI) / 180;
			const chroma = num(y, 0.4);
			return [...oklab_to_rgb(num(x), chroma * Math.cos(hue), chroma * Math.sin(hue)), a];
		}
	}
	return null;
}

/**
 * `color-mix(in <space>, A [p], B [q])`, with CSS's percentage normalisation and premultiplied
 * alpha. Polar spaces mix as their rectangular twin (`oklch` as `oklab`), which only differs in
 * the hue path between two saturated colours.
 */
function mix(args: string): Rgba | null {
	const [space, ...colors] = split_top(args, ',');
	const method = /^in\s+([a-z-]+)/.exec(space)?.[1];
	if (!method || colors.length !== 2) return null;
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

	const lab = method.startsWith('ok');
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
	for (const m of [...value.matchAll(/\b(?:oklch|oklab|color-mix)\(/gi)].reverse()) {
		const open = m.index + m[0].length - 1;
		const [, end] = args_at(value, open);
		const color = parse_color(value.slice(m.index, end));
		if (color) value = value.slice(0, m.index) + to_hex(color) + value.slice(end);
	}
	return value;
}

// --- box-shadow --------------------------------------------------------------

const LENGTH = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem)?$/i;
const px = (token: string) => (/rem$/i.test(token) ? parseFloat(token) * 16 : parseFloat(token));

/**
 * `none` or a comma list of `[inset] x y [blur [spread]] [color]`. A layer that paints nothing
 * (Tailwind's `0 0 #0000` placeholders) is left out; null means a layer couldn't be read.
 */
export function parse_box_shadow(value: string): BoxShadow[] | null {
	if (value.trim() === 'none') return [];
	const shadows: BoxShadow[] = [];
	for (const layer of split_top(value, ',')) {
		const lengths: number[] = [];
		let inset = false;
		let color: Rgba | null = null;
		for (const token of split_top(layer, ' ')) {
			if (token.toLowerCase() === 'inset') inset = true;
			else if (LENGTH.test(token)) lengths.push(px(token));
			else if (color !== null) return null;
			// GPUI has no current colour to hand a shadow, so `currentcolor` reads as the CSS default text colour.
			else {
				color = token.toLowerCase() === 'currentcolor' ? [0, 0, 0, 1] : parse_color(token);
				if (color === null) return null;
			}
		}
		if (lengths.length < 2 || lengths.length > 4) return null;
		const [offsetX, offsetY, blurRadius = 0, spreadRadius = 0] = lengths;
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
	return b - a === 270 ? 315 : (a + b) / 2;
}

export type Gradient = LinearGradientBackground & { dropped_stops: number };

/**
 * `linear-gradient([<angle> | to <side>] [in <space>], <stop>, <stop>...)`. GPUI paints two stops,
 * so with more the first and last are kept and `dropped_stops` says how many went.
 */
export function parse_linear_gradient(value: string): Gradient | null {
	const m = /^(?:repeating-)?linear-gradient\(/i.exec(value.trim());
	if (!m || m[0].startsWith('repeating')) return null;
	const [args, end] = args_at(value.trim(), m[0].length - 1);
	if (end !== value.trim().length) return null;
	const parts = split_top(args, ',');

	let degrees = 180;
	let colorSpace: LinearGradientBackground['colorSpace'];
	const first = parts[0].toLowerCase().split(/\s+/);
	const space_at = first.indexOf('in');
	const direction = space_at === -1 ? first : first.slice(0, space_at);
	const space = space_at === -1 ? null : first[space_at + 1];
	const is_direction = space !== null || direction[0] === 'to' || (direction.length === 1 && angle(direction[0]) !== null);
	if (is_direction) {
		parts.shift();
		if (direction.length > 0) {
			const read = direction[0] === 'to' ? side_angle(direction.slice(1)) : direction.length === 1 ? angle(direction[0]) : null;
			if (read === null) return null;
			degrees = read;
		}
		if (space) colorSpace = space.startsWith('ok') ? 'oklab' : 'srgb';
	}

	const stops = parts.map((part) => {
		const tokens = split_top(part, ' ');
		const position = tokens.length > 1 && /%$/.test(tokens.at(-1)!) ? parseFloat(tokens.pop()!) / 100 : null;
		return { color: parse_color(tokens.join(' ')), position };
	});
	if (stops.length < 2 || stops.some((s) => s.color === null)) return null;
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
