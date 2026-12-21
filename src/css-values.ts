/**
 * CSS value syntax GPUI has a field for but no parser: the math functions, the `color-mix()` Tailwind writes,
 * `box-shadow` and a two-stop `linear-gradient()`. Native parses every colour itself (csscolorparser, relative
 * colours included), so colours pass through as written. style.ts calls these after `var()`s resolve.
 */

import { calcFromComponentValues, mathFunctionNames } from '@csstools/css-calc';
import {
	isFunctionNode,
	isSimpleBlockNode,
	isTokenNode,
	isWhiteSpaceOrCommentNode,
	parseListOfComponentValues,
	type ComponentValue,
	type FunctionNode
} from '@csstools/css-parser-algorithms';
import { isTokenComma, isTokenDimension, isTokenHash, isTokenIdent, isTokenNumber, isTokenPercentage, mutateUnit, tokenize } from '@csstools/css-tokenizer';
import type { BoxShadow, LinearGradientBackground } from '@gpuix/native/host';

const components = (value: string) => parseListOfComponentValues(tokenize({ css: value }));
const text = (nodes: ComponentValue[]) => nodes.map(String).join('');
const solid = (nodes: ComponentValue[]) => nodes.filter((node) => !isWhiteSpaceOrCommentNode(node));

function split_commas(nodes: ComponentValue[]): ComponentValue[][] {
	const parts: ComponentValue[][] = [[]];
	for (const node of nodes) {
		if (isTokenNode(node) && isTokenComma(node.value)) parts.push([]);
		else parts[parts.length - 1].push(node);
	}
	return parts;
}

/** Splits on commas, or on whitespace for ' ', outside parentheses and strings. */
export function split_top(value: string, sep: ',' | ' '): string[] {
	const nodes = components(value);
	const parts = sep === ',' ? split_commas(nodes).map((part) => text(part).trim()) : solid(nodes).map(String);
	return parts.filter((part) => part !== '');
}

const ident = (node: ComponentValue | undefined) => (node && isTokenNode(node) && isTokenIdent(node.value) ? node.value[4].value.toLowerCase() : null);

/** The colour functions native 0.11's csscolorparser paints; `color()` is not among them. */
const COLOR_FUNCTIONS = new Set(['rgb', 'rgba', 'hsl', 'hsla', 'hwb', 'lab', 'lch', 'oklab', 'oklch']);

/** Idents that are never a colour, though a malformed gradient or shadow puts them where one goes. */
const NOT_COLORS = new Set(['to', 'in', 'none', 'auto', 'inherit', 'initial', 'unset', 'revert', 'revert-layer']);

/** A colour by its shape alone: a name or hash native judges itself, or a colour function, never a `calc()` left unsolved. */
const is_color = (node: ComponentValue) =>
	isFunctionNode(node)
		? COLOR_FUNCTIONS.has(node.getName().toLowerCase())
		: isTokenNode(node) && (isTokenHash(node.value) || (isTokenIdent(node.value) && !NOT_COLORS.has(node.value[4].value.toLowerCase())));

const percentage = (node: ComponentValue | undefined) => (node && isTokenNode(node) && isTokenPercentage(node.value) ? node.value[4].value / 100 : null);

// --- calc() ------------------------------------------------------------------

/** Stands in for `infinity`, which Tailwind's `rounded-full` multiplies by 1px: GPUI clamps a radius to the box anyway. */
const INFINITY_PX = 9999;
const INFINITE = /calc\(\s*([+-]?)infinity\s*\*\s*1px\s*\)/gi;

const MATH = new RegExp(`(?<![\\w-])(?:${[...mathFunctionNames].join('|')})\\(`, 'i');

export const has_math = (value: string) => MATH.test(value);

/** GPUI's rem is 16 px, and only a math function needs it worked out here: `coerce` reads a bare `rem` itself. */
function rem_to_px(nodes: ComponentValue[], in_math: boolean) {
	for (const node of nodes) {
		if (isFunctionNode(node)) rem_to_px(node.value, in_math || mathFunctionNames.has(node.getName().toLowerCase()));
		else if (isSimpleBlockNode(node)) rem_to_px(node.value, in_math);
		else if (in_math && isTokenNode(node) && isTokenDimension(node.value) && node.value[4].unit.toLowerCase() === 'rem') {
			node.value[4].value = +(node.value[4].value * 16).toFixed(4);
			mutateUnit(node.value, 'px');
		}
	}
}

/** Works out every math function it can; one it can't (`calc(100% - 1px)` needs a layout) stays as written for the value check to drop. */
export function evaluate_math(value: string): string {
	const nodes = components(value);
	rem_to_px(nodes, false);
	const [solved] = calcFromComponentValues([nodes], { precision: 4, toCanonicalUnits: true });
	return text(solved).replace(INFINITE, (_, sign: string) => `${sign === '-' ? '-' : ''}${INFINITY_PX}px`);
}

// --- color-mix() -------------------------------------------------------------

