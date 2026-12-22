/**
 * Window-level calls app code makes that the headless renderer cannot answer —
 * `TestGpuixRenderer` has no window to title, activate or blur — so each one is a
 * no-op there, which spares every component a guard.
 */

import type { PathPromptOptions } from '@gpuix-svelte/native';
import { get_native, node_of, on_selection_change, set_on_native, set_viewport_observer, with_native_id } from './renderer.ts';
import { set_titlebar_title } from './titlebar.ts';
import { MEDIA_FEATURES, media_matches, parse_media_query } from './media.ts';
import type { MediaQueryState, Native, PixelFormat, ShadowNode, WindowNative, WindowState } from './types.ts';
import { createSubscriber } from 'svelte/reactivity';
import {
	observeSelectedText,
	observeWindowInsets,
	observeWindowSize,
	readWindowInsets,
	readWindowSize,
	type DebugFrameOverlayMode,
	type DebugFrameOverlayStats,
	type WindowInsets,
	type WindowInsetsHost,
	type WindowResizeEdge,
	type WindowSize,
	type WindowSizeHost,
	type WindowState as NativeWindowState
} from '@gpuix-svelte/native/host';

/** A shadow node, from `{@attach}` or `use:`. */
type NodeRef = { nativeId?: number | null } | null | undefined;

const win = () => get_native() as WindowNative | null;

// Windows runs the picker inside a GPUI foreground task, so until it closes every call that waits
// on the UI thread stalls JS for 2 s and throws. Counted on Windows only, see `prompt_for_paths`.
let open_dialogs = 0;
let size_under_dialog: WindowSize | null = null;
let state_under_dialog: WindowState | null = null;
const held_uploads = new Map<number, [NodeRef, (id: number) => void]>();

/** A call can also be in flight as the last window closes, which is no app error, least of all from a timer. */
function answered<T>(call: () => T): T | null {
	try {
		return call();
	} catch (error) {
		// Native gives these no error code of their own, so the text is all that sets them apart from a real failure.
		if (/^Timed out after|GPUI UI thread/.test((error as Error).message)) return null;
		throw error;
	}
}

/**
 * Runs a read that waits on GPUI's UI thread, for a timer or an effect that must not stall or throw:
 * null when there is no native, a dialog is open or the thread can't answer.
 */
export function read_native<T>(read: (native: Native) => T): T | null {
	const native = get_native();
	if (!native || open_dialogs > 0) return null;
	return answered(() => read(native));
}

/** An upload waits on the UI thread too, and only the newest one per element can still matter once the dialog closes. */
function upload(node: NodeRef, send: (id: number) => void) {
	with_native_id(node, (id) => {
		if (open_dialogs > 0) held_uploads.set(id, [node, send]);
		else answered(() => send(id));
	});
}

function release_uploads() {
	for (const [node, send] of held_uploads.values()) {
		upload(node, (id) => {
			// Inside the deferred call, because behind a commit a throw would cost every other call queued there.
			try {
				send(id);
			} catch (error) {
				console.error('[gpuix-svelte] an image held back during a dialog failed to upload:', error);
			}
		});
	}
	held_uploads.clear();
}

export function set_window_title(title: string) {
	win()?.setWindowTitle?.(title);
	set_titlebar_title(title);
}

/** Brings a window opened with `show: false` or `focus: false` forward. */
export const activate_window = () => win()?.activateWindow?.();

export const minimize_window = () => win()?.minimizeWindow?.();

/** macOS's zoom, maximize elsewhere. */
export const zoom_window = () => win()?.zoomWindow?.();

export const toggle_fullscreen = () => win()?.toggleFullscreen?.();

/** Closes the native window through the OS close path (the last window unmounts the root and exits). */
export const close_window = () => win()?.closeWindow?.();

/** Starts an OS-driven move of the window from the current pointer press; call on pointer move while held so double-click still clicks. */
export const start_window_move = () => win()?.startWindowMove?.();

/** Starts an OS-driven resize of the window from the current pointer press along `edge`. */
export const start_window_resize = (edge: WindowResizeEdge) => win()?.startWindowResize?.(edge);

/** The platform file picker: absolute paths, or null when the user cancels. Rejects in a browser. */
export async function prompt_for_paths(options?: PathPromptOptions): Promise<string[] | null> {
	const native = win();
	if (!native?.promptForPaths) return null;
	// macOS and Linux keep the UI thread running behind their picker and the app stays usable, so nothing may hold still.
	if (globalThis.process?.platform !== 'win32') return native.promptForPaths(options);

	// The dialog disables the window it belongs to, so the size and state read here hold until it closes.
	if (open_dialogs === 0) {
		size_under_dialog = read_native((n) => (n as WindowNative).getWindowSize?.() ?? null);
		const current_native = get_native();
		state_under_dialog = read_window_state_raw() ?? (current_native ? cached_state.get(current_native) ?? null : null);
	}
	open_dialogs++;
	try {
		return await native.promptForPaths(options);
	} finally {
		if (--open_dialogs === 0) {
			size_under_dialog = null;
			state_under_dialog = null;
			release_uploads();
		}
	}
}

