<script lang="ts">
	import { IS_GPUIX } from 'gpuix-svelte';

	type Priority = 'High' | 'Normal' | 'Low';
	type Filter = 'All' | 'Open' | 'Done';

	interface Task {
		id: number;
		title: string;
		summary: string;
		priority: Priority;
		done: boolean;
	}

	let dark = $state(false);
	let view = $state<Filter>('All');
	let next_id = $state(5);
	let tasks = $state<Task[]>([
		{
			id: 1,
			title: 'Wire box-shadow and inset layers',
			summary: 'Parse multi-layer shadows, drop empty Tailwind placeholders, and preserve inset rings.',
			priority: 'High',
			done: true
		},
		{
			id: 2,
			title: 'Support two-stop linear gradients',
			summary: 'Map angles, corners, and oklab/srgb interpolation to native background structs.',
			priority: 'High',
			done: true
		},
		{
			id: 3,
			title: 'Verify Tailwind bridge on macOS',
			summary: 'Run headless checks, pixel assertions, and live window screenshots in light and dark mode.',
			priority: 'Normal',
			done: false
		},
		{
			id: 4,
			title: 'Share app.css with Vite DOM build',
			summary: 'Serve this exact component through SvelteKit or Vite with @tailwindcss/vite.',
			priority: 'Low',
			done: false
		}
	]);
	let selected_id = $state(3);

	const visible = $derived(tasks.filter((t) => (view === 'All' ? true : view === 'Done' ? t.done : !t.done)));
	const done_count = $derived(tasks.filter((t) => t.done).length);
	const open_count = $derived(tasks.length - done_count);
	const pct = $derived(tasks.length === 0 ? 0 : Math.round((done_count / tasks.length) * 100));
	const selected = $derived(tasks.find((t) => t.id === selected_id) ?? visible[0] ?? null);

	function add_task() {
		const id = next_id++;
		tasks = [
			...tasks,
			{
				id,
				title: `Audit utility batch #${id}`,
				summary: 'Verify ordering, variables, hover states, and dark-mode contrast for this item.',
				priority: 'Normal',
				done: false
			}
		];
		view = 'All';
		selected_id = id;
	}

	function toggle_done(id: number) {
		tasks = tasks.map((t) => (t.id === id ? { ...t, done: !t.done } : t));
	}

	function cycle_priority(id: number) {
		const order: Priority[] = ['Low', 'Normal', 'High'];
		tasks = tasks.map((t) => (t.id === id ? { ...t, priority: order[(order.indexOf(t.priority) + 1) % order.length] } : t));
	}

	function remove_task(id: number) {
		const remaining = tasks.filter((t) => t.id !== id);
		tasks = remaining;
		if (selected_id === id) selected_id = remaining[0]?.id ?? 0;
	}

	function pill_class(priority: Priority) {
		if (priority === 'High') return 'bg-rose-500/15 text-rose-700 dark:text-rose-300';
		if (priority === 'Normal') return 'bg-amber-500/15 text-amber-800 dark:text-amber-300';
		return 'bg-sky-500/15 text-sky-700 dark:text-sky-300';
	}
</script>