const POLAR_SPACES = new Set(['hsl', 'hwb', 'lch', 'oklch']);
const MIX_SPACES = new Set(['srgb', 'srgb-linear', 'display-p3', 'a98-rgb', 'prophoto-rgb', 'rec2020', 'lab', 'oklab', 'xyz', 'xyz-d50', 'xyz-d65', ...POLAR_SPACES]);
const HUE_METHODS = new Set(['shorter', 'longer', 'increasing', 'decreasing']);

/** `in <space>`, or `in <polar space> <method> hue`. */
function is_interpolation(nodes: ComponentValue[]): boolean {
	const [word, space, method, hue, ...rest] = nodes.map(ident);
	if (word !== 'in' || !MIX_SPACES.has(space ?? '') || rest.length > 0) return false;
	return method === undefined || (POLAR_SPACES.has(space!) && HUE_METHODS.has(method ?? '') && hue === 'hue');
}

type MixStop = { color: ComponentValue; p: number | null };

function mix_stop(nodes: ComponentValue[]): MixStop | null {
	if (nodes.length === 1) return is_color(nodes[0]) ? { color: nodes[0], p: null } : null;
	if (nodes.length !== 2) return null;
	const [a, b] = nodes;
	const [pa, pb] = [percentage(a), percentage(b)];
	if (pa === null && pb !== null && is_color(a)) return { color: a, p: pb };
	if (pb === null && pa !== null && is_color(b)) return { color: b, p: pa };
	return null;
}

/**
 * A colour mixed with `transparent`, in any space, is that colour with its alpha scaled (CSS mixes premultiplied, and
 * `transparent` has no hue), so it becomes relative colour syntax native reads. Null for any other mix.
 */
function faded(mix: FunctionNode): string | null {
	const [space, ...stops] = split_commas(mix.value).map(solid);
	if (stops.length !== 2 || !is_interpolation(space)) return null;
	const [a, b] = stops.map(mix_stop);
	if (a === null || b === null) return null;
	const clear = (stop: MixStop) => ident(stop.color) === 'transparent';
	const p1 = a.p ?? (b.p === null ? 0.5 : 1 - b.p);
	const p2 = b.p ?? 1 - p1;
	if (p1 < 0 || p2 < 0 || p1 > 1 || p2 > 1 || p1 + p2 === 0) return null;
	// Tailwind's `shadow-transparent` and `shadow-x/0` fade a colour that is already `transparent`.
	if (clear(a) && clear(b)) return 'transparent';
	if (!clear(a) && !clear(b)) return null;
	const [color, p] = clear(a) ? [b.color, p2] : [a.color, p1];
	// CSS scales the percentages to a sum of 100%, and one under 100% fades the result by that much more.
	const alpha = (p / (p1 + p2)) * Math.min(1, p1 + p2);
	if (alpha >= 1) return String(color);
	if (alpha <= 0) return 'transparent';
	return `oklab(from ${color} l a b / calc(alpha * ${+alpha.toFixed(4)}))`;
}

function fade(nodes: ComponentValue[]): ComponentValue[] {
	return nodes.flatMap((node) => {
		if (!isFunctionNode(node) && !isSimpleBlockNode(node)) return [node];
		node.value = fade(node.value);
		if (!isFunctionNode(node) || node.getName().toLowerCase() !== 'color-mix') return [node];
		const color = faded(node);
		return color === null ? [node] : components(color);
	});
}

/** Rewrites every `color-mix()` with `transparent` in place, innermost first; any other mix stays as written. */
export const fade_color_mix = (value: string) => text(fade(components(value)));

// --- box-shadow --------------------------------------------------------------

function length(node: ComponentValue): number | null {
	if (!isTokenNode(node)) return null;
	const token = node.value;
	if (isTokenNumber(token)) return token[4].value === 0 ? 0 : null;
	if (!isTokenDimension(token)) return null;
	const unit = token[4].unit.toLowerCase();
	return unit === 'px' ? token[4].value : unit === 'rem' ? token[4].value * 16 : null;
}

/**
 * `none` or a comma list of `[inset] x y [blur [spread]] [color]`, in any order but with the lengths together. A layer
 * that paints nothing (Tailwind's `0 0 #0000` placeholders) is left out; null means a layer couldn't be read.
 */
