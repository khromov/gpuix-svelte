/** Samples per pixel for each of @napi-rs/image's `JsColorType`s, L8 through Rgba32F. */
const CHANNELS = [1, 2, 3, 4, 1, 2, 3, 4, 3, 4];
/** Pixels converted between yields to the event loop, a couple of milliseconds' work, so a large image doesn't hold up frames. */
const SLICE = 1 << 18;

const next_turn = () => new Promise((resolve) => setImmediate(resolve));

/** Straight-alpha BGRA, GPUI's own order, from the native-endian samples of @napi-rs/image's `rawPixels()`. */
export async function to_bgra(raw: Uint8Array, color_type: number, count: number, signal?: AbortSignal): Promise<Uint8Array> {
	const channels = CHANNELS[color_type];
	if (channels === undefined) throw new Error(`unknown colour type ${color_type}`);
	const size = color_type < 4 ? 1 : color_type < 8 ? 2 : 4;
	const expected = count * channels * size;
	if (raw.byteLength !== expected) throw new Error(`${count} pixels need ${expected} bytes, not ${raw.byteLength}`);

	// A wider view needs an aligned offset, which a copy always has.
	const bytes = size > 1 && raw.byteOffset % size !== 0 ? new Uint8Array(raw) : raw;
	const samples =
		size === 1
			? bytes
			: size === 2
				? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
				: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
	const scale = size === 1 ? 1 : size === 2 ? 1 / 257 : 255;
	// Clamped, so every sample rounds and a float past 1.0 saturates instead of wrapping.
	const out = new Uint8ClampedArray(count * 4);
	const gray = channels < 3;
	const alpha = channels % 2 === 0;
	for (let start = 0; start < count; start += SLICE) {
		if (start > 0) await next_turn();
		signal?.throwIfAborted();
		const end = Math.min(count, start + SLICE) * 4;
		for (let i = start * channels, j = start * 4; j < end; i += channels, j += 4) {
			const red = samples[i] * scale;
			out[j] = gray ? red : samples[i + 2] * scale;
			out[j + 1] = gray ? red : samples[i + 1] * scale;
			out[j + 2] = red;
			out[j + 3] = alpha ? samples[i + channels - 1] * scale : 255;
		}
	}
	return new Uint8Array(out.buffer);
}
