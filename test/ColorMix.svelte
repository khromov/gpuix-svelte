<script lang="ts">
	let { colors }: { colors: string[] } = $props();
</script>

<div class="row">
	{#each colors as color, i (i)}
		<div class="swatch" testid="swatch-{i}" style:background-color={color}></div>
	{/each}
</div>

<style>
	.row {
		display: flex;
		flex-direction: row;
		width: 100%;
		height: 100%;
		background-color: #ffffff;
	}

	.swatch {
		width: 40px;
		height: 40px;
		flex-shrink: 0;
	}
</style>
