/**
 * `<input type>` on GPUI, whose native input has no type: the number grammar and stepping, the
 * password mask, and a mirror of what native does with each `value` the renderer sends it.
 */

/** Types that are a text field as they stand, with no validation. */
const TEXT_TYPES = new Set(['', 'text', 'search', 'email', 'url', 'tel']);

export type FieldKind = 'number' | 'password';

const warned_types = new Set<string>();

export function field_kind(type: unknown): FieldKind | null {
	const name = type == null || type === false ? '' : String(type).trim().toLowerCase();
	if (name === 'number' || name === 'password') return name;
	if (!TEXT_TYPES.has(name) && !warned_types.has(name)) {
		warned_types.add(name);
		console.warn(`[gpuix-svelte] <input type="${name}"> is not supported — rendering it as a text field.`);
	}
	return null;
}

/** HTML's valid floating-point number. */
const NUMBER = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][-+]?\d+)?$/;
/** Its prefixes, which typing can still finish: `-`, `1.`, `.`, `1e`, `1e-`. */
const NUMBER_SO_FAR = /^-?(?:\d+\.?\d*|\.\d*|(?:\d+(?:\.\d+)?|\.\d+)[eE][-+]?\d*)?$/;

export const number_so_far = (text: string) => NUMBER_SO_FAR.test(text);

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
const TAGS = 240;
const TAGGED = /[\u{E0100}-\u{E01EF}]/u;

/** What a password field shows for the code point at `index`. */
export const mask_cell = (index: number) => BULLET + String.fromCodePoint(TAG + (index % TAGS));
export const mask_cells = (length: number) => Array.from({ length }, (_, index) => mask_cell(index));

/**
 * The password after native's text went from `cells.join('')` to `next`, where `cells[i]` is what it
 * showed for `real[i]`; null for text carrying a mask's tag (an undo, or bullets pasted back), which no
 * longer says what was typed.
 */
export function edit_password(cells: string[], real: string[], next: string): { cells: string[]; real: string[] } | null {
	let start = 0;
	let from = 0;
	while (start < cells.length && next.startsWith(cells[start], from)) from += cells[start++].length;
	let end = cells.length;
	let to = next.length;
	while (end > start && to - cells[end - 1].length >= from && next.endsWith(cells[end - 1], to)) to -= cells[--end].length;
	const typed = next.slice(from, to);
	if (TAGGED.test(typed)) return null;
	const added = Array.from(typed);
	return {
		cells: [...cells.slice(0, start), ...added, ...cells.slice(end)],
		real: [...real.slice(0, start), ...added, ...real.slice(end)]
	};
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