export function parse_box_shadow(value: string): BoxShadow[] | null {
	const layers = split_commas(components(value)).map(solid);
	if (layers.length === 1 && layers[0].length === 1 && ident(layers[0][0]) === 'none') return [];
	const shadows: BoxShadow[] = [];
	for (const layer of layers) {
		const lengths: number[] = [];
		let inset = false;
		let color: string | null = null;
		let lengths_done = false;
		for (const node of layer) {
			const px = length(node);
			if (px !== null) {
				if (lengths_done) return null;
				lengths.push(px);
				continue;
			}
			if (lengths.length > 0) lengths_done = true;
			if (ident(node) === 'inset') {
				if (inset) return null;
				inset = true;
			} else if (is_color(node) && color === null) color = String(node);
			else return null;
		}
		if (lengths.length < 2 || lengths.length > 4) return null;
		const [offsetX, offsetY, blurRadius = 0, spreadRadius = 0] = lengths;
		if (blurRadius < 0) return null;
		if ((offsetX === 0 && offsetY === 0 && blurRadius === 0 && spreadRadius === 0) || color?.toLowerCase() === 'transparent') continue;
		// GPUI has no current colour to hand a shadow, so `currentcolor`, faded or not, and a shadow naming no colour, paint black.
		color = color === null ? '#000000' : color.replace(/(?<![\w-])currentcolor(?![\w-])/gi, '#000000');
		shadows.push({ offsetX, offsetY, blurRadius, spreadRadius, color, ...(inset && { inset }) });
	}
	// CSS paints the first shadow on top, native the last.
	return shadows.reverse();
}

// --- linear-gradient() -------------------------------------------------------

const SIDES: Record<string, number> = { top: 0, right: 90, bottom: 180, left: 270 };
const DEGREES: Record<string, number> = { deg: 1, grad: 0.9, rad: 180 / Math.PI, turn: 360 };

function angle(node: ComponentValue): number | null {
	if (!isTokenNode(node)) return null;
	const token = node.value;
	if (isTokenNumber(token)) return token[4].value === 0 ? 0 : null;
	if (!isTokenDimension(token)) return null;
	const per = DEGREES[token[4].unit.toLowerCase()];
	return per === undefined ? null : token[4].value * per;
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

/** GPUI interpolates in `srgb` or `oklab`; `oklch` differs from `oklab` only in the hue path, so it is read as that. */
function color_space(words: string[]): 'srgb' | 'oklab' | null {
	if (words.length === 1 && (words[0] === 'srgb' || words[0] === 'oklab' || words[0] === 'oklch')) return words[0] === 'srgb' ? 'srgb' : 'oklab';
	if (words.length === 3 && words[0] === 'oklch' && HUE_METHODS.has(words[1]) && words[2] === 'hue') return 'oklab';
	return null;
}

/** The first argument when it is `[<angle> | to <side>] || in <space>`, or null when it is not (and may be a stop). */
function gradient_line(nodes: ComponentValue[]): { degrees?: number; colorSpace?: 'srgb' | 'oklab' } | null {
	const line: { degrees?: number; colorSpace?: 'srgb' | 'oklab' } = {};
	for (let i = 0; i < nodes.length; ) {
		const word = ident(nodes[i]);
		const words: string[] = [];
		if (word === 'in' && line.colorSpace === undefined) {
			for (i++; ident(nodes[i]) !== null && ident(nodes[i]) !== 'to'; i++) words.push(ident(nodes[i])!);
			const space = color_space(words);
			if (space === null) return null;
			line.colorSpace = space;
		} else if (word === 'to' && line.degrees === undefined) {
			for (i++; ident(nodes[i]) !== null && ident(nodes[i]) !== 'in'; i++) words.push(ident(nodes[i])!);
			const read = side_angle(words);
			if (read === null) return null;
			line.degrees = read;
		} else if (line.degrees === undefined && angle(nodes[i]) !== null) {
			line.degrees = angle(nodes[i++])!;
		} else return null;
	}
	return line;
}

export type Gradient = LinearGradientBackground & { dropped_stops: number };

/**
 * `linear-gradient([<angle> | to <side>] [in <space>], <color> [<percentage>], ...)`. GPUI paints two stops,
 * so with more the first and last are kept and `dropped_stops` says how many went.
 */
export function parse_linear_gradient(value: string): Gradient | null {
	const [fn, ...rest] = solid(components(value));
	if (rest.length > 0 || !fn || !isFunctionNode(fn) || fn.getName().toLowerCase() !== 'linear-gradient') return null;
	const parts = split_commas(fn.value).map(solid);
	if (parts.some((part) => part.length === 0)) return null;
	const line = gradient_line(parts[0]);
	if (line !== null) parts.shift();

	const stops = parts.map(([color, position, ...more]) =>
		more.length === 0 && is_color(color) && (position === undefined || percentage(position) !== null) ? { color: String(color), position: percentage(position) } : null
	);
	if (stops.length < 2 || stops.some((stop) => stop === null)) return null;
	const [from, to] = [stops[0]!, stops[stops.length - 1]!];
	// CSS moves a stop placed before an earlier one up to it, so a middle stop can move the last one too.
	let last = from.position ?? 0;
	for (const stop of stops.slice(1, -1)) if (stop!.position !== null) last = Math.max(last, stop!.position);
	const clamp01 = (n: number) => Math.min(1, Math.max(0, n));
	return {
		type: 'linear-gradient',
		angle: line?.degrees ?? 180,
		stops: [
			{ color: from.color, position: clamp01(from.position ?? 0) },
			{ color: to.color, position: clamp01(Math.max(last, to.position ?? 1)) }
		],
		...(line?.colorSpace && { colorSpace: line.colorSpace }),
		dropped_stops: stops.length - 2
	};
}