<div class={['flex min-h-full size-full flex-col gap-5 overflow-y-auto bg-background p-6 text-foreground', dark && 'dark']} testid="app">
	<div class="flex flex-row items-center justify-between gap-4">
		<div class="flex flex-row items-center gap-3 min-w-0">
			<div class="text-xl font-semibold truncate">Release Board</div>
			<div class="rounded-md bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground" testid="target">
				{IS_GPUIX ? 'GPUI' : 'DOM'}
			</div>
		</div>
		<div class="flex flex-row items-center gap-2 shrink-0">
			<button
				class="rounded-md border bg-card px-3 py-1.5 text-sm font-medium shadow-xs hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50"
				onclick={() => (dark = !dark)}
				testid="theme-toggle"
			>
				{dark ? 'Light mode' : 'Dark mode'}
			</button>
			<button
				class="rounded-md bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground shadow-xs hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50"
				onclick={add_task}
				testid="add-task"
			>
				New task
			</button>
		</div>
	</div>

	<div class="grid grid-cols-1 gap-4 md:grid-cols-3">
		<div class="flex flex-col gap-2 rounded-lg border bg-card p-4 shadow-sm">
			<div class="flex flex-row items-center justify-between">
				<div class="text-xs font-medium text-muted-foreground">Open tasks</div>
				<div class="rounded-full bg-emerald-500/15 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:text-emerald-400">
					shadow-sm
				</div>
			</div>
			<div class="text-3xl font-bold" testid="open-count">{open_count}</div>
			<div class="text-xs text-muted-foreground">{tasks.length} total in current board</div>
		</div>

		<div class="flex flex-col gap-2 rounded-lg bg-card p-4 shadow-lg ring-1 ring-primary/35">
			<div class="flex flex-row items-center justify-between">
				<div class="text-xs font-medium text-muted-foreground">Completion</div>
				<div class="text-xs font-semibold text-primary">shadow-lg + ring</div>
			</div>
			<div class="text-3xl font-bold" testid="pct">{pct}%</div>
			<div class="h-2 w-full overflow-hidden rounded-full bg-muted">
				<div class="h-full rounded-full bg-linear-to-r from-primary to-emerald-500" style="width: {pct}%"></div>
			</div>
		</div>

		<div class="flex flex-col justify-between gap-2 rounded-lg bg-linear-to-br from-primary to-fuchsia-500 p-4 text-white shadow-md">
			<div class="flex flex-row items-center justify-between">
				<div class="text-xs font-medium opacity-85">Surface mode</div>
				<div class="rounded-full bg-white/15 px-2 py-0.5 text-xs font-medium">linear-gradient</div>
			</div>
			<div class="text-3xl font-bold" testid="mode-label">{dark ? 'Dark' : 'Light'}</div>
			<div class="text-xs opacity-85">oklch() tokens switched via .dark</div>
		</div>
	</div>

	<div class="flex flex-col gap-4 md:flex-1 md:flex-row md:min-h-0">
		<div class="flex flex-col gap-3 md:w-1/2 min-w-0">
			<div class="flex flex-row items-center justify-between gap-2">
				<div class="text-sm font-semibold">Tasks</div>
				<div class="flex flex-row gap-1 rounded-md bg-muted p-1">
					{#each ['All', 'Open', 'Done'] as name (name)}
						<button
							class={[
								'rounded-md px-2.5 py-1 text-xs font-medium',
								view === name ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'
							]}
							onclick={() => (view = name as Filter)}
							testid="view-{name.toLowerCase()}"
						>
							{name}
						</button>
					{/each}
				</div>
			</div>

			<div class="space-y-2">
				{#if visible.length === 0}
					<div class="rounded-lg border bg-card p-4 text-sm text-muted-foreground">No tasks match this view.</div>
				{:else}
					{#each visible as task (task.id)}
						<button
							class={[
								'flex w-full flex-row items-center justify-between gap-3 rounded-lg border bg-card px-3.5 py-3 text-left hover:bg-muted focus-visible:ring-[3px] focus-visible:ring-ring/50',
								selected?.id === task.id && 'ring-1 ring-primary/50 shadow-sm dark:border-primary/60'
							]}
							onclick={() => (selected_id = task.id)}
							testid="task-{task.id}"
						>
							<div class="flex flex-row items-center gap-2.5 min-w-0 flex-1">
								<div
									class={[
										'h-2.5 w-2.5 shrink-0 rounded-full',
										task.done ? 'bg-emerald-500' : 'bg-muted-foreground/40'
									]}
								></div>
								<div class={['text-sm font-medium truncate', task.done && 'line-through text-muted-foreground']}>
									{task.title}
								</div>
							</div>
							<div class={['shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', pill_class(task.priority)]}>
								{task.priority}
							</div>
						</button>
					{/each}
				{/if}
			</div>
		</div>

		<div class="flex flex-col justify-between gap-4 rounded-lg border bg-card p-5 shadow-sm md:w-1/2 min-w-0">
			{#if selected}
				<div class="flex flex-col gap-3">
					<div class="flex flex-row items-start justify-between gap-3">
						<div class="text-base font-semibold" testid="detail-title">{selected.title}</div>
						<div class={['shrink-0 rounded-full px-2 py-0.5 text-xs font-medium', pill_class(selected.priority)]}>
							{selected.priority}
						</div>
					</div>

					<div class="text-sm text-muted-foreground">{selected.summary}</div>

					<div class="rounded-md border bg-background p-3 shadow-[inset_0_1px_4px_rgba(0,0,0,0.12)]">
						<div class="text-xs font-medium text-muted-foreground">Status</div>
						<div class="mt-1 text-sm font-medium" testid="detail-status">
							{selected.done ? 'Completed and verified' : 'Pending review'}
						</div>
					</div>
				</div>

				<div class="flex flex-row flex-wrap items-center gap-2">
					<button
						class="rounded-md bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground shadow-xs hover:bg-primary/90 focus-visible:ring-[3px] focus-visible:ring-ring/50"
						onclick={() => toggle_done(selected.id)}
						testid="toggle-done"
					>
						{selected.done ? 'Reopen' : 'Mark done'}
					</button>
					<button
						class="rounded-md border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted dark:border-primary/40"
						onclick={() => cycle_priority(selected.id)}
						testid="cycle-priority"
					>
						Cycle priority
					</button>
					<button
						class="rounded-md border px-3 py-1.5 text-xs font-medium text-rose-700 hover:bg-rose-500/10 dark:text-rose-300"
						onclick={() => remove_task(selected.id)}
						testid="remove-task"
					>
						Remove
					</button>
				</div>
			{:else}
				<div class="text-sm text-muted-foreground">Select a task to inspect its details, or create a new one.</div>
			{/if}
		</div>
	</div>

	<div class="flex flex-row items-center justify-between gap-2 text-xs text-muted-foreground">
		<div>Styled purely with Tailwind CSS v4 utilities — zero scoped CSS blocks.</div>
		<div class="hidden md:flex">Wide layout (md:flex-row)</div>
	</div>
</div>
