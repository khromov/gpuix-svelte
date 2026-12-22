/**
 * `gpuix-svelte/jxl` decodes an `<img>`'s JPEG XL `src` through @napi-rs/image and uploads the pixels, so
 * native, which reads no JPEG XL, never sees that `src`. The files and their reference pixels are libjxl's
 * (test/jxl/README.md).
 */

import { createServer, type ServerResponse } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { flushSync } from 'svelte';
import { TestGpuixRenderer } from '@gpuix-svelte/native';
import { Transformer } from '@napi-rs/image';
import { bounds, check, find_test_id, finish, mount_headless, screenshot, settle, wait, wait_for } from 'gpuix-svelte/test';
import { to_bgra } from '../src/pixels.ts';
import { shared_cache } from '../src/shared-cache.ts';
import { set_image_decoder } from '../src/renderer.ts';
import Jxl from './Jxl.svelte';

const bgra = async (raw: number[] | Uint8Array, type: number, count: number) => Array.from(await to_bgra(Uint8Array.from(raw), type, count));
const bytes_of = (samples: ArrayLike<number>, Wide: Uint16ArrayConstructor | Float32ArrayConstructor) =>
	new Uint8Array(Wide.from(samples).buffer);
const rejected = async (promise: Promise<unknown>) => {
	try {
		await promise;
		return null;
	} catch (error) {
		return error instanceof Error && error.name === 'AbortError' ? 'aborted' : (error as Error).message;
	}
};
/** A pause with no pump, so nothing commits: the gap between a timer's update and the next frame. */
const idle = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

check('8-bit grey with alpha spreads the grey over blue, green and red', await bgra([10, 200, 30, 0], 1, 2), [10, 10, 10, 200, 30, 30, 30, 0]);
check('16-bit samples round to the nearest 8-bit step, not down', await bgra(bytes_of([65535, 16349, 0], Uint16Array), 6, 1), [0, 64, 255, 255]);
check('16-bit grey with alpha', await bgra(bytes_of([2570, 65535, 0, 0], Uint16Array), 5, 2), [10, 10, 10, 255, 0, 0, 0, 0]);
check('float samples clamp to 0–255 instead of wrapping', await bgra(bytes_of([1.5, 0.5, -0.2, 1], Float32Array), 9, 1), [0, 128, 255, 255]);
check('float RGB is opaque', await bgra(bytes_of([0.25, 0, 1], Float32Array), 8, 1), [255, 0, 64, 255]);
const unaligned = new Uint8Array(7);
unaligned.set(bytes_of([65535, 0, 32896], Uint16Array), 1);
check('samples at an odd offset are copied before a wide view reads them', Array.from(await to_bgra(unaligned.subarray(1), 6, 1)), [128, 0, 255, 255]);
check(
	'an unknown colour type, a short buffer and a stray byte reject rather than paint garbage',
	await Promise.all([rejected(to_bgra(new Uint8Array(4), 10, 1)), rejected(to_bgra(new Uint8Array(5), 2, 2)), rejected(to_bgra(new Uint8Array(7), 6, 1))]),
	['unknown colour type 10', '2 pixels need 6 bytes, not 5', '1 pixels need 6 bytes, not 7']
);
const large = 600_000;
const ramp = Uint8Array.from({ length: large }, (_, i) => i & 255);
let turned = false;
setImmediate(() => (turned = true));
const converted = await to_bgra(ramp, 0, large);
check(
	'a large image converts in slices that let the event loop run between them, to its last pixel',
	[turned, Array.from(converted.subarray(-4))],
	[true, [(large - 1) & 255, (large - 1) & 255, (large - 1) & 255, 255]]
);
const stop = new AbortController();
const stopped = to_bgra(ramp, 0, large, stop.signal);
stop.abort();
check('and an abort ends the conversion at the next slice', await rejected(stopped), 'aborted');

const later = <T>() => {
	let resolve!: (value: T) => void;
	let reject!: (error: Error) => void;
	const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
	return { promise, resolve, reject };
};
const live = () => new AbortController().signal;
const cache = shared_cache<number>(10, () => 4);
let runs = 0;
const signals: AbortSignal[] = [];
const run = (value: Promise<number> | number) => (signal: AbortSignal) => (runs++, signals.push(signal), Promise.resolve(value));