/** Gives focus back from an `<input>` / `<textarea>` to the window. */
export const blur = () => win()?.blur?.();

export function focus_element(node: NodeRef) {
	with_native_id(node, (id) => win()?.focusElement?.(id));
}

export const focused_element = (): ShadowNode | null => node_of(read_native((n) => (n as WindowNative).getFocusedElementId?.()));

/** Moves focus to the next tab stop in the window, wrapping at the end; Tab itself moves nothing since native 0.7. */
export const focus_next = () => win()?.focusNext?.();

export const focus_previous = () => win()?.focusPrevious?.();

/** Moves focus to the next tab stop inside `node`, wrapping within it. */
export function focus_next_within(node: NodeRef) {
	with_native_id(node, (id) => win()?.focusNextWithin?.(id));
}

export function focus_previous_within(node: NodeRef) {
	with_native_id(node, (id) => win()?.focusPreviousWithin?.(id));
}

/** Scrolls the nearest scroll container or `<virtual-list>` until `node` is visible. */
export function scroll_into_view(node: NodeRef) {
	with_native_id(node, (id) => win()?.scrollIntoView?.(id));
}

/**
 * Encoded image bytes (PNG, JPEG, WebP, GIF, SVG, …) onto an `<img>`, no data URL in between.
 * Native forgets them when the element is destroyed or its `src` changes, so call it again then.
 */
export function set_image(node: NodeRef, bytes: Uint8Array) {
	upload(node, (id) => win()?.setImage?.(id, bytes));
}

/** Packed straight-alpha pixels, scaled into the element's box like any image, so a 2× bitmap stays sharp on retina. */
export function set_image_pixels(node: NodeRef, width: number, height: number, pixels: Uint8Array, format: PixelFormat = 'rgba') {
	upload(node, (id) => win()?.setImagePixels?.(id, width, height, pixels, format));
}

const waiting_fonts: Uint8Array[] = [];

/**
 * A TrueType or OpenType file (or collection), usable by `font-family` under the names it declares; before
 * `render()` it waits for the window, which adds it ahead of the first frame. Throws on a font GPUI can't use,
 * and does nothing on the wasm build, which has no fonts to add to.
 */
export function register_font(bytes: Uint8Array) {
	const native = win();
	if (native) native.registerFont?.(bytes);
	else waiting_fonts.push(bytes);
}

/** Linux's text system keeps a family it looked up and missed, so a font has to be in before any text names it. */
export function register_waiting_fonts() {
	const native = win();
	if (!native) return;
	let first: unknown;
	let failed = false;
	for (const bytes of waiting_fonts.splice(0)) {
		try {
			native.registerFont?.(bytes);
		} catch (error) {
			if (!failed) {
				failed = true;
				first = error;
			}
		}
	}
	if (failed) throw first;
}

/** The elements painted under a window point, topmost first, like the DOM's `elementsFromPoint`. */
export const elements_at = (x: number, y: number): ShadowNode[] =>
	(read_native((n) => (n as WindowNative).getElementsAt?.(x, y)) ?? []).map(node_of).filter((n) => n !== null);

const selection_host = { getSelectedText: () => read_native((n) => (n as WindowNative).getSelectedText?.() ?? null) };
let selection: string | null = null;
let selection_live = false;
const selection_read = createSubscriber((update) => {
	// The first read lands inside the reading effect, which must not rerun for it.
	const stop = observeSelectedText(selection_host, on_selection_change, (text) => {
		selection = text;
		if (selection_live) update();
	});
	selection_live = true;
	return () => {
		stop();
		selection_live = false;
	};
});

/** The window's selected text, joined in document order, or null; reactive in a template or effect, which hear every change and never poll. */
export function selected_text(): string | null {
	selection_read();
	return selection_live ? selection : selection_host.getSelectedText();
}

/** Drops the window's text selection; `selected_text()` follows once the next frame reports it. */
export const clear_selection = () => win()?.clearSelection?.();

const OVERLAY_MODES = new Set<string>(['hidden', 'minimal', 'full']);
const warned_overlays = new Set<string>();

