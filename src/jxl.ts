/**
 * `import 'gpuix-svelte/jxl'` once, before `render()`, and an `<img>` whose `src` names a JPEG XL
 * file shows it: native decodes no JPEG XL, so @napi-rs/image, an optional peer, does it off the main thread.
 */

import { readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Transformer } from '@napi-rs/image';
import { set_image_decoder } from './renderer.ts';
import { set_image_pixels } from './window.ts';
import { to_bgra } from './pixels.ts';
import { shared_cache } from './shared-cache.ts';

interface Decoded {
	width: number;
	height: number;
	pixels: Uint8Array;
}

const decoded = shared_cache<Decoded>(256 * 1024 * 1024, (image) => image.pixels.byteLength);

const is_http = (src: string) => /^https?:/i.test(src);
const file_of = (src: string) => (/^file:/i.test(src) ? fileURLToPath(src) : src);

function path_of(src: string) {
	if (!/^(https?|file):/i.test(src)) return src;
	try {
		return new URL(src).pathname;
	} catch {
		return src;
	}
}

/** A file's key is its absolute path, whatever the spelling or working directory, and changes with the file, so an edited one decodes again. */
async function key_of(src: string) {
	if (is_http(src)) return src;
	const file = resolve(file_of(src));
	const { mtimeMs, size } = await stat(file);
	return `${file}\0${mtimeMs}\0${size}`;
}

async function read(src: string, signal: AbortSignal): Promise<Uint8Array> {
	if (is_http(src)) {
		const response = await fetch(src, { signal });
		if (!response.ok) throw new Error(`HTTP ${response.status}`);
		return new Uint8Array(await response.arrayBuffer());
	}
	return readFile(file_of(src), { signal });
}

async function decode(src: string, signal: AbortSignal): Promise<Decoded> {
	const image = new Transformer(await read(src, signal));
	const { width, height, colorType } = await image.metadata(false, signal);
	return { width, height, pixels: await to_bgra(await image.rawPixels(signal), colorType, width * height, signal) };
}

set_image_decoder({
	claims: (src) => /\.jxl$/i.test(path_of(src)),
	async paint(img, src, signal) {
		const { width, height, pixels } = await decoded(await key_of(src), (run) => decode(src, run), signal);
		// The upload can wait for a commit or a Windows file dialog, by when a later `src` may have replaced this one.
		const target = {
			get nativeId() {
				return signal.aborted ? null : img.nativeId;
			}
		};
		set_image_pixels(target, width, height, pixels, 'bgra');
	}
});
