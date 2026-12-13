/**
 * `src/input-type.ts` without a window, so it runs on Linux too: the number grammar and stepping, the
 * password diff, and the value planner against a model of native 0.11's input, whose two traps it reproduces.
 * test/input-type.ts mounts the real input headlessly, and test/automation-live.ts in a window.
 */

import { check, finish } from 'gpuix-svelte/test';
import {
	edit_password,
	field_kind,
	heard,
	mask_cell,
	mask_cells,
	next_value,
	number_edit,
	number_so_far,
	parse_number,
	send,
	step_number,
	step_range,
	type Mirror
} from '../src/input-type.ts';

// --- types -----------------------------------------------------------------------
const warnings: string[] = [];
const warn = console.warn;
console.warn = (message: unknown) => warnings.push(String(message));
const kinds = ['number', 'PASSWORD', 'text', 'search', 'email', 'url', 'tel', '', null, 'checkbox', 'checkbox', 'date'].map(field_kind);
console.warn = warn;
check('number and password are fields, any case; the text-like types are plain', kinds.slice(0, 9), ['number', 'password', 'text', 'text', 'text', 'text', 'text', 'text', 'text']);
check('an unsupported type is plain too', kinds.slice(9), ['text', 'text', 'text']);
check('and warns once per type', warnings, [
	'[gpuix-svelte] <input type="checkbox"> is not supported — rendering it as a text field.',
	'[gpuix-svelte] <input type="date"> is not supported — rendering it as a text field.'
]);

// --- number grammar -------------------------------------------------------------
const so_far = ['', '-', '1', '12', '1.', '1.5', '.', '.5', '-.', '-.5', '1e', '1E', '1e-', '1e+', '1e5', '.5e3', '-1.25e-3', '007'];
const never = ['a', '1a', '+', '+1', '--1', '1-', '1..', '1.2.3', 'e', '-e', '.e', '1.e', '1e5.', '1e-+', ' 1', '1 ', '1,5', 'NaN', 'Infinity', '0x10'];
check('every prefix of a valid floating-point number is allowed', so_far.filter((text) => !number_so_far(text)), []);
check('and nothing that can no longer become one', never.filter(number_so_far), []);
check(
	'valueAsNumber reads only a finished number',
	['12', '-1.25e-3', '.5', '007', '', '-', '1.', '1e', '1e999'].map(parse_number).map(String),
	['12', '-0.00125', '0.5', '7', 'NaN', 'NaN', 'NaN', 'NaN', 'NaN']
);

// --- stepping --------------------------------------------------------------------
const plain = step_range(null, null, null);
check('an empty field steps from 0', [step_number('', 1, plain), step_number('', -1, plain), step_number('1.', 1, plain)], ['1', '-1', '1']);
check('and onto min or max when 0 is outside them', [step_number('', 1, step_range('5', null, null)), step_number('', -1, step_range(null, '-5', null))], ['5', '-5']);
const tenths = step_range('0', '1', '0.1');
check(
	'a 0.1 step lands on 0.3, not 0.30000000000000004, and stops at max',
	[step_number('0.2', 1, tenths), step_number('0.9', 1, tenths), step_number('1', 1, tenths), step_number('1', -1, tenths)],
	['0.3', '1', null, '0.9']
);
const thirds = step_range('-100', null, '3');
check('an off-step value snaps to the step counted from min, as Chrome does', [step_number('3', 1, thirds), step_number('3', -1, thirds)], ['5', '2']);
check(
	'above max, down goes to max and up does nothing; below min, the reverse',
	[step_number('15', -1, step_range(null, '10', null)), step_number('15', 1, step_range(null, '10', null)), step_number('-3', 1, step_range('0', null, null)), step_number('-3', -1, step_range('0', null, null))],
	['10', null, '0', null]
);
check('a step that would pass max stops at the last step below it', step_number('5', 1, step_range(null, '10', '4')), '8');
check('step="any" moves by 1 and keeps the fraction', [step_number('1.234', 1, step_range(null, null, 'any')), step_number('1.234', 1, plain)], ['2.234', '2']);
check('a zero, negative or unreadable step is 1', [step_range(null, null, '0').step, step_range(null, null, '-2').step, step_range(null, null, 'x').step, step_range(null, null, 2.5).step], [1, 1, 1, 2.5]);
check('with min above max, up goes to min and down to max', [step_number('3', 1, step_range('5', '1', null)), step_number('3', -1, step_range('5', '1', null))], ['5', '1']);
check('so does a range no step lands in', step_number('3', 1, step_range('1', '1.5', '2')), null);