export function set_debug_overlay(mode: DebugFrameOverlayMode): DebugFrameOverlayMode | undefined {
	if (!OVERLAY_MODES.has(mode)) {
		// Native throws on it, and `GPUIX_FPS` carries any typo straight into `render()`.
		if (!warned_overlays.has(mode)) {
			warned_overlays.add(mode);
			console.warn(`[gpuix-svelte] unknown debug frame overlay "${mode}", expected hidden, minimal or full`);
		}
		return undefined;
	}
	return win()?.setDebugFrameOverlay?.(mode) as DebugFrameOverlayMode | undefined;
}

/** Hidden → minimal → full → hidden. */
export const cycle_debug_overlay = () => win()?.cycleDebugFrameOverlay?.() as DebugFrameOverlayMode | undefined;

export const debug_overlay = () => (read_native((n) => (n as WindowNative).getDebugFrameOverlay?.()) ?? undefined) as DebugFrameOverlayMode | undefined;

/** Recorded whether or not the overlay is showing; the wasm build has none. */
export const debug_overlay_stats = (): DebugFrameOverlayStats | undefined =>
	read_native((n) => (n as WindowNative).getDebugFrameOverlayStats?.()) ?? undefined;

/** Clears the draw samples behind the percentiles; the frame count keeps going. */
export const reset_debug_overlay_stats = () => win()?.resetDebugFrameOverlayStats?.();

// Looked up on every read, so a poll that outlives a remount follows the new native.
const geometry = {
	// Upstream's read swallows the timeout and reports its 800×600 fallback, which would reflow the app under the dialog.
	getWindowSize: () => size_under_dialog ?? win()?.getWindowSize?.(),
	getWindowInsets: () => win()?.getWindowInsets?.()
} as WindowSizeHost & WindowInsetsHost;

/** No native resize event exists, so this polls (every 100 ms), and only while an effect is reading. */
function polled<T>(
	read: (host: typeof geometry) => T,
	observe: (host: typeof geometry, callback: (value: T) => void) => () => void
): () => T {
	let value: T;
	let live = false;
	const subscribe = createSubscriber((update) => {
		// The observer reports its first read synchronously, inside the reading effect, which must not rerun for it.
		const stop = observe(geometry, (next) => {
			value = next;
			if (live) update();
		});
		live = true;
		return () => {
			stop();
			live = false;
		};
	});
	return () => {
		subscribe();
		return live ? value : read(geometry);
	};
}

// One poll for everything that watches the size: `window_size` and `media_query` readers and the renderer's
// `@media` rules, so they agree frame for frame and a Windows dialog stalls none of them.
const size_watchers = new Set<(size: WindowSize) => void>();
let stop_size: (() => void) | null = null;
let last_size: WindowSize | null = null;

function watch_size(callback: (size: WindowSize) => void): () => void {
	size_watchers.add(callback);
	if (stop_size === null) {
		stop_size = observeWindowSize(geometry, (next) => {
			last_size = next;
			for (const watcher of size_watchers) watcher(next);
		});
	} else {
		callback(last_size!);
	}
	return () => {
		size_watchers.delete(callback);
		if (size_watchers.size > 0) return;
		stop_size?.();
		stop_size = null;
		last_size = null;
	};
}

const DEFAULT_WINDOW_STATE: WindowState = {
	decorations: 'server',
	tiling: { top: false, right: false, bottom: false, left: false },
	controls: { minimize: false, maximize: false, fullscreen: false, windowMenu: false },
	maximized: false,
	fullscreen: false,
	active: false
};

/** Last successful state per native instance, so a transient UI-thread timeout does not flash `'server'`. */
const cached_state = new WeakMap<Native, WindowState>();

function normalize_window_state(state: NativeWindowState | WindowState): WindowState {
	return {
		decorations: state.decorations === 'client' ? 'client' : 'server',
		tiling: { ...state.tiling },
		controls: { ...state.controls },
		maximized: state.maximized,
		fullscreen: state.fullscreen,
		active: state.active
	};
}

function same_window_state(a: WindowState, b: WindowState): boolean {
	return (
		a.decorations === b.decorations &&
		a.maximized === b.maximized &&
		a.fullscreen === b.fullscreen &&
		a.active === b.active &&
		a.tiling.top === b.tiling.top &&
		a.tiling.right === b.tiling.right &&
		a.tiling.bottom === b.tiling.bottom &&
		a.tiling.left === b.tiling.left &&
		a.controls.minimize === b.controls.minimize &&
		a.controls.maximize === b.controls.maximize &&
		a.controls.fullscreen === b.controls.fullscreen &&
		a.controls.windowMenu === b.controls.windowMenu
	);
}

