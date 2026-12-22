/**
 * Client-side title bar and resize edges for compositors that do not draw server-side
 * decorations (such as GNOME/mutter on Wayland): draggable title, minimise, maximise, close,
 * and 8 edge/corner resize handles that respect compositor tiling, maximized and fullscreen state.
 */

import type { WindowResizeEdge } from '@gpuix-svelte/native/host';
import renderer, { create_root, define_styles, get_native } from './renderer.ts';
import type { GpuiStyle, GpuixEvent, ShadowNode, WindowNative, WindowState } from './types.ts';

const COLUMN: GpuiStyle = { display: 'flex', flexDirection: 'column', width: '100%', height: '100%', position: 'relative' };
const CONTENT: GpuiStyle = { display: 'flex', flexGrow: 1, minHeight: 0, width: '100%', position: 'relative' };
const CONTENT_CLASS = 'gpuix-titlebar-content';
const BAR =
	'display: flex; flex-direction: row; align-items: center; gap: 2px; flex-shrink: 0; height: 34px; padding-right: 4px; ' +
	'background-color: var(--titlebar-bg, #0a0a0a); color: var(--titlebar-fg, #ededed); user-select: none';
const TITLE_WRAP = 'display: flex; align-items: center; flex-grow: 1; min-width: 0; height: 100%; padding-left: 14px';
const TITLE = 'flex-grow: 1; min-width: 0; font-size: 13px; white-space: nowrap; text-overflow: ellipsis; overflow: hidden';
const BUTTON = 'display: flex; align-items: center; justify-content: center; width: 34px; height: 26px; border-radius: 6px; cursor: pointer';
const ICON = 'width: 14px; height: 14px; color: var(--titlebar-fg, #ededed)';

const MINIMIZE = '<svg viewBox="0 0 16 16"><rect x="3" y="7.4" width="10" height="1.3"/></svg>';
const MAXIMIZE = '<svg viewBox="0 0 16 16"><rect x="3.5" y="3.5" width="9" height="9" fill="none" stroke="black" stroke-width="1.3"/></svg>';
const CLOSE = '<svg viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8" stroke="black" stroke-width="1.4"/></svg>';

const EDGE = 4;
const CORNER = 8;

interface ResizeHandleSpec {
	edge: WindowResizeEdge;
	style: string;
	hidden: (state: WindowState) => boolean;
}

const RESIZE_HANDLES: readonly ResizeHandleSpec[] = [
	{
		edge: 'top',
		style: `position: absolute; top: 0; left: ${CORNER}px; right: ${CORNER}px; height: ${EDGE}px; cursor: ns-resize`,
		hidden: (s) => s.decorations !== 'client' || s.maximized || s.fullscreen || s.tiling.top
	},
	{
		edge: 'bottom',
		style: `position: absolute; bottom: 0; left: ${CORNER}px; right: ${CORNER}px; height: ${EDGE}px; cursor: ns-resize`,
		hidden: (s) => s.decorations !== 'client' || s.maximized || s.fullscreen || s.tiling.bottom
	},
	{
		edge: 'left',
		style: `position: absolute; top: ${CORNER}px; bottom: ${CORNER}px; left: 0; width: ${EDGE}px; cursor: ew-resize`,
		hidden: (s) => s.decorations !== 'client' || s.maximized || s.fullscreen || s.tiling.left
	},
	{
		edge: 'right',
		style: `position: absolute; top: ${CORNER}px; bottom: ${CORNER}px; right: 0; width: ${EDGE}px; cursor: ew-resize`,
		hidden: (s) => s.decorations !== 'client' || s.maximized || s.fullscreen || s.tiling.right
	},
	{
		edge: 'topLeft',
		style: `position: absolute; top: 0; left: 0; width: ${CORNER}px; height: ${CORNER}px; cursor: nwse-resize`,
		hidden: (s) => s.decorations !== 'client' || s.maximized || s.fullscreen || s.tiling.top || s.tiling.left
	},
	{
		edge: 'topRight',
		style: `position: absolute; top: 0; right: 0; width: ${CORNER}px; height: ${CORNER}px; cursor: nesw-resize`,
		hidden: (s) => s.decorations !== 'client' || s.maximized || s.fullscreen || s.tiling.top || s.tiling.right
	},
	{
		edge: 'bottomRight',
		style: `position: absolute; bottom: 0; right: 0; width: ${CORNER}px; height: ${CORNER}px; cursor: nwse-resize`,
		hidden: (s) => s.decorations !== 'client' || s.maximized || s.fullscreen || s.tiling.bottom || s.tiling.right
	},
	{
		edge: 'bottomLeft',
		style: `position: absolute; bottom: 0; left: 0; width: ${CORNER}px; height: ${CORNER}px; cursor: nesw-resize`,
		hidden: (s) => s.decorations !== 'client' || s.maximized || s.fullscreen || s.tiling.bottom || s.tiling.left
	}
];

