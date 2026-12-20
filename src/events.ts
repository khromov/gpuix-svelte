/**
 * Maps Svelte's lowercased event names (`mouseenter`) onto GPUI's camelCase ones (`mouseEnter`),
 * statically checked against every `on*` handler prop declared by `@gpuix-svelte/native/host`.
 */

import type { CodeProps, DiffProps, HostProps, InputProps, MarkdownProps, VirtualListProps } from '@gpuix-svelte/native/host';
import { set_of } from './style.ts';

type EventPropsOf<T> = T extends unknown ? Extract<keyof T, `on${string}`> : never;
type BuiltInEventName = EventPropsOf<HostProps | InputProps | CodeProps | DiffProps | MarkdownProps | VirtualListProps> extends `on${infer Rest}`
	? Uncapitalize<Rest>
	: never;

const BUILT_IN_EVENTS: readonly BuiltInEventName[] = [
	'toggleFile',
	'showMore',
	'lineClick',
	'linkClick',
	'visibleRange',
	'highlight',
	'motionComplete',
	'change',
	'submit',
	'click',
	'auxClick',
	'mouseDown',
	'mouseUp',
	'mouseEnter',
	'mouseLeave',
	'mouseMove',
	'mouseDownOutside',
	'keyDown',
	'keyUp',
	'focus',
	'blur',
	'scroll',
	'layout',
	'scrollChange',
	'fileDrop'
];

// Compile-time exhaustiveness check against `@gpuix-svelte/native/host`'s event prop interfaces.
set_of<BuiltInEventName>()([
	'toggleFile',
	'showMore',
	'lineClick',
	'linkClick',
	'visibleRange',
	'highlight',
	'motionComplete',
	'change',
	'submit',
	'click',
	'auxClick',
	'mouseDown',
	'mouseUp',
	'mouseEnter',
	'mouseLeave',
	'mouseMove',
	'mouseDownOutside',
	'keyDown',
	'keyUp',
	'focus',
	'blur',
	'scroll',
	'layout',
	'scrollChange',
	'fileDrop'
]);

/** Every built-in element event native reports. */
export const GPUI_EVENTS: readonly string[] = BUILT_IN_EVENTS;

/** Not element events: they arrive on the id handed to `setWindowKeyEvents` (see `on_window_key`). */
export const WINDOW_KEY_EVENTS: Partial<Record<string, 'windowKeyDown' | 'windowKeyUp'>> = {
	keydown: 'windowKeyDown',
	keyup: 'windowKeyUp'
};

const BY_LOWERCASE = new Map(GPUI_EVENTS.map((name) => [name.toLowerCase(), name]));

/** The GPUI spelling of an event name as Svelte spells it (`mouseenter`), or null if GPUI has no such event. */
export function to_gpui_event(type: string): string | null {
	return BY_LOWERCASE.get(type.toLowerCase()) ?? null;
}