/** Raw native window state, or null when the renderer has no `getWindowState` (headless, wasm, or uninitialized/closing). */
export function read_window_state_raw(): WindowState | null {
	if (state_under_dialog) return normalize_window_state(state_under_dialog);
	const current = get_native();
	const raw = read_native((n) => {
		try {
			return (n as WindowNative).getWindowState?.() ?? null;
		} catch (error) {
			// Window may not be initialized yet or may be closing.
			if (/^Timed out after|GPUI (window|application|UI thread)/.test((error as Error).message)) return null;
			throw error;
		}
	});
	if (!raw) return null;
	const normalized = normalize_window_state(raw);
	if (current) cached_state.set(current, normalized);
	return normalized;
}

function read_window_state(): WindowState {
	const raw = read_window_state_raw();
	if (raw) return raw;
	const current = get_native();
	const cached = current ? cached_state.get(current) : undefined;
	return cached ? normalize_window_state(cached) : normalize_window_state(DEFAULT_WINDOW_STATE);
}

const state_watchers = new Set<(state: WindowState) => void>();
let stop_state: (() => void) | null = null;
let last_state: WindowState | null = null;

/** Polls `getWindowState` every 100 ms while at least one watcher is active; shared by `window_state` and the built-in titlebar. */
export function watch_window_state(callback: (state: WindowState) => void, initial?: WindowState | null): () => void {
	const unsubscribe = () => {
		state_watchers.delete(callback);
		if (state_watchers.size > 0) return;
		stop_state?.();
		stop_state = null;
		last_state = null;
	};
	state_watchers.add(callback);
	if (stop_state === null) {
		last_state = initial !== undefined ? (initial ?? normalize_window_state(DEFAULT_WINDOW_STATE)) : read_window_state();
		// Assign `stop_state` before invoking `callback` so a re-entrant subscription shares the one timer.
		const timer = setInterval(() => {
			const next = read_window_state();
			if (last_state && same_window_state(last_state, next)) return;
			last_state = next;
			for (const watcher of [...state_watchers]) {
				try {
					watcher(next);
				} catch (error) {
					console.error('[gpuix-svelte] window_state watcher failed:', error);
				}
			}
		}, 100);
		stop_state = () => clearInterval(timer);
	}
	if (initial === undefined) {
		try {
			callback(last_state!);
		} catch (error) {
			unsubscribe();
			throw error;
		}
	}
	return unsubscribe;
}

const size = polled(readWindowSize, (_host, callback) => watch_size(callback));
const insets = polled(readWindowInsets, observeWindowInsets);
const state = polled(read_window_state, (_host, callback) => watch_window_state(callback));

set_viewport_observer(watch_size);
set_on_native(register_waiting_fonts);

const warned_queries = new Set<string>();

/**
 * `matchMedia` for a window: `(min-width: 600px)`, `(width < 900px)`, `(orientation: portrait)` and
 * their `and` / comma combinations, reactive through the same poll as `window_size`. A query a window
 * cannot answer never matches, as a browser's `not all`, and is warned about once.
 */
export function media_query(query: string): MediaQueryState {
	const list = parse_media_query(query);
	if (list === null && !warned_queries.has(query)) {
		warned_queries.add(query);
		console.warn(`[gpuix-svelte] media_query("${query}") never matches on GPUI — a window answers only for ${MEDIA_FEATURES}`);
	}
	// A query with no answer never starts the poll either.
	if (list === null) return { current: false };
	return {
		get current() {
			return media_matches(list, size());
		}
	};
}

/** The window's logical size, reactive in a template or effect; 800×600 until a native exists. */
export const window_size: Readonly<WindowSize> = {
	get width() {
		return size().width;
	},
	get height() {
		return size().height;
	}
};

/** Safe-area, IME and combined insets and what follows from them, polled like `window_size`; zero headlessly. */
export const window_insets: Readonly<WindowInsets> = {
	get safeArea() {
		return insets().safeArea;
	},
	get ime() {
		return insets().ime;
	},
	get effective() {
		return insets().effective;
	},
	get keyboardTop() {
		return insets().keyboardTop;
	},
	get keyboardVisible() {
		return insets().keyboardVisible;
	},
	get visibleHeight() {
		return insets().visibleHeight;
	}
};

/**
 * Current window chrome state (`decorations`, `tiling`, `controls`, `maximized`, `fullscreen`, `active`),
 * polled like `window_size` while an effect reads it; fresh read outside effects, `"server"` defaults headlessly.
 */
export const window_state: Readonly<WindowState> = {
	get decorations() {
		return state().decorations;
	},
	get tiling() {
		return state().tiling;
	},
	get controls() {
		return state().controls;
	},
	get maximized() {
		return state().maximized;
	},
	get fullscreen() {
		return state().fullscreen;
	},
	get active() {
		return state().active;
	}
};
