<script lang="ts">
	import { readFileSync, statSync } from 'node:fs';
	import {
		minimize_window,
		zoom_window,
		toggle_fullscreen,
		close_window,
		start_window_move,
		window_state,
		prompt_for_paths,
		on_selection_change,
		scroll_into_view,
		focus_next_within,
		focus_previous_within,
		set_image,
		set_image_pixels,
		type GpuixEvent,
		type ShadowNode
	} from 'gpuix-svelte';
	import Scroller from 'gpuix-svelte/components/Scroller.svelte';
	import { onDestroy } from 'svelte';

	const IMAGE = /\.(png|jpe?g|gif|webp|bmp|svg|tiff?|ico|jxl)$/i;
	const JPEG_XL = /\.jxl$/i;

	let paths = $state<string[]>([]);
	let picker_note = $state('');
	let drop_note = $state('Drop files from Finder here');
	let preview: ShadowNode | null = null;

	async function choose() {
		try {
			const picked = await prompt_for_paths({ files: true, multiple: true, prompt: 'Show' });
			picker_note = picked ? `${picked.length} picked` : 'cancelled';
			if (picked) paths = picked;
		} catch (error) {
			picker_note = (error as Error).message;
		}
	}

	function dropped(e: GpuixEvent) {
		paths = e.paths ?? [];
		drop_note = `${paths.length} dropped at (${Math.round(e.x ?? 0)}, ${Math.round(e.y ?? 0)})`;
	}

	const first_image = $derived(paths.find((p) => IMAGE.test(p)) ?? null);
	const first_jxl = $derived(first_image !== null && JPEG_XL.test(first_image));

	// The bytes go straight to native, so the image never becomes a data URL in a mutation; native reads no JPEG XL, so that one goes through src.
	$effect(() => {
		if (first_image && !first_jxl && preview) set_image(preview, readFileSync(first_image));
	});

	const jxl = (name: string, alt: string) => {
		const url = new URL(`./${name}`, import.meta.url);
		return { name, alt, src: url.href, bytes: statSync(url).size };
	};
	const JXL = [
		jxl('sunset_logo.jxl', 'A sunset behind a large X'),
		jxl('alpha_triangles.jxl', 'Colour gradients cut into triangles, with clear triangles between them')
	];

	const WAVE_W = 760;
	const WAVE_H = 140;
	let wave: ShadowNode | null = null;
	const pixels = new Uint8Array(WAVE_W * WAVE_H * 4);

	function paint_wave(t: number) {
		pixels.fill(0);
		for (let x = 0; x < WAVE_W; x++) {
			const amp = Math.abs(Math.sin(x / 37 + t) * Math.sin(x / 11 - t * 1.7)) * (WAVE_H / 2 - 4);
			const top = Math.round(WAVE_H / 2 - amp);
			const bottom = Math.round(WAVE_H / 2 + amp);
			for (let y = top; y <= bottom; y++) {
				const i = (y * WAVE_W + x) * 4;
				const edge = Math.abs(y - WAVE_H / 2) / (WAVE_H / 2);
				pixels[i] = 255;
				pixels[i + 1] = 138 - Math.round(76 * edge);
				pixels[i + 2] = 92 - Math.round(92 * edge);
				pixels[i + 3] = 255;
			}
		}
		set_image_pixels(wave, WAVE_W, WAVE_H, pixels);
	}

	$effect(() => {
		const started = performance.now();
		const timer = setInterval(() => paint_wave((performance.now() - started) / 600), 50);
		return () => clearInterval(timer);
	});

	let selected = $state('');
	onDestroy(on_selection_change((e) => (selected = e.value ?? '')));

	const ROWS = Array.from({ length: 60 }, (_, i) => i + 1);
	const row_nodes: ShadowNode[] = [];
	let target = $state(0);

	function jump(n: number) {
		target = n;
		scroll_into_view(row_nodes[n - 1]);
	}

	const CHIPS = ['Inbox', 'Drafts', 'Sent', 'Archive', 'Trash'];
	let chips: ShadowNode | null = null;
	let focused = $state('none yet');

	let open = $state(false);
	let landings = $state(0);
	let hidden = $state(false);
	let notes = $state('Enter makes a new line here:\n');
	let dragging = false;
</script>