export interface TitlebarSpec {
	title: string;
	on_close(): void;
	/** When true (Linux `'auto'`), the bar itself shows only while `decorations === 'client'` (and not fullscreen). */
	dynamic?: boolean;
	/** Initial bar visibility when `dynamic` is true; defaults to true. */
	visible?: boolean;
}

interface TitlebarRefs {
	root: ShadowNode;
	target: ShadowNode;
	bar: ShadowNode;
	title_text: ShadowNode;
	minimize_button: ShadowNode;
	maximize_button: ShadowNode;
	close_button: ShadowNode;
	handles: Array<{ spec: ResizeHandleSpec; node: ShadowNode }>;
	dynamic: boolean;
	can_maximize: boolean;
	reset_drag(): void;
}

let active_bar: TitlebarRefs | null = null;

const native = () => get_native() as WindowNative | null;

function element(name: string, style: string, parent: ShadowNode | null): ShadowNode {
	const n = renderer.createElement(name);
	renderer.setAttribute(n, 'style', style);
	if (parent) renderer.insert(parent, n, null);
	return n;
}

function set_mounted(parent: ShadowNode, node: ShadowNode, mounted: boolean, anchor: ShadowNode | null) {
	if (mounted) {
		if (node.parent !== parent) renderer.insert(parent, node, anchor);
	} else if (node.parent !== null) {
		renderer.remove(node);
	}
}

function button(bar: ShadowNode, label: string, icon: string, hover: string, action: () => void): ShadowNode {
	const b = element('div', BUTTON, bar);
	renderer.setAttribute(b, 'role', 'button');
	renderer.setAttribute(b, 'aria-label', label);
	renderer.setAttribute(b, 'hover', `background-color: ${hover}`);
	renderer.addEventListener(b, 'click', action);
	renderer.setAttribute(element('svg', ICON, b), 'source', icon);
	return b;
}

/** Keeps the bar in step with `set_window_title`. */
export function set_titlebar_title(title: string) {
	if (active_bar) renderer.setText(active_bar.title_text, title);
}

/** Releases active titlebar references when the window root is torn down. */
export function clear_titlebar() {
	active_bar = null;
}

/** Updates bar visibility, resize handles and platform-supported controls from a `getWindowState()` snapshot. */
export function update_titlebar_state(state: WindowState) {
	if (!active_bar) return;
	// GPUI's style engine ignores `display: none`, so hidden chrome must be removed from the shadow tree
	// (and re-inserted on demand) to drop its layout box, hitboxes and accessibility nodes.
	const show_bar = !state.fullscreen && (!active_bar.dynamic || state.decorations === 'client');
	if (!show_bar) active_bar.reset_drag();
	set_mounted(active_bar.root, active_bar.bar, show_bar, active_bar.target);

	const show_min = state.decorations !== 'client' || state.controls.minimize;
	const show_max = state.decorations !== 'client' || state.controls.maximize;
	active_bar.can_maximize = show_max;
	set_mounted(active_bar.bar, active_bar.maximize_button, show_max, active_bar.close_button);
	set_mounted(
		active_bar.bar,
		active_bar.minimize_button,
		show_min,
		active_bar.maximize_button.parent === active_bar.bar ? active_bar.maximize_button : active_bar.close_button
	);

	for (const { spec, node } of active_bar.handles) {
		set_mounted(active_bar.root, node, !spec.hidden(state), null);
	}
}

