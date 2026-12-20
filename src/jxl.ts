/**
 * `import 'gpuix-svelte/jxl'` once, before `render()`, and an `<img>` whose `src` names a JPEG XL
 * file shows it: native decodes no JPEG XL, so @napi-rs/image, an optional peer, does it off the main thread.
 */

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { Transformer } from '@napi-rs/image';
import { set_image_decoder } from './renderer.ts';
import { set_image_pixels } from './window.ts';
import { to_bgra } from './pixels.ts';
import type { ShadowNode } from './types.ts';

const CLEAR = new Uint8Array(4);
/** The native node each `<img>` last showed a decode on, where a new `src` leaves the old picture up until its own is ready. */
const painted = new WeakMap<ShadowNode, number>();

function path_of(src: string) {
	if (!/^(https?|file):/i.test(src)) return src;
	try {
		return new URL(src).pathname;
	} catch {
		return src;
	}
}

async function read(src: string): Promise<Uint8Array> {
	if (/^https?:/i.test(src)) {
		const response = await fetch(src);
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return new Uint8Array(await response.arrayBuffer());
	}
	return readFile(/^file:/i.test(src) ? fileURLToPath(src) : src);
}

set_image_decoder({
	claims: (src) => /\.jxl$/i.test(path_of(src)),
	async paint(img, src, current) {
		// Native draws a "no src" box for an `<img>` with nothing to show, which would last as long as the decode.
		if (painted.get(img) !== img.nativeId) set_image_pixels(img, 1, 1, CLEAR, 'bgra');
		const image = new Transformer(await read(src));
		const { width, height, colorType } = await image.metadata();
		const pixels = to_bgra(await image.rawPixels(), colorType, width * height);
		if (!current() || img.nativeId === null) return;
		painted.set(img, img.nativeId);
		set_image_pixels(img, width, height, pixels, 'bgra');
	}
});
