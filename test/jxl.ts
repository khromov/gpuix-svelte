/**
 * `gpuix-svelte/jxl` decodes an `<img>`'s JPEG XL `src` through @napi-rs/image and uploads the pixels, so
 * native, which reads no JPEG XL, never sees that `src`. The files and their reference pixels are libjxl's
 * (test/jxl/README.md).
 */

import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TestGpuixRenderer } from '@gpuix/native';
import { Transformer } from '@napi-rs/image';
import { bounds, check, find_test_id, finish, mount_headless, screenshot, settle, wait, wait_for } from 'gpuix-svelte/test';
import { to_bgra } from '../src/pixels.ts';
import Jxl from './Jxl.svelte';

const bgra = (raw: number[] | Uint8Array, type: number, count: number) => Array.from(to_bgra(Uint8Array.from(raw), type, count));
const bytes_of = (samples: ArrayLike<number>, Wide: Uint16ArrayConstructor | Float32ArrayConstructor) =>
	new Uint8Array(Wide.from(samples).buffer);
const thrown = (call: () => unknown) => {
	try {
		call();
		return null;
	} catch (error) {
		return (error as Error).message;
	}
};

check('8-bit grey with alpha spreads the grey over blue, green and red', bgra([10, 200, 30, 0], 1, 2), [10, 10, 10, 200, 30, 30, 30, 0]);
check('16-bit samples round to the nearest 8-bit step, not down', bgra(bytes_of([65535, 16349, 0], Uint16Array), 6, 1), [0, 64, 255, 255]);
check('16-bit grey with alpha', bgra(bytes_of([2570, 65535, 0, 0], Uint16Array), 5, 2), [10, 10, 10, 255, 0, 0, 0, 0]);
check('float samples clamp to 0–255 instead of wrapping', bgra(bytes_of([1.5, 0.5, -0.2, 1], Float32Array), 9, 1), [0, 128, 255, 255]);
check('float RGB is opaque', bgra(bytes_of([0.25, 0, 1], Float32Array), 8, 1), [255, 0, 64, 255]);
const unaligned = new Uint8Array(7);
unaligned.set(bytes_of([65535, 0, 32896], Uint16Array), 1);
check('samples at an odd offset are copied before a wide view reads them', Array.from(to_bgra(unaligned.subarray(1), 6, 1)), [128, 0, 255, 255]);
check(
	'an unknown colour type and a short buffer throw rather than paint garbage',
	[thrown(() => to_bgra(new Uint8Array(4), 10, 1)), thrown(() => to_bgra(new Uint8Array(5), 2, 2))],
	['unknown colour type 10', '5 samples for 2 pixels of 3 channels']
);

const fixture = (name: string) => fileURLToPath(new URL(`./jxl/${name}.jxl`, import.meta.url));
const SUNSET = fixture('sunset_logo');
const ALPHA = fixture('alpha_triangles');
const GRAY = fixture('grayscale');
const TRAFFIC = fixture('cropped_traffic_light');
const SPLINE = fixture('spline_on_first_frame');
const PQ = fixture('pq_gradient');
const BROKEN = fixture('splines');
const MISSING = fixture('missing');
const PNG = fileURLToPath(new URL('../assets/icon.png', import.meta.url));

interface Upload {
	id: number;
	width: number;
	height: number;
	format: string;
	pixels: Uint8Array;
}
const uploads: Upload[] = [];
const srcs = new Map<number, unknown[]>();
const proto = TestGpuixRenderer.prototype;
const set_image_pixels = proto.setImagePixels;
proto.setImagePixels = function (id, width, height, pixels, format) {
	uploads.push({ id, width, height, format: format ?? 'rgba', pixels: Uint8Array.from(pixels) });
	return set_image_pixels.call(this, id, width, height, pixels, format);
};
const apply_batch = proto.applyBatch;
proto.applyBatch = function (json) {
	for (const op of JSON.parse(json) as unknown[][]) {
		if (op[0] === 'setCustomProp' && op[2] === 'src') srcs.set(op[1] as number, [...(srcs.get(op[1] as number) ?? []), op[3]]);
	}
	return apply_batch.call(this, json);
};
const warnings: string[] = [];
console.warn = (...args: unknown[]) => void warnings.push(args.map(String).join(' '));

