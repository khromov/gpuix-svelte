/**
 * The `browser` condition's entry: everything `index.ts` has except `render_hot`,
 * whose `node:fs` watch cannot resolve in a browser bundle. `dom.ts` mirrors this
 * list for builds without the `svelte-custom-renderer` condition.
 */

/** True on GPUI, native window or wasm canvas alike; `dom.ts` answers false. Decided per build, so it can be read before anything is mounted. */
export const IS_GPUIX: boolean = true;

export { render } from './render.ts';
export {
	default as renderer,
	set_native,
	get_native,
	create_root,
	commit,
	is_dirty,
	set_auto_commit,
	dispatch,
	set_css_vars,
	set_keyboard_focus_dim,
	on_window_key,
	on_selection_change,
	dismiss_layer
} from './renderer.ts';
export { dismiss_scope } from './layers.ts';
export { parse_css_text, build_style } from './style.ts';
export { to_gpui_event, GPUI_EVENTS } from './events.ts';
export {
	set_window_title,
	activate_window,
	minimize_window,
	zoom_window,
	toggle_fullscreen,
	close_window,
	start_window_move,
	start_window_resize,
	prompt_for_paths,
	read_native,
	blur,
	focus_element,
	focused_element,
	focus_next,
	focus_previous,
	focus_next_within,
	focus_previous_within,
	scroll_into_view,
	set_image,
	set_image_pixels,
	register_font,
	elements_at,
	selected_text,
	clear_selection
} from './window.ts';
/** Whether native 0.11's terminal mode draws the app inside the terminal, where there is no title bar; false until `render()` opened the window. */
export { isTerminal as is_terminal } from '@gpuix-svelte/native';
export { TextSearch, find_ranges, type TextSearchOptions, type SearchMatches } from './search.ts';
export { rtl_words, rtl_line, rtl_lines } from './rtl.ts';
export { rtl_display } from './rtl-display.ts';
export type {
	ShadowNode,
	ShadowAttrs,
	NodeKind,
	EventHandler,
	GpuixEvent,
	GpuiStyle,
	StyleValue,
	StyleRule,
	ClassRule,
	Mutation,
	NativeSink,
	Native,
	RenderOptions,
	AppOptions,
	WindowKeyType,
	DismissLayer,
	DismissScope,
	PixelFormat,
	AnyComponent,
	WindowDecorations,
	WindowState
} from './types.ts';
export type { GpuixTheme, HighlightSpec, MotionProps } from '@gpuix-svelte/native/host';
export {
	set_debug_overlay,
	cycle_debug_overlay,
	debug_overlay,
	debug_overlay_stats,
	reset_debug_overlay_stats
} from './window.ts';
export type { DebugFrameOverlayMode, DebugFrameOverlayStats } from '@gpuix-svelte/native/host';
export { window_size, window_insets, window_state, media_query } from './window.ts';
export type {
	WindowSize,
	WindowInsets,
	EdgeInsets,
	WindowControlsState,
	WindowTiling,
	WindowResizeEdge
} from '@gpuix-svelte/native/host';
export type { MediaQueryState } from './types.ts';
