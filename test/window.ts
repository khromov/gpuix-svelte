/**
 * GPUI has no resize or window-state event, so `window_size`, `window_insets`, and `window_state`
 * poll — but only while an effect reads them, which is what keeps an app that never asks from paying
 * for it. `selected_text()` has an event, so it never polls.
 */

import {
	window_size,
	window_insets,
	window_state,
	close_window,
	start_window_move,
	start_window_resize,
	selected_text,
	clear_selection
} from 'gpuix-svelte';
import { mount_headless, wait, all_text, bounds, find_test_id, drag_select, check, finish } from 'gpuix-svelte/test';

const size_text = () => all_text().find((t) => /^\d+x\d+$/.test(t));
const insets_text = () => all_text().find((t) => /^-?\d+\/(true|false)\/\d+$/.test(t));
const state_text = () => all_text().find((t) => /^(server|client)\/(true|false)\/(true|false)\/(true|false)$/.test(t));

// A poll is 100 ms, and a loaded Windows runner's timers are coarse.
async function until(done: () => boolean) {
	for (let waited = 0; waited < 2000 && !done(); waited += 25) await wait(25);
}

check('with no native yet, the size is the 800×600 fallback', [window_size.width, window_size.height, window_insets.visibleHeight], [800, 600, 600]);
check(
	'with no native yet, window_state reports server defaults',
	[window_state.decorations, window_state.maximized, window_state.fullscreen, window_state.active],
	['server', false, false, false]
);

const Fixture = (await import('./Window.svelte')).default;
const first = mount_headless(Fixture, { width: 400, height: 300 });
// Windows ignores the requested headless size and macOS caps its height, so expect what native reports.
const { width, height } = first.native.getWindowSize();
check('the template shows the size native reports', size_text(), `${width}x${height}`);
check('the headless renderer has no insets, so all of it is visible', insets_text(), `${height}/false/0`);
check('the headless renderer reports server window_state defaults', state_text(), 'server/false/false/false');

let calls = 0;
first.native.getWindowSize = () => (calls++, { width: 321, height: 123 });
await until(() => size_text() === '321x123');
check('a resize reaches the template within a poll', size_text(), '321x123');
await until(() => insets_text() === '123/false/0');
check('and the insets derive from the new height', insets_text(), '123/false/0');

const edges = (top: number, bottom: number) => ({ top, right: 0, bottom, left: 0 });
Object.assign(first.native, { getWindowInsets: () => ({ safeArea: edges(28, 0), ime: edges(0, 40), effective: edges(28, 40) }) });
await until(() => insets_text() === '55/true/28');
check('an IME inset shows the keyboard and shrinks the visible height', insets_text(), '55/true/28');

let state_calls = 0;
let fail_state = false;
Object.assign(first.native, {
	getWindowState: () => {
		state_calls++;
		if (fail_state) throw new Error('Timed out after 2 seconds waiting for UI thread');
		return {
			decorations: 'client',
			tiling: { top: false, right: false, bottom: false, left: true },
			controls: { minimize: true, maximize: true, fullscreen: true, windowMenu: false },
			maximized: true,
			fullscreen: false,
			active: true
		};
	}
});
await until(() => state_text() === 'client/true/true/true');
check('window_state changes reach the template within a poll', state_text(), 'client/true/true/true');

fail_state = true;
await wait(200);
check('a transient UI-thread timeout keeps the last known window_state instead of flashing server defaults', [state_text(), window_state.decorations], ['client/true/true/true', 'client']);
fail_state = false;

// Window chrome actions are no-ops headlessly and forward to native when present.
close_window();
start_window_move();
start_window_resize('topLeft');
const chrome_calls: string[] = [];
Object.assign(first.native, {
	closeWindow: () => chrome_calls.push('close'),
	startWindowMove: () => chrome_calls.push('move'),
	startWindowResize: (edge: string) => chrome_calls.push(`resize:${edge}`)
});
close_window();
start_window_move();
start_window_resize('bottomRight');
check('window chrome helpers forward to native when available', chrome_calls, ['close', 'move', 'resize:bottomRight']);

const selected = () => all_text().find((t) => t.startsWith('selected: '));
let selection_reads = 0;
const read_selection = first.native.getSelectedText.bind(first.native);
first.native.getSelectedText = () => (selection_reads++, read_selection());
let selection_events: boolean | null = null;
const listen = first.native.setWindowSelectionChange.bind(first.native);
first.native.setWindowSelectionChange = (enabled, id) => ((selection_events = enabled), listen(enabled, id));
check('selected_text() is null in a template before anything is selected', selected(), 'selected: none');
const words = bounds(find_test_id('pick')!)!;
drag_select({ x: words.x + 1, y: words.y + words.height / 2 }, { x: words.x + words.width - 1, y: words.y + words.height / 2 });
check('a selection reaches the template through the selection event', selected(), 'selected: Pick these words');
await wait(250);
// The one read is drag_select's own answer.
check('which it waits for rather than polling native', selection_reads, 1);
clear_selection();
await wait();
check('clear_selection() drops it, and the template follows', [read_selection(), selected()], [null, 'selected: none']);

first.unmount();
// The subscriber counts down a microtask after its last effect dies.
await wait(10);
const stopped_at = calls;
const state_stopped_at = state_calls;
await wait(250);
check('the poll stops once nothing reads it', calls, stopped_at);
check('a read outside any effect is one fresh native call', [window_size.width, calls], [321, stopped_at + 1]);
check(
	'window_state stops polling after unmount and does one fresh read outside effects',
	[state_calls === state_stopped_at, window_state.decorations, state_calls === state_stopped_at + 1],
	[true, 'client', true]
);
check(
	"the selection listener goes with the last reader, and a read outside an effect asks native",
	[selection_events, selected_text(), selection_reads],
	[false, null, 2]
);

const second = mount_headless(Fixture, { width: 400, height: 300 });
const fresh = second.native.getWindowSize();
check('a remount reads the new native', size_text(), `${fresh.width}x${fresh.height}`);
second.native.getWindowSize = () => ({ width: 654, height: 210 });
await until(() => size_text() === '654x210');
check('and the poll is running again', size_text(), '654x210');

finish('window', 21);