const served = readFileSync(GRAY);
const server = createServer((request, response) => {
	if (request.url?.startsWith('/grayscale.JXL')) response.end(served);
	else response.writeHead(404).end();
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const HTTP = `http://127.0.0.1:${(server.address() as AddressInfo).port}/grayscale.JXL?v=2`;

const { component } = mount_headless(Jxl, { width: 520, height: 200 });
const app = component as unknown as { show(srcs: (string | null)[]): void; set(index: number, src: string | null): void };
const id = (index: number) => find_test_id(`img-${index}`)!.id;
const of = (index: number) => uploads.filter((u) => u.id === id(index));
const last = (index: number) => of(index).at(-1);
const shown = (index: number, width: number, height: number) =>
	wait_for(() => last(index)?.width === width && last(index)?.height === height, { timeout: 5000, label: `img-${index} at ${width}×${height}` });
/** RGBA at a point of what was uploaded as BGRA. */
const pixel = (upload: Upload | undefined, x: number, y: number) => {
	const at = (y * upload!.width + x) * 4;
	const p = upload!.pixels;
	return [p[at + 2], p[at + 1], p[at], p[at + 3]];
};
const near = (actual: number[], expected: number[], within = 1) => actual.every((v, k) => Math.abs(v - expected[k]) <= within);

app.show([SUNSET]);
await wait(50);
check('without gpuix-svelte/jxl, a .jxl src goes to native as it is', [srcs.get(id(0)), uploads.length], [[SUNSET], 0]);

await import('gpuix-svelte/jxl');
app.show([SUNSET, SUNSET, ALPHA, GRAY, TRAFFIC, SPLINE, PQ, BROKEN, MISSING, SUNSET, PNG, pathToFileURL(SPLINE).href, HTTP]);
settle();
check(
	'each new <img> gets a clear 1×1 image at once, so native never draws its "no src" box while the file decodes',
	[1, 2, 3, 4, 5, 6].map((i) => [of(i)[0]?.width, of(i)[0]?.height, of(i)[0]?.format]),
	Array(6).fill([1, 1, 'bgra'])
);

await Promise.all([shown(1, 924, 1386), shown(2, 1024, 1024), shown(3, 200, 200), shown(4, 50, 80), shown(5, 32, 32), shown(6, 1088, 64)]);
check('native never sees a decoded .jxl src', [1, 2, 3, 4, 5, 6].map((i) => srcs.get(id(i)) ?? null), Array(6).fill(null));

const sunset = last(1);
check(
	'10-bit RGBA matches the conformance reference within one step',
	[pixel(sunset, 10, 10), pixel(sunset, 462, 693), pixel(sunset, 919, 1381), pixel(sunset, 600, 300)].map((p, k) =>
		near(p, [[0, 64, 149, 255], [143, 88, 58, 255], [0, 84, 193, 255], [52, 176, 217, 255]][k])
	),
	[true, true, true, true]
);
const alpha = last(2);
check(
	'9-bit RGBA keeps its straight alpha, clear and opaque where the reference has it',
	[pixel(alpha, 10, 10), pixel(alpha, 512, 512), pixel(alpha, 1013, 10), pixel(alpha, 10, 1013), pixel(alpha, 300, 700)].map((p, k) =>
		near(p, [[128, 2, 255, 0], [128, 128, 127, 0], [0, 253, 127, 255], [255, 2, 127, 255], [228, 75, 133, 255]][k])
	),
	[true, true, true, true, true]
);
check(
	'8-bit grey matches the reference, spread over all three channels',
	[pixel(last(3), 0, 0), pixel(last(3), 100, 100), pixel(last(3), 199, 199), pixel(last(3), 150, 20)].map((p, k) =>
		near(p, [[0, 0, 0, 255], [164, 164, 164, 255], [255, 255, 255, 255], [142, 142, 142, 255]][k])
	),
	[true, true, true, true]
);
check('8-bit RGBA: the traffic light has a red lamp on a grey body', [pixel(last(4), 30, 22), pixel(last(4), 30, 60)], [[236, 24, 24, 255], [118, 118, 118, 255]]);
check('8-bit RGB: the spline is brighter than the frame around it', [pixel(last(5), 16, 16), pixel(last(5), 0, 0)], [[0, 191, 191, 255], [0, 19, 19, 255]]);
const ramp = [0, 136, 272, 408, 544, 680, 816, 952, 1087].map((x) => pixel(last(6), x, 32)[0]);
check('16-bit grey ramps from black to white, left to right', [ramp[0], ramp.at(-1), ramp.every((v, k) => k === 0 || v > ramp[k - 1])], [5, 254, true]);

const shot = new Transformer(readFileSync(screenshot(join(tmpdir(), `gpuix-svelte-jxl-${process.pid}.png`))));
const window_width = (await shot.metadata()).width;
const painted = await shot.rawPixels();
const at = (index: number, x: number, y: number) => {
	const box = bounds(id(index))!;
	const p = ((Math.round(box.y) + y) * window_width + Math.round(box.x) + x) * 4;
	return [painted[p], painted[p + 1], painted[p + 2]];
};
check(
	'native paints them: the grey body, the white row through the clear corner, and the opaque corner',
	[near(at(4, 30, 30), [118, 118, 118], 6), near(at(2, 5, 3), [255, 255, 255], 6), near(at(2, 55, 3), pixel(alpha, 938, 51).slice(0, 3), 24)],
	[true, true, true]
);

await wait_for(() => srcs.has(id(7)) && srcs.has(id(8)), { timeout: 5000, label: 'the failed files reaching native' });
check(
	'a file that fails to decode, or is missing, goes to native after all, which shows its own load failure',
	[srcs.get(id(7)), srcs.get(id(8))],
	[[BROKEN], [MISSING]]
);
check(
	'and each failure is warned about, naming the file',
	[BROKEN, MISSING].map((file) => warnings.some((w) => w.startsWith(`[gpuix-svelte] could not decode <img src="${file}">: `))),
	[true, true]
);

await Promise.all([shown(9, 924, 1386), shown(11, 32, 32), shown(12, 200, 200)]);
check(
	'a file: URL, and an http URL with a query and an upper-case extension, decode too',
	[srcs.get(id(11)) ?? null, srcs.get(id(12)) ?? null, pixel(last(12), 100, 100)],
	[null, null, pixel(last(3), 100, 100)]
);

const before = of(2).length;
app.set(2, TRAFFIC);
await shown(2, 50, 80);
check(
	'a new .jxl src on an <img> already showing a decode leaves that picture up until its own is ready',
	of(2).slice(before).map((u) => `${u.width}×${u.height}`),
	['50×80']
);

// The slow file, then the fast one, so the slow decode lands last; img-5 decodes the slow file alongside, to show when it has.
app.set(3, SUNSET);
app.set(5, SUNSET);
settle();
app.set(3, TRAFFIC);
settle();
await Promise.all([shown(3, 50, 80), shown(5, 924, 1386)]);
await wait(200);
check('a decode that a later src overtook paints nothing when it lands', [last(3)?.width, of(3).some((u) => u.width === 924)], [50, false]);

app.set(4, null);
app.set(10, null);
settle();
check(
	'removing a decoded src empties native, which keeps uploaded pixels through a null one, while any other src passes through',
	[srcs.get(id(4)), srcs.get(id(10))],
	[[''], [PNG, null]]
);

server.close();
finish('jxl', 23);
