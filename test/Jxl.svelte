<script lang="ts">
	let images = $state<(string | null)[]>([]);
	let renders = $state(0);

	export function rerender() {
		renders++;
	}

	export function show(srcs: (string | null)[]) {
		images = srcs;
	}

	export function set(index: number, src: string | null) {
		images[index] = src;
	}

	export function truncate(length: number) {
		images = images.slice(0, length);
	}
</script>

<div class="row">
	{#each images as src, i (i)}
		<img class="tile" {src} testid={`img-${i}`} objectFit="fill" alt={renders ? `render ${renders}` : ''} />
	{/each}
</div>

<style>
	.row {
		display: flex;
		flex-direction: row;
		flex-wrap: wrap;
		gap: 4px;
		background-color: #ffffff;
	}
	.tile {
		width: 60px;
		height: 60px;
	}
</style>
