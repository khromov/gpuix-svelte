/** Samples per pixel for each of @napi-rs/image's `JsColorType`s, L8 through Rgba32F. */
const CHANNELS = [1, 2, 3, 4, 1, 2, 3, 4, 3, 4];

/** Straight-alpha BGRA, GPUI's own order, from the native-endian samples of @napi-rs/image's `rawPixels()`. */
export function to_bgra(raw: Uint8Array, color_type: number, count: number): Uint8Array {
	const channels = CHANNELS[color_type];
	if (channels === undefined) throw new Error(`unknown colour type ${color_type}`);
	const samples = to_8bit(raw, color_type);
	if (samples.length !== count * channels) throw new Error(`${samples.length} samples for ${count} pixels of ${channels} channels`);

	const out = new Uint8Array(count * 4);
	const gray = channels < 3;
	const alpha = channels % 2 === 0;
	for (let i = 0, j = 0; j < out.length; i += channels, j += 4) {
		const red = samples[i];
		out[j] = gray ? red : samples[i + 2];
		out[j + 1] = gray ? red : samples[i + 1];
		out[j + 2] = red;
		out[j + 3] = alpha ? samples[i + channels - 1] : 255;
	}
	return out;
}

function to_8bit(raw: Uint8Array, color_type: number): Uint8Array {
	if (color_type < 4) return raw;
	// A wider view needs an aligned offset, which a copy always has.
	const bytes = raw.byteOffset % 4 === 0 ? raw : new Uint8Array(raw);
	const wide =
		color_type < 8
			? new Uint16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
			: new Float32Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 4);
	const scale = color_type < 8 ? 1 / 257 : 255;
	// Clamped, so a float past 1.0 saturates instead of wrapping.
	const out = new Uint8ClampedArray(wide.length);
	for (let i = 0; i < wide.length; i++) out[i] = wide[i] * scale;
	return new Uint8Array(out.buffer);
}