check('a digit typed in the same burst as a letter is kept, the letter not', [number_edit('1', '1a'), number_edit('1', '1a2')], [null, '12']);
check('so is one typed beside a letter still waiting to be undone', number_edit('12', '1a23'), '123');
check('a refused key typed over a selection leaves the selection', number_edit('123', '1a3'), null);
check('a deletion that leaves no number is refused', number_edit('1e5', 'e5'), null);

// --- password ---------------------------------------------------------------------
const real = Array.from('abc');
const masked = mask_cells(3);
const shown = masked.join('');
const edited = (next: string) => edit_password([masked], real, next)?.real.join('') ?? null;
check(
	'one bullet per code point, each with a selector that draws nothing, from the other half in the next mask',
	[Array.from(shown).length, shown.replace(/[^•]/gu, ''), mask_cell(0, 1) === mask_cell(0)],
	[6, '•••', false]
);
check('typed at the end', edited(shown + 'd'), 'abcd');
check('typed between two bullets', edited(mask_cell(0) + 'X' + mask_cell(1) + mask_cell(2)), 'aXbc');
check('a deletion inside the run is found by its selectors', edited(mask_cell(1) + mask_cell(2)), 'bc');
check('so is one in the middle', edited(mask_cell(0) + mask_cell(2)), 'ac');
check('a selection replaced by as many characters', edited('xy' + mask_cell(2)), 'xyc');
check('a bullet typed in is a character like any other', edited(mask_cell(0) + '•' + mask_cell(1) + mask_cell(2)), 'a•bc');
const raw = edit_password([masked], real, shown + 'é')!;
check('a character waiting for its mask keeps its place', edit_password(raw.shown, raw.real, shown + 'éf')?.real.join(''), 'abcéf');
check('an undo that brings a masked cell back is refused', edit_password([mask_cells(2)], ['a', 'b'], shown), null);
check('and so are bullets pasted back in', edited(shown + mask_cell(7)), null);

/** The renderer's password field: every mask it sends joins what native may show, and the next takes the other half. */
class PasswordField {
	real: string[] = [];
	shown: string[][] = [[]];
	half: 0 | 1 = 0;
	edit(next: string) {
		const edit = edit_password(this.shown, this.real, next);
		if (edit) ({ real: this.real, shown: this.shown } = edit);
	}
	mask() {
		const cells = mask_cells(this.real.length, this.half);
		this.shown.push(cells);
		this.half = this.half === 0 ? 1 : 0;
		return cells.join('');
	}
}

/** Native's text, where each key lands at a bullet or character's index, and a mask replaces it all when a render brings it. */
class Screen {
	text = '';
	field = new PasswordField();
	type(key: string, at = Infinity) {
		const units = this.text.match(/•[\u{E0100}-\u{E01EF}]|[^]/gu) ?? [];
		units.splice(at, 0, key);
		this.text = units.join('');
		this.field.edit(this.text);
	}
	remove(at: number) {
		const units = this.text.match(/•[\u{E0100}-\u{E01EF}]|[^]/gu) ?? [];
		units.splice(at, 1);
		this.text = units.join('');
		this.field.edit(this.text);
	}
}

const settled = (password: string) => {
	const screen = new Screen();
	for (const key of password) {
		screen.type(key);
		screen.text = screen.field.mask();
	}
	return screen;
};

let screen = settled('ab');
screen.type('c');
let on_its_way = screen.field.mask();
screen.type('d');
screen.text = on_its_way;
screen.type('e');
check('keys typed at the end before a mask lands and after it all count', screen.field.real.join(''), 'abcde');

screen = settled('abc');
screen.type('X', 2);
on_its_way = screen.field.mask();
screen.type('Y', 3);
screen.text = on_its_way;
screen.type('Z');
check('so do keys typed in the middle, one of them never drawn', screen.field.real.join(''), 'abXYcZ');

