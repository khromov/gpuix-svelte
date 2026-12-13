/**
 * `<input type>` on GPUI, whose native input has no type: the number grammar and stepping, the
 * password mask, and a mirror of what native does with each `value` the renderer sends it.
 */

/** Types that are a text field as they stand, with no validation. */
const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel']);

export type FieldKind = 'text' | 'number' | 'password';

const warned_types = new Set<string>();

export function field_kind(type: unknown): FieldKind {
	const name = type == null || type === false ? '' : String(type).trim().toLowerCase();
	if (name === 'number' || name === 'password') return name;
	if (!TEXT_TYPES.has(name) && !warned_types.has(name)) {
		warned_types.add(name);
		console.warn(`[gpuix-svelte] <input type="${name}"> is not supported — rendering it as a text field.`);
	}
	return 'text';
}

/** HTML's valid floating-point number. */
const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;
/** Its prefixes, which typing can still finish: `-`, `1.`, `.`, `1e`, `1e-`. */
const NUMBER_SO_FAR = /^-?(?:\d+\.?\d*|\.\d*|(?:\d+(?:\.\d+)?|\.\d+)[eE][-+]?\d*)?$/;

export const number_so_far = (text: string) => NUMBER_SO_FAR.test(text);

/**
 * A number field's text once native reports `next`, keeping each character typed since `text` only if
 * the number can still be finished with it, as a browser refuses keystroke by keystroke; null when
 * nothing typed is kept.
 */
export function number_edit(text: string, next: string): string | null {
	if (number_so_far(next)) return next;
	let start = 0;
	while (start < text.length && start < next.length && text[start] === next[start]) start++;
	let end = 0;
	while (end < text.length - start && end < next.length - start && text.at(-1 - end) === next.at(-1 - end)) end++;
	const head = text.slice(0, start);
	const tail = text.slice(text.length - end);
	let kept = '';
	for (const char of next.slice(start, next.length - end)) if (number_so_far(head + kept + char + tail)) kept += char;
	return kept === '' ? null : head + kept + tail;
}

/** `valueAsNumber`: NaN for anything short of a finite number, as a browser has it. */
export function parse_number(text: string): number {
	if (!NUMBER.test(text)) return NaN;
	const number = Number(text);
	return Number.isFinite(number) ? number : NaN;
}

export interface StepRange {
	min: number | null;
	max: number | null;
	step: number | 'any';
}

const attr_number = (value: unknown) => {
	const number = typeof value === 'number' ? value : typeof value === 'string' ? parse_number(value.trim()) : NaN;
	return Number.isFinite(number) ? number : null;
};

export function step_range(min: unknown, max: unknown, step: unknown): StepRange {
	if (typeof step === 'string' && step.trim().toLowerCase() === 'any') return { min: attr_number(min), max: attr_number(max), step: 'any' };
	const size = attr_number(step);
	return { min: attr_number(min), max: attr_number(max), step: size !== null && size > 0 ? size : 1 };
}

function decimals(value: number) {
	const [mantissa, exponent = '0'] = String(Math.abs(value)).split('e');
	return Math.max(0, (mantissa.split('.')[1]?.length ?? 0) - Number(exponent));
}

/** Chrome's `StepMismatch`, whose tolerance keeps `0.3` on a `0.1` step from counting as off it. */
function off_step(value: number, base: number, size: number) {
	const distance = Math.abs(value - base);
	if (distance / 2 ** 53 > size) return false;
	const remainder = Math.abs(distance - size * Math.round(distance / size));
	const error = size / 2 ** 24;
	return error < remainder && remainder < size - error;
}

/**
 * ArrowUp (`direction` 1) or ArrowDown (-1) on a number field, as Chrome's spin button steps (HTML's
 * `stepUp()` with an empty or unparsable value taken as 0); null when the value stays as it is.
 */
export function step_number(text: string, direction: 1 | -1, { min, max, step }: StepRange): string | null {
	const any = step === 'any';
	const size = any ? 1 : step;
	const low = min ?? -Number.MAX_VALUE;
	const high = max ?? Number.MAX_VALUE;
	const base = min ?? 0;
	const before = parse_number(text);
	let current = before;
	if (Number.isNaN(current)) {
		current = 0;
		const diff = size * direction;
		if (current < low - diff) current = low - diff;
		if (current > high - diff) current = high - diff;
	}
	const shown = (value: number) => {
		const digits = Math.min(100, Math.max(decimals(size), decimals(base), decimals(current)));
		const next = String(Number(value.toFixed(digits)));
		return next === text ? null : next;
	};
	if (direction > 0 ? current < low : current > high) return String(direction > 0 ? low : high);
	if (direction > 0 ? current >= high : current <= low) return null;

	let top = base + Math.floor((high - base) / size) * size;
	if (top > high) top -= size;
	if (base - size === base || !Number.isFinite(base / size) || top < low) return null;

	const off = !any && off_step(current, base, size);
	let next = off ? base + (direction > 0 ? Math.ceil : Math.floor)((current - base) / size) * size : current + size * direction;
	if (!any && !off && Math.abs(next) < 1e21) next = base + Math.round((next - base) / size) * size;
	if (next > high) next = top;
	else if (next < low) next = base + Math.ceil((low - base) / size) * size;
	if (direction > 0 ? next < current : next > current) return null;
	return shown(next);
}