<div class="page">
	<Scroller gap={16} pad="20px 24px">
		<text class="title" role="heading" aria-level="1">Desktop APIs</text>
		<text class="faint">Desktop helpers over @gpuix-svelte/native.</text>

		<div class="grid">
			<div class="card">
				<text class="heading" role="heading" aria-level="2">Window</text>
				<text class="faint">
					decorations: {window_state.decorations} · maximized: {window_state.maximized ? 'yes' : 'no'} · active: {window_state.active ? 'yes' : 'no'}
				</text>
				<div class="row">
					<div class="btn" role="button" aria-label="Minimize window" onclick={minimize_window}><text>Minimize</text></div>
					<div class="btn" role="button" aria-label="Zoom window" onclick={zoom_window}><text>Zoom</text></div>
					<div class="btn" role="button" aria-label="Toggle fullscreen" onclick={toggle_fullscreen}><text>Fullscreen</text></div>
					<div
						class="btn"
						role="button"
						aria-label="Drag to move window"
						onmousedown={(e) => { if (e.button === 0) dragging = true; }}
						onmousemove={(e) => { if (!dragging) return; dragging = false; if (e.pressedButton === 0) start_window_move(); }}
						onmouseleave={() => { dragging = false; }}
						onmouseup={() => { dragging = false; }}
					><text>Drag move</text></div>
					<div class="btn" role="button" aria-label="Close window" onclick={close_window}><text>Close</text></div>
				</div>
			</div>

			<div class="card">
				<text class="heading" role="heading" aria-level="2">Accessibility and motion</text>
				<text class="faint">role and aria-* reach VoiceOver; onmotioncomplete fires when a track lands</text>
				<div class="row">
					<div
						class="toggle"
						class:on={open}
						role="switch"
						aria-label="Show details"
						aria-expanded={open}
						hitbox="self"
						onclick={() => (open = !open)}
					>
						<div
							class="knob"
							motion={{ initial: false, animate: { left: open ? 22 : 2 }, transition: { duration: 0.2, ease: 'easeOut' } }}
							onmotioncomplete={() => landings++}
						></div>
					</div>
					<text>{`aria-expanded={${open}} · landed ${landings}×`}</text>
				</div>
				{#if open}
					<text class="faint">Open Accessibility Inspector and point it at this window.</text>
				{/if}
			</div>

			<div class="card wide">
				<text class="heading" role="heading" aria-level="2">Files</text>
				<text class="faint">prompt_for_paths() opens the system picker; onfiledrop takes Finder drops. Images preview through set_image(), a .jxl through src.</text>
				<div class="row">
					<div class="btn primary" role="button" aria-label="Choose files" onclick={choose}><text>Choose files…</text></div>
					<text class="faint">{picker_note}</text>
				</div>
				<div class="drop" onfiledrop={dropped} aria-label="Drop zone" role="region">
					<text>{drop_note}</text>
				</div>
				{#each paths as path (path)}
					<text class="mono">{path}</text>
				{/each}
				{#if first_image}
					<img {@attach (n: ShadowNode) => void (preview = n)} class="preview" src={first_jxl ? first_image : undefined} objectFit="contain" alt="Preview of the first image" />
				{/if}
			</div>

			<div class="card wide">
				<text class="heading" role="heading" aria-level="2">Live pixels</text>
				<text class="faint">set_image_pixels() uploads raw RGBA every 50 ms: a 2× bitmap in a 380×70 box, no data URL</text>
				<img {@attach (n: ShadowNode) => void (wave = n)} class="wave" alt="Animated waveform" />
			</div>

			<div class="card">
				<text class="heading" role="heading" aria-level="2">Selection</text>
				<text class="faint">on_selection_change() hears the window's text selection</text>
				<text class="para">
					Drag across this paragraph to select some of it. Every change to the selection, a clear included, reaches the handler once.
				</text>
				<text class="mono">{selected ? `"${selected}" (${selected.length} chars)` : 'nothing selected'}</text>
			</div>

			<div class="card">
				<text class="heading" role="heading" aria-level="2">scroll_into_view()</text>
				<text class="faint">scrolls the nearest scroll container until the row shows</text>
				<div class="row">
					{#each [1, 30, 60] as n (n)}
						<div class="btn" role="button" onclick={() => jump(n)}><text>{`Row ${n}`}</text></div>
					{/each}
					<div class="btn" role="button" onclick={() => jump(1 + Math.floor(Math.random() * ROWS.length))}><text>Random</text></div>
				</div>
				<div class="list">
					{#each ROWS as n (n)}
						<text {@attach (node: ShadowNode) => void (row_nodes[n - 1] = node)} class={n === target ? 'item hit' : 'item'}>{`Row ${n}`}</text>
					{/each}
				</div>
			</div>

			<div class="card">
				<text class="heading" role="heading" aria-level="2">Focus walk</text>
				<text class="faint">focus_next_within() / focus_previous_within() cycle the tab stops inside one element</text>
				<div class="row">
					<div class="btn" role="button" aria-label="Previous folder" onclick={() => focus_previous_within(chips)}><text>◀</text></div>
					<div class="row" {@attach (n: ShadowNode) => void (chips = n)}>
						{#each CHIPS as chip (chip)}
							<div class="chip" tabindex="0" role="button" aria-label={chip} onfocus={() => (focused = chip)}><text>{chip}</text></div>
						{/each}
					</div>
					<div class="btn" role="button" aria-label="Next folder" onclick={() => focus_next_within(chips)}><text>▶</text></div>
				</div>
				<text class="mono">{`focused: ${focused}`}</text>
			</div>

			<div class="card">
				<text class="heading" role="heading" aria-level="2">JPEG XL</text>
				<text class="faint">import 'gpuix-svelte/jxl' and an img src ending in .jxl decodes through @napi-rs/image</text>
				<div class="gallery">
					{#each JXL as image (image.name)}
						<div class="jxl">
							<img class={image.name === 'sunset_logo.jxl' ? 'sunset' : 'triangles'} src={image.src} objectFit="contain" alt={image.alt} />
							<text class="mono">{`${image.name} · ${image.bytes} bytes`}</text>
						</div>
					{/each}
				</div>
			</div>

			<div class="card">
				<text class="heading" role="heading" aria-level="2">Text and images</text>
				<text class="faint">text-decoration, visibility, http(s) img, and Enter in a textarea</text>
				<div class="row">
					<text class="underline">underline</text>
					<text class="struck">line-through</text>
					<div class="btn" role="button" onclick={() => (hidden = !hidden)}><text>{hidden ? 'Show' : 'Hide'}</text></div>
					<text class="tag" style:visibility={hidden ? 'hidden' : 'visible'}>keeps its box</text>
					<text class="faint">←</text>
				</div>
				<div class="row">
					<img class="avatar" src="https://github.com/sveltejs.png" objectFit="cover" alt="The Svelte organisation's avatar" />
					<text class="faint">fetched over https by GPUI</text>
				</div>
				<textarea class="field" value={notes} minRows={3} maxRows={6} onchange={(e: GpuixEvent) => (notes = e.value ?? '')}></textarea>
			</div>
		</div>
	</Scroller>
</div>

<style>
	:root {
		--bg: #000000;
		--panel: #111111;
		--raised: #1c1c1c;
		--raised-hover: #262626;
		--border: #242424;
		--border-strong: #404040;
		--ink: #ededed;
		--muted: #a1a1a1;
		--accent: #ff3e00;
		--accent-ink: #ff8a5c;
		--accent-wash: #ff3e0029;
		--success: #4cc38a;
		--scroller-thumb: #404040;
		--scroller-thumb-hover: #5a5a5a;
	}
	.page { display: flex; flex-direction: column; width: 100%; height: 100%; background-color: var(--bg); color: var(--ink); font-size: 14px; }
	.title { font-size: 26px; font-weight: 600; }
	.heading { font-size: 16px; font-weight: 600; }
	.faint { color: var(--muted); font-size: 12px; }
	.mono { font-family: Menlo; font-size: 12px; color: var(--success); }
	.para { line-height: 20px; }
	.grid { display: flex; flex-direction: row; flex-wrap: wrap; gap: 16px; }
	.card { display: flex; flex-direction: column; gap: 10px; flex-basis: 400px; flex-grow: 1; padding: 16px; border-radius: 10px; border-width: 1px; border-color: var(--border); background-color: var(--panel); }
	.wide { width: 100%; }
	.row { display: flex; flex-direction: row; align-items: center; gap: 8px; flex-wrap: wrap; }
	.btn { padding: 6px 12px; border-radius: 8px; border-width: 1px; border-color: var(--border); font-weight: 500; cursor: pointer; user-select: none; }
	.btn:hover { border-color: var(--border-strong); background-color: var(--raised); }
	.btn.primary { border-color: var(--ink); background-color: var(--ink); color: var(--bg); }
	.btn.primary:hover { border-color: var(--ink); background-color: var(--ink); opacity: 0.88; }
	.chip { padding: 2px 10px; border-radius: 999px; border-width: 1px; border-color: var(--border); background-color: var(--raised); font-size: 13px; user-select: none; }
	.chip:focus-visible { border-color: var(--ink); }
	.drop { display: flex; align-items: center; justify-content: center; height: 70px; border-radius: 10px; border-width: 1px; border-style: dashed; border-color: var(--border-strong); background-color: var(--bg); color: var(--muted); }
	.preview { width: 240px; height: 160px; border-radius: 8px; }
	.wave { width: 380px; height: 70px; border-radius: 8px; background-color: var(--bg); }
	.list { display: flex; flex-direction: column; height: 140px; overflow: scroll; border-radius: 8px; border-width: 1px; border-color: var(--border); background-color: var(--bg); pointer-events: auto; }
	.item { padding: 4px 10px; color: var(--muted); }
	.hit { color: var(--accent-ink); background-color: var(--accent-wash); }
	.toggle { position: relative; width: 44px; height: 24px; border-radius: 12px; background-color: var(--border-strong); cursor: pointer; }
	.toggle.on { background-color: var(--accent); }
	.knob { position: absolute; top: 2px; width: 20px; height: 20px; border-radius: 10px; background-color: #ffffff; }
	.underline { text-decoration: underline; color: var(--accent-ink); }
	.struck { text-decoration: line-through; color: var(--muted); }
	.tag { padding: 2px 8px; border-radius: 6px; background-color: var(--raised); }
	.avatar { width: 40px; height: 40px; border-radius: 8px; }
	.gallery { display: flex; flex-direction: row; align-items: flex-end; gap: 32px; }
	.jxl { display: flex; flex-direction: column; align-items: center; gap: 6px; }
	.sunset { width: 120px; height: 180px; border-radius: 8px; }
	.triangles { width: 180px; height: 180px; border-radius: 8px; background-color: var(--accent); }
	.field { padding: 8px; border-radius: 8px; border-width: 1px; border-color: var(--border-strong); background-color: var(--bg); font-size: 13px; line-height: 18px; }
</style>