screen = settled('abc');
screen.type('d');
on_its_way = screen.field.mask();
screen.remove(0);
screen.text = on_its_way;
screen.type('e');
check('a deletion before the mask lands still lines up with it once it does', screen.field.real.join(''), 'bcde');

screen = settled('ab');
screen.type('c');
on_its_way = screen.field.mask();
screen.type('d');
screen.text = on_its_way;
screen.text = screen.field.mask();
screen.remove(3);
check('an edit to the newest mask is read against it, not an older one still waiting to be seen', screen.field.real.join(''), 'abc');

// --- the planner against native 0.11's input -------------------------------------------
/** input.rs's `sync_prop_value`, per render: a value the same as the last does nothing, one it reported is an echo. */
class NativeInput {
	content: string;
	stored: string;
	last: string;
	pending: string[] = [];
	constructor(value: string) {
		this.content = this.stored = this.last = value;
	}
	edit(text: string, mirror: Mirror) {
		this.content = text;
		this.pending.push(text);
		if (this.pending.length > 32) this.pending.shift();
		heard(mirror, text);
	}
	render() {
		if (this.stored === this.last) return;
		this.last = this.stored;
		const echo = this.pending.lastIndexOf(this.stored);
		if (echo >= 0) this.pending.splice(0, echo + 1);
		else {
			this.pending = [];
			this.content = this.stored;
		}
	}
}

/** What the renderer does: one value per render until native shows the target. */
function settle(input: NativeInput, mirror: Mirror, target: string) {
	let renders = 0;
	for (let value = next_value(mirror, target); value !== null && renders < 5; value = next_value(mirror, target)) {
		send(mirror, value);
		input.stored = value;
		input.render();
		renders++;
	}
	return { content: input.content, renders, pending: input.pending.length };
}

const field = (value: string): [NativeInput, Mirror] => [new NativeInput(value), { shown: value, sent: value, echoes: [] }];

// Trap (a): the app echoed "12", so the value native last saw is the text to go back to.
let [input, mirror] = field('1');
input.edit('12', mirror);
check('an accepted edit is absorbed in one render, which empties native’s echoes', settle(input, mirror, '12'), { content: '12', renders: 1, pending: 0 });
input.edit('12a', mirror);
const naive = new NativeInput('12');
naive.edit('12a', { shown: '', sent: '', echoes: [] });
naive.render();
check('sending the old text back does nothing (trap a)', naive.content, '12a');
check('the planner clears the way first and lands it on the second render', settle(input, mirror, '12'), { content: '12', renders: 2, pending: 0 });

// Trap (b): the app never echoed, so native still holds both texts it reported.
[input, mirror] = field('');
input.edit('1', mirror);
input.edit('12', mirror);
const stale = new NativeInput('');
stale.edit('1', { shown: '', sent: '', echoes: [] });
stale.edit('12', { shown: '', sent: '', echoes: [] });
stale.stored = '1';
stale.render();
check('a value native reported before is taken for an echo (trap b)', stale.content, '12');
check('the planner drains the echoes first', settle(input, mirror, '1'), { content: '1', renders: 2, pending: 0 });

// Both at once: the last value sent is also the newest echo, so it takes three renders.
[input, mirror] = field('1');
input.edit('12', mirror);
input.edit('1', mirror);
check('a text both last sent and still pending', settle(input, mirror, '12'), { content: '12', renders: 3, pending: 0 });

// A password's same-length replacement: the new mask is the one native last saw.
[input, mirror] = field(mask_cells(2).join(''));
input.edit('x' + mask_cell(1), mirror);
check('a mask of the same length lands on the second render', settle(input, mirror, mask_cells(2).join('')), { content: mask_cells(2).join(''), renders: 2, pending: 0 });

// Several edits reported before the renderer heard any of them, then a set from code.
[input, mirror] = field('');
for (const text of ['5', '55', '555']) input.edit(text, mirror);
check('a value from code that native never reported is one render', settle(input, mirror, '9'), { content: '9', renders: 1, pending: 0 });

finish('input-rules', 42);
