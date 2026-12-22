/**
 * Compositors that ask for client-side decorations (such as GNOME under Wayland) get no OS title
 * bar, so `render`'s `titlebar` option draws one above the app along with edge/corner resize handles.
 * `mount_headless` takes the same option, which is how this reaches the bar; what only `render` does
 * runs on a seeded native at the end.
 */

import { dispatch, render, set_window_title } from 'gpuix-svelte';
import { mount_headless, tree, find_text, bounds, click, settle, wait, all_text, a11y, check, finish, type TreeNode } from 'gpuix-svelte/test';
import { update_titlebar_state, wants_titlebar } from '../src/titlebar.ts';
import { seed_window } from './seed-window.ts';

const Titled = (await import('./Titled.svelte')).default;
const { native, unmount: unmount_titled } = mount_headless(Titled, { titlebar: 'My app' });

const bar = () => tree().children?.[0] as TreeNode;
const buttons = () => bar().children?.filter((c) => c.events?.includes('click')) ?? [];
const handles = () => (tree().children ?? []).filter((c) => c.events?.includes('mouseDown'));
const labels = () =>
	Object.values(a11y().nodes ?? {})
		.map((n) => n.aria?.label)
		.filter((label) => label?.endsWith('window'));

check('the bar shows the title', all_text().includes('My app'), true);
check('with minimise, maximise and close buttons', labels(), ['Minimize window', 'Maximize window', 'Close window']);
check('and the app lays out below it', (bounds(find_text('app body')!)?.y ?? 0) >= 34, true);

set_window_title('Renamed');
settle();
check('set_window_title updates the bar', all_text().includes('Renamed') && !all_text().includes('My app'), true);

const [minimize, maximize] = buttons();
click(minimize);
click(maximize);
check('minimise and maximise are no-ops headlessly', all_text().includes('app body'), true);

const asked: string[] = [];
Object.assign(native, {
	minimizeWindow: () => asked.push('minimize'),
	zoomWindow: () => asked.push('zoom'),
	startWindowMove: () => asked.push('move'),
	startWindowResize: (edge: string) => asked.push(`resize:${edge}`)
});
click(minimize);
click(maximize);
check('on a real window they ask native to minimise and zoom', asked, ['minimize', 'zoom']);

