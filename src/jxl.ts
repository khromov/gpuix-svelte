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

function path_of(src: string) {
	if (!/^(https?|file):/i.test(src)) return src;
	try {
		return new URL(src).pathname;
	} catch {
		return src;
	}
}

async function read(src: string, signal: AbortSignal): Promise<Uint8Array> {
	if (/^https?:/i.test(src)) {
		const response = await fetch(src, { signal });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return new Uint8Array(await response.arrayBuffer());
	}
	return readFile(/^file:/i.test(src) ? fileURLToPath(src) : src, { signal });
}

set_image_decoder({
	claims: (src) => /\.jxl$/i.test(path_of(src)),
	async paint(img, src, signal) {
		const image = new Transformer(await read(src, signal));
		const { width, height, colorType } = await image.metadata(false, signal);
		const pixels = await to_bgra(await image.rawPixels(signal), colorType, width * height, signal);
		// The upload can wait for a commit or a Windows file dialog, by when a later `src` may have replaced this one.
		const target = {
			get nativeId() {
				return signal.aborted ? null : img.nativeId;
			}
		};
		set_image_pixels(target, width, height, pixels, 'bgra');
	}
});