const BULLET = '•';
/** Ideographic variation selectors, which draw nothing: one after each bullet tells the bullets apart, so a deletion inside the run still says where it was. */
const TAG = 0xe0100;
/** Each mask takes the other half of the selectors from the one before, so text typed into one can't pass for text typed into the other. */
const HALF = 120;
const TAGGED = /[\u{E0100}-\u{E01EF}]/u;

/** What a password field shows for the code point at `index`. */
export const mask_cell = (index: number, half: 0 | 1 = 0) => BULLET + String.fromCodePoint(TAG + half * HALF + (index % HALF));
export const mask_cells = (length: number, half: 0 | 1 = 0) => Array.from({ length }, (_, index) => mask_cell(index, half));

/**
 * The password once native reports `next`. `shown` holds what native may be showing, each aligned with
 * `real`: what it showed at the last edit it reported, then every mask sent since, oldest first, since
 * a mask lands at a render JS doesn't see. Null when what changed carries a mask's selector (an undo,
 * or bullets pasted back), which no longer says what was typed.
 */
export function edit_password(shown: string[][], real: string[], next: string): { shown: string[][]; real: string[] } | null {
	for (let base = 0; base < shown.length; base++) {
		const cells = shown[base];
		let start = 0;
		let from = 0;
		while (start < cells.length && next.startsWith(cells[start], from)) from += cells[start++].length;
		let end = cells.length;
		let to = next.length;
		while (end > start && to - cells[end - 1].length >= from && next.endsWith(cells[end - 1], to)) to -= cells[--end].length;
		const typed = next.slice(from, to);
		if (TAGGED.test(typed)) continue;
		const added = Array.from(typed);
		return {
			shown: [[...cells.slice(0, start), ...added, ...cells.slice(end)], ...shown.slice(base + 1).map((mask) => resplice(mask, start, end, added.length))],
			real: [...real.slice(0, start), ...added, ...real.slice(end)]
		};
	}
	return null;
}

/** A mask still on its way when the password changed under it shows none of what was typed, and still shows what was deleted. */
function resplice(mask: string[], start: number, end: number, added: number) {
	const gone = mask.slice(start, end).join('');
	const next = [...mask.slice(0, start), ...Array<string>(added).fill(''), ...mask.slice(end)];
	if (start > 0) next[start - 1] += gone;
	else if (next.length > 0) next[0] = gone + next[0];
	return next;
}

/** What JS knows of a native input: the text it shows, the `value` it was last sent, and the texts it reported, which it takes a matching `value` for an echo of. */
export interface Mirror {
	shown: string;
	sent: string;
	echoes: string[];
}

/** Native's `pending_values` keeps this many. */
const ECHOES = 32;

export function heard(mirror: Mirror, text: string) {
	mirror.echoes.push(text);
	if (mirror.echoes.length > ECHOES) mirror.echoes.shift();
	mirror.shown = text;
}

/** Native 0.11 applies a `value` only once it differs from the last one sent and from every text it reported since. */
export function send(mirror: Mirror, value: string) {
	if (value === mirror.sent) return;
	mirror.sent = value;
	const echo = mirror.echoes.lastIndexOf(value);
	if (echo >= 0) {
		mirror.echoes.splice(0, echo + 1);
		return;
	}
	mirror.echoes = [];
	mirror.shown = value;
}

/**
 * The `value` to send so native shows `target`, or null once it does. Anything but `target` itself
 * clears the way without changing the text, and has to reach a render before the next value is sent.
 */
export function next_value(mirror: Mirror, target: string): string | null {
	// Sending what it shows, while that is still a pending echo, empties the echoes.
	if (mirror.shown === target) return target !== mirror.sent && mirror.echoes.at(-1) === target ? target : null;
	if (target !== mirror.sent && !mirror.echoes.includes(target)) return target;
	return mirror.echoes.findLast((text) => text !== mirror.sent) ?? null;
}
