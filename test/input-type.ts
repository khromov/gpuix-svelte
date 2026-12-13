/**
 * `<input type="number">` and `type="password"` on native's plain text field: an edit a number can't
 * take is undone, the arrows step, and a password never reaches native, the trees or the clipboard.
 * input-rules.ts proves the planner against a model of native; this runs the real one.
 */

import { flushSync } from 'svelte';
import type { EventPayload } from '@gpuix/native';
import { commit, dispatch, get_native, on_window_key } from 'gpuix-svelte';
import { mount_headless, find_test_id, focus, press, type, drain, pump, settle, painted, tree, a11y, text_content, check, finish, type TreeNode } from 'gpuix-svelte/test';

const warnings: string[] = [];
console.warn = (...args: unknown[]) => void warnings.push(args.join(' '));

const InputType = (await import('./InputType.svelte')).default;
const { component } = mount_headless(InputType, { width: 600, height: 300 });
const native = get_native() as unknown as { simulateKeystrokes(keys: string): void; drainEvents(): EventPayload[]; flush(): void };

const field = (id: string) => find_test_id(id) as TreeNode & { customProps?: Record<string, unknown> };
const props = (id: string) => field(id).customProps ?? {};
const state = (id: string) => text_content(find_test_id(`${id}-state`)!);
const masked = (value: unknown) => (typeof value === 'string' && /^(?:•[\u{E0100}-\u{E01EF}])*$/u.test(value) ? [...value].length / 2 : -1);
const exposed = (text: string) => [JSON.stringify(tree()), JSON.stringify(a11y()), painted()].map((dump) => dump.includes(text));

check(
	'type, min, max and step stay in the renderer, and the value reaches native',
	[Object.keys(props('level')).filter((key) => ['type', 'min', 'max', 'step'].includes(key)), props('level').value],
	[[], '0.2']
);

focus(field('amount'));
press('end');
type('2');
check('a digit is a change, with valueAsNumber', state('amount'), '12|12');
const calls = () => text_content(find_test_id('amount-changes')!);
const before_letter = calls();
type('a');
check('a letter is undone and never reaches onchange', [state('amount'), props('amount').value, calls()], ['12|12', '12', before_letter]);
type('5');
check('the next digit builds on the undone text, so native showed it undone', state('amount'), '125|125');
type('e');
const exponent = state('amount');
type('- 3');
check('an unfinished exponent is a change whose valueAsNumber is NaN, and a finished one counts', [exponent, state('amount')], ['125e|NaN', '125e-3|0.125']);
type('e');
check('a second e is undone', state('amount'), '125e-3|0.125');
press('up');
check('up from between steps goes to the next whole step', state('amount'), '1|1');
native.simulateKeystrokes('2');
drain();
flushSync();
component.set_amount('1');
pump();
type('3');
check('a value set in the frame of an edit waits for native to take the edit first', state('amount'), '13|13');

focus(field('free'));
type('1 a 2');
type('3');
check('keys typed in one burst, the field never echoed: the letter is undone and the digits after it kept', state('free'), '123|');
press('enter');
check('submit carries valueAsNumber', state('free'), '123|123');

focus(field('level'));
for (const key of ['up', 'up', 'up', 'down']) press(key);
check('step 0.1 from 0.2 lands on 0.4, without float noise', [state('level'), props('level').value], ['0.4|4', '0.4']);
for (let i = 0; i < 8; i++) press('up');
check('stepping stops at max, and a step that moves nothing is no change', state('level'), '1|10');
press('alt-down');
const modified = state('level');
press('down');
check('a modified arrow does not step, a plain one does', [modified, state('level')], ['1|10', '0.9|11']);
const off = on_window_key('keydown', (e) => e.preventDefault());
press('down');
const prevented = state('level');
off();
press('down');
check('a window handler that prevents the key stops the step, a browser document’s too', [prevented, state('level')], ['0.9|11', '0.8|12']);

focus(field('secret'));
type('a b c');
check('a password reaches the app whole and native as one bullet per character', [state('secret'), masked(props('secret').value)], ['3:ABC|', 3]);
check('nor does the element tree, the accessibility tree or the paint show it', exposed('abc'), [false, false, false]);
press('left');
press('left');
press('backspace');
check('a deletion inside the bullets takes out the right character', state('secret'), '2:BC|');
type('x');
press('enter');
check('the caret is back at the end, and submit carries the password', state('secret'), '3:BCX|BCX');

press('ctrl-a');
press('ctrl-c');
focus(field('email'));
type('x y');
const typed = state('email');
press('ctrl-a');
press('ctrl-v');
const pasted = state('email');
check('an email field takes any text, and a copy out of a password field is bullets', [typed, masked(pasted)], ['xy', 3]);

component.set_secret('hunter2');
settle();
check('a password set from code is masked too', [state('secret'), masked(props('secret').value)], ['7:HUNTER2|BCX', 7]);
component.set_reveal(true);
settle();
check('type="text" shows it again, everywhere the password field hid it', [props('secret').value, exposed('hunter2')], ['hunter2', [true, true, true]]);
component.set_reveal(false);
settle();
check('and type="password" hides it again', [masked(props('secret').value), exposed('hunter2')], [7, [false, false, false]]);

focus(field('loose'));
type('p q');
check('a password field nobody echoes masks as well', [state('loose'), masked(props('loose').value)], ['PQ', 2]);
native.simulateKeystrokes('c');
drain();
flushSync();
commit();
native.simulateKeystrokes('d');
const unmasked = native.drainEvents();
for (const event of unmasked) dispatch(event);
native.flush();
native.simulateKeystrokes('e');
pump();
check(
	'keys typed before a mask is drawn and after it all count',
	[unmasked.filter((event) => event.eventType === 'change').map((event) => event.value?.endsWith('cd')), state('loose'), masked(props('loose').value)],
	[[true], 'PQCDE', 5]
);

focus(field('toggle'));
type('h u');
component.set_toggle_type('password');
settle();
check('text typed before a field turns into a password field is masked', [masked(props('toggle').value), painted().includes('hu')], [2, false]);
type('n');
press('enter');
check('and the password goes on from it', state('toggle'), 'HUN|HUN|');
component.set_toggle_type('text');
settle();
check('turning it back shows the password', props('toggle').value, 'hun');
press('ctrl-a');
type('1 2');
component.set_toggle_type('number');
settle();
press('enter');
check('a text field turned into a number field keeps its number', state('toggle'), '12|12|12');
component.set_toggle_type('password');
flushSync();
commit();
component.set_toggle_type('number');
flushSync();
pump();
type('5');
check('turned to a password and back before native drew the mask, it still shows its number', [props('toggle').value, state('toggle')], ['125', '125|12|12']);

component.set_amount('abc');
settle();
check(
	'a value that is no number shows empty, with a warning',
	[props('amount').value, warnings.filter((w) => w.includes('was given value="abc"')).length],
	['', 1]
);
check('an unsupported type warns once and renders a text field', warnings.filter((w) => w.includes('<input type="checkbox"> is not supported')).length, 1);

const stepping = mount_headless(InputType, { width: 600, height: 300, tabNavigation: false });
focus(find_test_id('level')!);
press('up');
check('a focused number field steps with Tab navigation off, when nothing else asks for window keys', state('level'), '0.3|1');
void stepping.unmount();

finish('input-type', 32);
