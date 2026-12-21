<script lang="ts">
	let { styles }: { styles: string[] } = $props();
</script>

<div class="row">
	{#each styles as style, i (i)}
		<div class="swatch" testid="swatch-{i}" {style}></div>
	{/each}
</div>

<style>
	.row {
		display: flex;
		flex-direction: row;
		gap: 16px;
		padding: 16px;
		width: 100%;
		height: 100%;
		background-color: #ffffff;
	}

	.swatch {
		width: 32px;
		height: 32px;
		flex-shrink: 0;
	}
</style>
