/**
 * Compositors that ask for client-side decorations (such as GNOME under Wayland) get no OS title
 * bar, so `render`'s `titlebar` option draws one above the app along with edge/corner resize handles.
 * `mount_headless` takes the same option, which is how this reaches the bar; what only `render` does
 * runs on a seeded native at the end.
 */

import { dispatch, render, set_window_title } from 'gpuix-svelte';
import { mount_headless, tree, find_text, bounds, click, settle, all_text, a11y, check, finish, type TreeNode } from 'gpuix-svelte/test';
import { update_titlebar_state, wants_titlebar } from '../src/titlebar.ts';
import { seed_window } from './seed-window.ts';

const Titled = (await import('./Titled.svelte')).default;
const { native, unmount: unmount_titled } = mount_headless(Titled, { titlebar: 'My app' });

const bar = () => tree().children?.[0] as TreeNode;
const buttons = () => bar().children?.filter((c) => c.events?.includes('click')) ?? [];
const handles = () => (tree().children?.slice(2) ?? []) as TreeNode[];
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

const [minimize, maximize, close] = buttons();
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

// Dragging on the drag region starts a window move on the first pointer move; double-click zooms without moving;
// pressing on a control button never starts a window move.
asked.length = 0;
const drag = bar().children![0]!;
dispatch({ elementId: drag.id, eventType: 'mouseDown', button: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseMove' });
dispatch({ elementId: drag.id, eventType: 'mouseMove' });
dispatch({ elementId: drag.id, eventType: 'mouseUp', button: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseDown', button: 0, clickCount: 2 });
dispatch({ elementId: drag.id, eventType: 'mouseUp', button: 0, clickCount: 2 });
dispatch({ elementId: minimize.id, eventType: 'mouseDown', button: 0 });
dispatch({ elementId: drag.id, eventType: 'mouseMove' });
dispatch({ elementId: minimize.id, eventType: 'mouseUp', button: 0 });
check('dragging the bar starts a move once, double-click zooms without moving, and buttons do not drag', asked, ['move', 'zoom']);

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

// Updating from WindowState hides tiled/maximized handles and unsupported controls.
update_titlebar_state({
	decorations: 'client',
	tiling: { top: true, right: false, bottom: false, left: true },
	controls: { minimize: false, maximize: true, fullscreen: true, windowMenu: false },
	maximized: false,
	fullscreen: false,
	active: true
});
settle();
const hidden_edges = handles().map((h) => h.style?.display === 'none');
check(
	'update_titlebar_state hides tiled handles and unsupported control buttons',
	[hidden_edges, buttons()[0]?.style?.display === 'none', buttons()[1]?.style?.display !== 'none'],
	[[true, false, true, false, true, true, false, true], true, true]
);

click(close);
check('close unmounts the app', all_text().includes('app body'), false);

const warn = console.warn;
const warnings: string[] = [];
console.warn = (message) => warnings.push(String(message));
click(close);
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

const exits: unknown[] = [];
const exit = process.exit;
process.exit = ((code?: number) => void exits.push(code)) as typeof process.exit;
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

finish('titlebar', 22);