// Dragging on the drag region starts a window move on the first pointer move while the primary button is held;
// a missed mouseup followed by plain hover (no pressedButton) never starts a move; double-click zooms once.
asked.length = 0;
const drag = bar().children![0]!;
dispatch({ elementId: drag.id, eventType: 'mouseDown', button: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseMove', pressedButton: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseMove', pressedButton: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseUp', button: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseDown', button: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseMove' });
dispatch({ elementId: drag.id, eventType: 'mouseDown', button: 0, clickCount: 2 });
dispatch({ elementId: drag.id, eventType: 'mouseUp', button: 0, clickCount: 2 });
dispatch({ elementId: minimize.id, eventType: 'mouseDown', button: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseMove', pressedButton: 0 });
dispatch({ elementId: minimize.id, eventType: 'mouseUp', button: 0 });
check('dragging starts a move once, missed mouseup + hover does not move, double-click zooms once, and buttons do not drag', asked, ['move', 'zoom']);

// Drive real GPUI pointer hit-testing on the drag surface, a resize handle, and a control button:
// bar itself carries no click listener (preventing bubbled double-zoom or button double-click zoom),
// dragging on drag starts a move, mousedown on the left edge starts resize, and clicking minimize only minimizes.
asked.length = 0;
const drag_box = bounds(drag)!;
const dx = drag_box.x + 20;
const dy = drag_box.y + drag_box.height / 2;
native.simulateMouseDown(dx, dy, 0);
native.simulateMouseMove(dx + 6, dy, 0);
native.simulateMouseUp(dx + 6, dy, 0);
native.simulateMouseDown(2, 80, 0);
native.simulateMouseUp(2, 80, 0);
const min_box = bounds(minimize)!;
const mx = min_box.x + min_box.width / 2;
const my = min_box.y + min_box.height / 2;
native.simulateMouseDown(mx, my, 0);
native.simulateMouseUp(mx, my, 0);
for (const e of native.drainEvents()) dispatch(e);
settle();
check(
	'real GPUI hit-testing drags via drag, resizes via edge handle, clicks minimize cleanly, and bar has no click listener',
	[asked, bar().events?.includes('click') ?? false],
	[['move', 'resize:left', 'minimize'], false]
);

// All 8 edge/corner resize handles forward their edge to startWindowResize.
asked.length = 0;
for (const handle of handles()) {
	dispatch({ elementId: handle.id, eventType: 'mouseDown', button: 0 });
}
check('resize handles start window resize for all 8 edges', asked, [
	'resize:top',
	'resize:bottom',
	'resize:left',
	'resize:right',
	'resize:topLeft',
	'resize:topRight',
	'resize:bottomRight',
	'resize:bottomLeft'
]);

// Updating from WindowState removes tiled handles and unsupported controls from the tree, removes all chrome
// in fullscreen, and restores controls while keeping resize handles removed under server decorations.
update_titlebar_state({
	decorations: 'client',
	tiling: { top: true, right: false, bottom: false, left: true },
	controls: { minimize: false, maximize: true, fullscreen: true, windowMenu: false },
	maximized: false,
	fullscreen: false,
	active: true
});
settle();
check(
	'update_titlebar_state unmounts tiled handles and unsupported control buttons',
	[handles().length, labels()],
	[3, ['Maximize window', 'Close window']]
);

const body_y_with_bar = bounds(find_text('app body')!)?.y ?? 0;
update_titlebar_state({
	decorations: 'client',
	tiling: { top: false, right: false, bottom: false, left: false },
	controls: { minimize: true, maximize: true, fullscreen: true, windowMenu: false },
	maximized: false,
	fullscreen: true,
	active: true
});
settle();
check(
	'fullscreen unmounts the title bar and all resize handles so the app reclaims the top 34px',
	[all_text().includes('Renamed'), labels(), handles().length, body_y_with_bar - (bounds(find_text('app body')!)?.y ?? 0)],
	[false, [], 0, 34]
);

update_titlebar_state({
	decorations: 'server',
	tiling: { top: false, right: false, bottom: false, left: false },
	controls: { minimize: false, maximize: false, fullscreen: false, windowMenu: false },
	maximized: false,
	fullscreen: false,
	active: true
});
settle();
check(
	'server decorations keep resize handles unmounted and restore control buttons on forced titlebar',
	[all_text().includes('Renamed'), handles().length, labels(), bounds(find_text('app body')!)?.y],
	[true, 0, ['Minimize window', 'Maximize window', 'Close window'], body_y_with_bar]
);

const remounted_close = buttons()[2]!;
click(remounted_close);
check('close unmounts the app after remounting the bar', all_text().includes('app body'), false);

const warn = console.warn;
const warnings: string[] = [];
console.warn = (message) => warnings.push(String(message));
click(remounted_close);
await unmount_titled();
console.warn = warn;
check('a second close, or unmount() after one, unmounts nothing twice', warnings, []);

const padded = mount_headless(Titled, { titlebar: 'Padded', rootStyle: { display: 'flex', flexDirection: 'row', paddingLeft: 40 } });
check(
	'rootStyle styles the box below the bar, not the bar',
	[bounds(bar())?.x, bounds(bar())?.width === native.getWindowSize().width, (bounds(find_text('app body')!)?.x ?? 0) >= 40],
	[0, true, true]
);
padded.unmount();

const TitledTall = (await import('./TitledTall.svelte')).default;
const tall = mount_headless(TitledTall, { titlebar: 'Tall' });
check('content taller than the window leaves the bar its height', bounds(bar())?.height, 34);
tall.unmount();

const plain = mount_headless(Titled);
check('without the option there is no bar', all_text().includes('Renamed') || buttons().length > 0, false);
plain.unmount();

const desktop = (vars: Record<string, string>) => (name: string) => vars[name];
const gnome = desktop({ WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' });
check('by default render() draws it on GNOME under Wayland', wants_titlebar(undefined, gnome, 'linux'), true);
check(
	'and nowhere else: KDE, GNOME under X11, macOS',
	[
		wants_titlebar(undefined, desktop({ WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'KDE' }), 'linux'),
		wants_titlebar(undefined, desktop({ XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' }), 'linux'),
		wants_titlebar('auto', gnome, 'darwin')
	],
	[false, false, false]
);
check(
	'when getWindowState reports decorations, auto follows it over the env heuristic',
	[
		wants_titlebar('auto', desktop({}), 'linux', { decorations: 'client' }),
		wants_titlebar('auto', gnome, 'linux', { decorations: 'server' }),
		wants_titlebar(false, desktop({}), 'linux', { decorations: 'client' }),
		wants_titlebar(true, gnome, 'darwin', { decorations: 'server' })
	],
	[true, false, false, true]
);
check('false and true overrule it', [wants_titlebar(false, gnome, 'linux'), wants_titlebar(true, desktop({}), 'win32')], [false, true]);

Object.defineProperty(process, 'platform', { value: 'linux', configurable: true });
Object.assign(process.env, { WAYLAND_DISPLAY: 'wayland-0', XDG_CURRENT_DESKTOP: 'ubuntu:GNOME' });
seed_window();
render(Titled, { title: 'From render' });
settle();
check('with no option render() asks its own environment, and the bar takes the window title', [all_text().includes('From render'), buttons().length], [true, 3]);

delete process.env.XDG_CURRENT_DESKTOP;
render(Titled, { title: 'From render' });
settle();
check('and draws none when it says otherwise', [all_text().includes('From render'), buttons().length, all_text().includes('app body')], [false, 0, true]);

// On Linux with getWindowState(), `titlebar: 'auto'` follows async Wayland `server -> client -> server` transitions live.
let current_decorations: 'server' | 'client' = 'server';
let state_polls = 0;
const wayland_seeded = seed_window();
Object.assign(wayland_seeded, {
	getWindowState: () => {
		state_polls++;
		return {
			decorations: current_decorations,
			tiling: { top: false, right: false, bottom: false, left: false },
			controls: { minimize: true, maximize: true, fullscreen: true, windowMenu: false },
			maximized: false,
			fullscreen: false,
			active: true
		};
	}
});
render(Titled, { title: 'Dynamic Wayland' });
settle();
const initially_hidden = !all_text().includes('Dynamic Wayland') && buttons().length === 0 && handles().length === 0;
current_decorations = 'client';
for (let waited = 0; waited < 1000 && buttons().length === 0; waited += 25) {
	await wait(25);
	settle();
}
const shown_after_client = all_text().includes('Dynamic Wayland') && buttons().length === 3 && handles().length === 8;
current_decorations = 'server';
for (let waited = 0; waited < 1000 && buttons().length > 0; waited += 25) {
	await wait(25);
	settle();
}
const hidden_again = !all_text().includes('Dynamic Wayland') && buttons().length === 0 && handles().length === 0;
// Remounting with titlebar: false stops the watcher.
render(Titled, { title: 'Dynamic Wayland', titlebar: false });
settle();
const polls_after_disable = state_polls;
await wait(250);
check(
	'on Linux, auto titlebar toggles live on async server -> client -> server transitions and stops polling on remount',
	[initially_hidden, shown_after_client, hidden_again, state_polls === polls_after_disable],
	[true, true, true, true]
);

const exits: unknown[] = [];
const exit = process.exit;
process.exit = ((code?: number) => void exits.push(code)) as typeof process.exit;
seed_window();
render(Titled, { title: 'From render', titlebar: true });
settle();
click(buttons()[2]!);
check('without closeWindow(), close unmounts the app and ends the process', [all_text().includes('app body'), exits], [false, [0]]);

exits.length = 0;
let closed_via_native = 0;
const seeded = seed_window();
Object.assign(seeded, { closeWindow: () => closed_via_native++ });
render(Titled, { title: 'Native close', titlebar: true });
settle();
click(buttons()[2]!);
process.exit = exit;
check('with closeWindow(), close delegates to native rather than calling process.exit directly', [closed_via_native, exits], [1, []]);

finish('titlebar', 26);