/** The window's root, and the node the app mounts into: the root itself, or the box under the bar. */
export function create_window_root(
	root_style: GpuiStyle | undefined,
	keyboard_focus_dim: boolean | null | undefined,
	titlebar: TitlebarSpec | null
): { root: ShadowNode; target: ShadowNode } {
	if (!titlebar) {
		active_bar = null;
		const root = create_root(root_style, keyboard_focus_dim);
		return { root, target: root };
	}

	const visible = titlebar.visible !== false;
	const root = create_root(COLUMN, keyboard_focus_dim);
	const bar = element('div', BAR, visible ? root : null);
	renderer.setAttribute(bar, 'hitbox', 'self');

	// Separate drag surface beside the buttons so GPUI's mousedown+mousemove pointer capture
	// never swallows clicks on the minimise, maximise or close buttons, and double-clicking
	// buttons never zooms the window.
	const drag = element('div', TITLE_WRAP, bar);
	renderer.setAttribute(drag, 'hitbox', 'self');
	const title_text = renderer.createText(titlebar.title);
	renderer.insert(element('text', TITLE, drag), title_text, null);

	const minimize_button = button(bar, 'Minimize window', MINIMIZE, 'var(--titlebar-hover, #262626)', () => native()?.minimizeWindow?.());
	const maximize_button = button(bar, 'Maximize window', MAXIMIZE, 'var(--titlebar-hover, #262626)', () => native()?.zoomWindow?.());
	const close_button = button(bar, 'Close window', CLOSE, 'var(--titlebar-close, #ff6166)', titlebar.on_close);

	// Start an OS-driven move on the first pointer move while the primary button is held,
	// rather than on mousedown, so double-clicking the bar still maximises it.
	let pressing = false;
	renderer.addEventListener(drag, 'mousedown', (e: GpuixEvent) => {
		if (e.button === undefined || e.button === 0) pressing = true;
	});
	renderer.addEventListener(drag, 'mousemove', (e: GpuixEvent) => {
		if (!pressing) return;
		pressing = false;
		if (e.pressedButton === 0) native()?.startWindowMove?.();
	});
	renderer.addEventListener(drag, 'mouseleave', () => {
		pressing = false;
	});
	renderer.addEventListener(drag, 'mouseup', (e: GpuixEvent) => {
		if (pressing && (e.button === undefined || e.button === 0) && e.clickCount === 2 && active_bar?.can_maximize !== false) {
			native()?.zoomWindow?.();
		}
		pressing = false;
	});

	// `rootStyle` styles the box the app mounts into, so its padding or row direction never reaches the bar.
	define_styles(CONTENT_CLASS, [{ classes: [CONTENT_CLASS], tag: null, pseudo: null, style: { ...CONTENT, ...root_style } }]);
	const target = renderer.createElement('div');
	renderer.setAttribute(target, 'class', CONTENT_CLASS);
	renderer.insert(root, target, null);

	const handles = RESIZE_HANDLES.map((spec) => {
		const node = element('div', spec.style, visible ? root : null);
		renderer.addEventListener(node, 'mousedown', (e: GpuixEvent) => {
			if (e.button === undefined || e.button === 0) native()?.startWindowResize?.(spec.edge);
		});
		return { spec, node };
	});

	active_bar = {
		root,
		target,
		bar,
		title_text,
		minimize_button,
		maximize_button,
		close_button,
		handles,
		dynamic: Boolean(titlebar.dynamic),
		can_maximize: true,
		reset_drag: () => {
			pressing = false;
		}
	};
	return { root, target };
}

/**
 * `'auto'`, the default, draws the bar when the compositor asks for client-side decorations
 * (`state.decorations === 'client'`), falling back to GNOME under Wayland when `state` is unavailable.
 */
export function wants_titlebar(
	option: boolean | 'auto' | undefined,
	env: (name: string) => string | undefined,
	platform = globalThis.process?.platform,
	state?: Pick<WindowState, 'decorations'> | null
): boolean {
	if (option !== undefined && option !== 'auto') return option;
	if (state) return state.decorations === 'client';
	return platform === 'linux' && !!env('WAYLAND_DISPLAY') && /gnome/i.test(env('XDG_CURRENT_DESKTOP') ?? '');
}
