<script lang="ts">
	import type { GpuixEvent } from 'gpuix-svelte';

	let amount = $state('1');
	let amount_number = $state(1);
	let amount_changes = $state(0);
	let free = $state('');
	let free_sent = $state('');
	let level = $state('0.2');
	let secret = $state('');
	let submitted = $state('');
	let loose = $state('');
	let reveal = $state(false);
	let email = $state('');
	let steps = $state(0);
	let toggle_type = $state<'text' | 'password' | 'number'>('text');
	let toggled = $state('');
	let toggled_sent = $state('');
	const odd = 'checkbox' as 'text';

	export function set_amount(value: string) {
		amount = value;
	}
	export function set_secret(value: string) {
		secret = value;
	}
	export function set_reveal(value: boolean) {
		reveal = value;
	}
	export function set_toggle_type(value: 'text' | 'password' | 'number') {
		toggle_type = value;
	}
</script>

<div class="page">
	<div class="row">
		<input
			class="field"
			type="number"
			testid="amount"
			value={amount}
			onchange={(e: GpuixEvent) => {
				amount = e.value ?? '';
				amount_number = e.valueAsNumber ?? -1;
				amount_changes++;
			}}
		/>
		<text testid="amount-state">{amount}|{amount_number}</text>
		<text testid="amount-changes">{amount_changes}</text>
	</div>
	<div class="row">
		<input
			class="field"
			type="number"
			testid="free"
			onchange={(e: GpuixEvent) => (free = e.value ?? '')}
			onsubmit={(e: GpuixEvent) => (free_sent = String(e.valueAsNumber))}
		/>
		<text testid="free-state">{free}|{free_sent}</text>
	</div>
	<div class="row">
		<input
			class="field"
			type="number"
			testid="level"
			min="0"
			max="1"
			step="0.1"
			value={level}
			onchange={(e: GpuixEvent) => {
				level = e.value ?? '';
				steps++;
			}}
		/>
		<text testid="level-state">{level}|{steps}</text>
	</div>
	<div class="row">
		<input
			class="field"
			type={reveal ? 'text' : 'password'}
			testid="secret"
			value={secret}
			onchange={(e: GpuixEvent) => (secret = e.value ?? '')}
			onsubmit={(e: GpuixEvent) => (submitted = e.value ?? '')}
		/>
		<text testid="secret-state">{secret.length}:{secret.toUpperCase()}|{submitted.toUpperCase()}</text>
	</div>
	<div class="row">
		<input class="field" type="password" testid="loose" onchange={(e: GpuixEvent) => (loose = e.value ?? '')} />
		<text testid="loose-state">{loose.toUpperCase()}</text>
	</div>
	<div class="row">
		<input class="field" type="email" testid="email" onchange={(e: GpuixEvent) => (email = e.value ?? '')} />
		<input class="field" type={odd} testid="odd" />
		<text testid="email-state">{email}</text>
	</div>
	<div class="row">
		<input
			class="field"
			type={toggle_type}
			testid="toggle"
			onchange={(e: GpuixEvent) => (toggled = e.value ?? '')}
			onsubmit={(e: GpuixEvent) => (toggled_sent = `${e.value}|${e.valueAsNumber ?? ''}`)}
		/>
		<text testid="toggle-state">{toggled.toUpperCase()}|{toggled_sent.toUpperCase()}</text>
	</div>
</div>

<style>
	.page { display: flex; flex-direction: column; gap: 6px; padding: 8px; width: 100%; height: 100%; background-color: #ffffff; color: #111111; }
	.row { display: flex; flex-direction: row; gap: 8px; align-items: center; height: 28px; }
	.field { width: 160px; height: 24px; border-width: 1px; border-color: #888888; }
</style>