const first = later<number>();
const both = Promise.all([cache('a', run(first.promise), live()), cache('a', run(first.promise), live())]);
first.resolve(1);
check('callers asking for one key at once share one run', [await both, runs], [[1, 1], 1]);
check('and the kept result comes back without running again', [await cache('a', run(9), live()), runs], [1, 1]);

const second = later<number>();
const leaving = new AbortController();
const left = rejected(cache('b', run(second.promise), leaving.signal));
const staying = cache('b', run(second.promise), live());
leaving.abort();
second.resolve(2);
check('one caller moving on leaves the run going for the other', [await left, await staying, signals[1].aborted, runs], ['aborted', 2, false, 2]);

const third = later<number>();
const alone = new AbortController();
const abandoned = rejected(cache('c', run(third.promise), alone.signal));
alone.abort();
const gone = await abandoned;
const fresh = await cache('c', run(3), live());
check('once nobody waits the run is aborted, and the next caller starts afresh', [gone, signals[2].aborted, fresh, runs], ['aborted', true, 3, 4]);
third.resolve(0);
await third.promise;
check('and the abandoned run finishing late never replaces that newer result', [await cache('c', run(9), live()), runs], [3, 4]);

const failing = later<number>();
const failed = rejected(cache('d', run(failing.promise), live()));
failing.reject(new Error('broken'));
check('a failure is not kept, so the next caller tries again', [await failed, await cache('d', run(4), live()), runs], ['broken', 4, 6]);

const lru = shared_cache<string>(10, () => 4);
let lru_runs = 0;
const value = (v: string) => async () => (lru_runs++, v);
for (const key of ['x', 'y', 'x', 'z']) await lru(key, value(key), live());
const after_x = (await lru('x', value('x'), live()), lru_runs);
const after_y = (await lru('y', value('y'), live()), lru_runs);
check('past the budget the least recently used result goes first: y, not the x read after it', [after_x, after_y], [3, 4]);

const watched = new AbortController();
let listening = 0;
const add = watched.signal.addEventListener.bind(watched.signal);
const remove = watched.signal.removeEventListener.bind(watched.signal);
watched.signal.addEventListener = ((...args: Parameters<typeof add>) => (listening++, add(...args))) as typeof add;
watched.signal.removeEventListener = ((...args: Parameters<typeof remove>) => (listening--, remove(...args))) as typeof remove;
await cache('e', run(5), watched.signal);
check("a finished wait takes its listener off the caller's signal, which would otherwise hold the result past its eviction", listening, 0);

const sized = shared_cache<number>(10, (v) => v);
let sized_runs = 0;
const size = (v: number) => async () => (sized_runs++, v);
await sized('fits', size(6), live());
await sized('huge', size(12), live());
const after_huge = (await sized('huge', size(12), live()), sized_runs);
const after_fits = (await sized('fits', size(6), live()), sized_runs);
check('a result bigger than the whole budget is never kept, and pushes nothing else out', [after_huge, after_fits], [3, 3]);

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
const requests = new Map<string, number>();
/** Requests for `/hold-*.jxl` get no answer, so a test decides when their decode could finish; each records whether the client hung up. */
const held = new Map<string, { response: ServerResponse; closed: boolean }>();
const server = createServer((request, response) => {
	const path = request.url?.split('?')[0] ?? '';
	requests.set(path, (requests.get(path) ?? 0) + 1);
	if (path === '/grayscale.JXL') response.end(served);
	else if (path.startsWith('/hold-')) {
		const entry = { response, closed: false };
		held.set(path, entry);
		response.on('close', () => (entry.closed = !response.writableEnded));
	} else response.writeHead(404).end();
});
await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const HTTP = `${origin}/grayscale.JXL?v=2`;

const { component, native } = mount_headless(Jxl, { width: 520, height: 200 });
const app = component as unknown as {
	show(srcs: (string | null)[]): void;
	set(index: number, src: string | null): void;
	truncate(length: number): void;
	rerender(): void;
};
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
const clear = srcs.get(id(1))?.[0] as string;
const placeholder = new Transformer(Buffer.from(clear.replace(/^data:image\/png;base64,/, ''), 'base64'));
const { width: clear_width, height: clear_height } = await placeholder.metadata();
check(
	'each new <img> gets the same clear 1×1 PNG as its src at once, never native\'s "no src" box, and never its .jxl src',
	[[1, 2, 3, 4, 5, 6].map((i) => srcs.get(id(i))), clear_width, clear_height, Array.from(await placeholder.rawPixels()).at(-1)],
	[Array(6).fill([clear]), 1, 1, 0]
);

