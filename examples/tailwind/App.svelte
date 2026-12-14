<script lang="ts">
	let dark = $state(false);
	let count = $state(0);
</script>

<div class={['flex size-full flex-col gap-6 bg-background p-8 text-foreground', dark && 'dark']}>
	<div class="flex items-center justify-between">
		<text class="text-2xl font-semibold">Tailwind in a GPUI window</text>
		<button class="rounded-md border px-3 py-1.5 text-sm hover:bg-foreground/5" onclick={() => (dark = !dark)}>
			{dark ? 'Light' : 'Dark'} mode
		</button>
	</div>

	<div class="grid grid-cols-3 gap-4">
		<div class="flex flex-col gap-1 rounded-lg border bg-card p-4 shadow-sm">
			<text class="text-sm text-muted-foreground">shadow-sm</text>
			<text class="text-3xl font-bold">{count}</text>
		</div>
		<div class="flex flex-col gap-1 rounded-lg bg-card p-4 shadow-lg ring-1 ring-primary/40">
			<text class="text-sm text-muted-foreground">shadow-lg ring-1</text>
			<text class="text-3xl font-bold">{count * 2}</text>
		</div>
		<div class="flex flex-col gap-1 rounded-lg bg-linear-to-br from-primary to-fuchsia-500 p-4 text-white">
			<text class="text-sm opacity-80">bg-linear-to-br</text>
			<text class="text-3xl font-bold">{count * 3}</text>
		</div>
	</div>

	<div class="flex gap-3">
		<button
			class="rounded-md bg-primary px-4 py-2 font-medium text-primary-foreground shadow-xs hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50"
			onclick={() => count++}>Add one</button
		>
		<button class="rounded-md border px-4 py-2 font-medium hover:bg-foreground/5 dark:border-primary" onclick={() => (count = 0)}>Reset</button>
	</div>

	<div class="flex flex-col gap-2 rounded-lg border p-4 md:flex-row">
		<text class="truncate text-sm text-muted-foreground">
			Resize the window: below 768 px wide this box stacks, above it runs in a row (md:flex-row).
		</text>
		<text class="text-sm font-medium text-red-500 dark:text-red-400">dark: variant</text>
	</div>
</div>