await Promise.all([shown(1, 924, 1386), shown(2, 1024, 1024), shown(3, 200, 200), shown(4, 50, 80), shown(5, 32, 32), shown(6, 1088, 64)]);
check(
	"the decoded pixels go up once, as BGRA at the file's own size",
	[1, 2, 3, 4, 5, 6].map((i) => of(i).map((u) => u.format)),
	Array(6).fill(['bgra'])
);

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
const gradient = [0, 136, 272, 408, 544, 680, 816, 952, 1087].map((x) => pixel(last(6), x, 32)[0]);
check('16-bit grey ramps from black to white, left to right', [gradient[0], gradient.at(-1), gradient.every((v, k) => k === 0 || v > gradient[k - 1])], [5, 254, true]);

/** What the window painted, sampled at a point inside an element's box. */
async function capture() {
	const shot = new Transformer(readFileSync(screenshot(join(tmpdir(), `gpuix-svelte-jxl-${process.pid}.png`))));
	const shot_width = (await shot.metadata()).width;
	const scale = shot_width / native.getWindowSize().width;
	const painted = await shot.rawPixels();
	return (index: number, x: number, y: number) => {
		const box = bounds(id(index))!;
		const p = (Math.round((box.y + y) * scale) * shot_width + Math.round((box.x + x) * scale)) * 4;
		return [painted[p], painted[p + 1], painted[p + 2]];
	};
}
const at = await capture();
check(
	'native paints them: the grey body, the white row through the clear corner, and the opaque corner',
	[near(at(4, 30, 30), [118, 118, 118], 6), near(at(2, 5, 3), [255, 255, 255], 6), near(at(2, 55, 3), pixel(alpha, 938, 51).slice(0, 3), 24)],
	[true, true, true]
);

await wait_for(() => srcs.get(id(7))?.length === 2 && srcs.get(id(8))?.length === 2, { timeout: 5000, label: 'the failed files reaching native' });
check(
	'a file that fails to decode, or is missing, goes to native after all, which shows its own load failure',
	[srcs.get(id(7)), srcs.get(id(8)), of(7).length + of(8).length],
	[[clear, BROKEN], [clear, MISSING], 0]
);
check(
	'and each failure is warned about, naming the file',
	[BROKEN, MISSING].map((file) => warnings.some((w) => w.startsWith(`[gpuix-svelte] could not decode <img src="${file}">: `))),
	[true, true]
);

await Promise.all([shown(9, 924, 1386), shown(11, 32, 32), shown(12, 200, 200)]);
check(
	'a file: URL, and an http URL with a query and an upper-case extension, decode too',
	[srcs.get(id(11)), srcs.get(id(12)), pixel(last(12), 100, 100)],
	[[clear], [clear], pixel(last(3), 100, 100)]
);

const before = of(2).length;
app.set(2, TRAFFIC);
await shown(2, 50, 80);
check(
	'a new .jxl src on an <img> already showing a decode leaves that picture up until its own is ready',
	[srcs.get(id(2)), of(2).slice(before).map((u) => `${u.width}×${u.height}`)],
	[[clear], ['50×80']]
);

app.set(3, `${origin}/hold-a.jxl`);
settle();
await wait_for(() => held.has('/hold-a.jxl'), { label: 'the held request' });
app.set(3, TRAFFIC);
settle();
await Promise.all([shown(3, 50, 80), wait_for(() => held.get('/hold-a.jxl')?.closed, { label: 'the held request to be dropped' })]);
check('a later src aborts the download it replaced', [held.get('/hold-a.jxl')?.closed, last(3)?.width], [true, 50]);

app.set(13, `${origin}/hold-b.jxl`);
settle();
await wait_for(() => held.has('/hold-b.jxl'), { label: 'the second held request' });
const pending = await capture();
check(
	'while the download is held the <img> paints clear, over the white row, where a failed one paints native\'s box',
	[near(pending(13, 30, 3), [255, 255, 255], 6), near(pending(7, 30, 3), [255, 255, 255], 6)],
	[true, false]
);
app.truncate(13);
settle();
await wait_for(() => held.get('/hold-b.jxl')?.closed, { label: 'the request of a removed <img> to be dropped' });
check('removing the <img> aborts its download too', held.get('/hold-b.jxl')?.closed, true);

// Each decode lands while the batch is still queued, so its upload waits for the commit, which the PNG src reaches first.
app.set(13, SPLINE);
app.set(14, SPLINE);
app.set(15, MISSING);
flushSync();
await idle(300);
app.set(13, PNG);
flushSync();
settle();
check(
	'an upload that waited for the commit is dropped once a later src got there first, while the one beside it lands',
	[srcs.get(id(13)), of(13).length, of(14).map((u) => `${u.width}×${u.height}`)],
	[[clear, PNG], 0, ['32×32']]
);
check('and a decode that fails before that commit still leaves native its own failure, after the clear image', [srcs.get(id(15)), of(15).length], [[clear, MISSING], 0]);

app.set(4, null);
app.set(10, null);
settle();
check(
	'removing a decoded src empties native, which keeps uploaded pixels through a null one, while any other src passes through',
	[srcs.get(id(4)), srcs.get(id(10))],
	[[clear, ''], [PNG, null]]
);
app.set(4, SPLINE);
settle();
await shown(4, 32, 32);
check('and a .jxl src after that starts clear again rather than on native\'s "no src" box', srcs.get(id(4)), [clear, '', clear]);

let decodes = 0;
const raw_pixels = Transformer.prototype.rawPixels;
Transformer.prototype.rawPixels = function (signal) {
	decodes++;
	return raw_pixels.call(this, signal);
};

let count = decodes;
const uploaded = uploads.length;
for (let i = 0; i < 30; i++) {
	app.rerender();
	settle();
}
await wait(100);
check('re-rendering every <img> 30 times neither decodes nor uploads anything again', [decodes - count, uploads.length - uploaded], [0, 0]);

const copy = join(tmpdir(), `gpuix-svelte-jxl-${process.pid}.jxl`);
writeFileSync(copy, readFileSync(TRAFFIC));
count = decodes;
app.set(16, copy);
app.set(17, copy);
app.set(18, copy);
settle();
await Promise.all([shown(16, 50, 80), shown(17, 50, 80), shown(18, 50, 80)]);
check('three <img>s showing one new file decode it once', decodes - count, 1);

count = decodes;
app.truncate(16);
settle();
app.set(16, copy);
settle();
await shown(16, 50, 80);
check('an <img> shown again reuses the decoded pixels', [decodes - count, of(16).length], [0, 1]);

writeFileSync(copy, readFileSync(SPLINE));
count = decodes;
app.truncate(16);
settle();
app.set(16, copy);
settle();
await shown(16, 32, 32);
check('a file changed on disk decodes again', decodes - count, 1);

app.set(17, `${origin}/hold-c.jxl`);
app.set(18, `${origin}/hold-c.jxl`);
settle();
await wait_for(() => held.has('/hold-c.jxl'), { label: 'the shared held request' });
app.set(17, TRAFFIC);
settle();
await wait(100);
const kept_open = held.get('/hold-c.jxl')?.closed === false;
held.get('/hold-c.jxl')!.response.end(served);
await shown(18, 200, 200);
check(
	'two <img>s waiting on one download share it, and it keeps going when one of them moves on',
	[requests.get('/hold-c.jxl'), kept_open],
	[1, true]
);

count = decodes;
app.set(19, relative(process.cwd(), copy));
app.set(20, pathToFileURL(copy).href);
settle();
await Promise.all([shown(19, 32, 32), shown(20, 32, 32)]);
check('a relative path and a file: URL for a file already decoded reuse it', decodes - count, 0);

const second_mount = `${origin}/hold-d.jxl`;
app.set(21, second_mount);
settle();
await wait_for(() => held.has('/hold-d.jxl'), { label: 'the request from the first mount' });
const errors: unknown[] = [];
const log_error = console.error;
console.error = (...args: unknown[]) => void errors.push(args);
const again = mount_headless(Jxl, { width: 200, height: 100 });
await wait_for(() => held.get('/hold-d.jxl')?.closed, { label: 'the first mount\'s download to be dropped' });
console.error = log_error;
check('mounting again aborts what the earlier mount was decoding, whose element ids the new window would reject', [held.get('/hold-d.jxl')?.closed, errors], [true, []]);

const fresh_app = again.component as unknown as typeof app;
fresh_app.show([SPLINE]);
settle();
await shown(0, 32, 32);
set_image_decoder(null);
fresh_app.set(0, null);
settle();
check('removing a decoded src still empties native after the decoder is gone', srcs.get(id(0))?.at(-1), '');

for (const { response } of held.values()) response.destroy();
server.close();
finish('jxl', 47);
