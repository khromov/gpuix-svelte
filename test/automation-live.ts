/**
 * Not part of `npm test`: it opens a real window. Drives the counter demo through
 * `launch()` the way an external process would, over the app's stdin/stdout.
 */

import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launch } from 'gpuix-svelte/automation';
import { check, finish } from 'gpuix-svelte/test';

// An app that stays up and never answers would otherwise leave this waiting until the CI job's own limit.
setTimeout(() => {
	console.error('automation-live: no verdict after 60 s');
	process.exit(1);
}, 60_000).unref();

const app = await launch({ entry: 'examples/counter/main.ts' });

for (let i = 0; i < 3; i++) await app.getByTestId('plus').click();
const branch = await app.getByText('3 clicks').waitFor();
check('three clicks on + reach the {#if} branch', branch.text?.includes('the {#if} branch is live'), true);

// gpuix builds the Linux addon without image readback, so native throws there.
const screenshots = process.platform !== 'linux';
if (screenshots) {
	const shot = join(tmpdir(), `gpuix-svelte-live-${process.pid}.png`);
	await app.screenshot({ path: shot });
	check('screenshot() writes a PNG of the window', existsSync(shot) && readFileSync(shot).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
	rmSync(shot, { force: true });
}

// Sent in the same turn as the click: a pipe's round trip gives the event time to land, and only this leaves frame_synced as what holds the read back.
const reset = await app.getByText('Reset').center();
const clicked = app.call('click', reset);
check('a read right after a click sees its effect', await app.getByText('clicks').count(), 0);
await clicked;

const started = Date.now();
await app.close();
check('close() ends the app cleanly within two seconds', [app.process.exitCode, Date.now() - started < 2000], [0, true]);

// Native's text can't be read back from a window, so each case proves a revert by the key typed after it.
const inputs = await launch({ entry: 'test/input-type-app.ts' });
const field = (id: string) => inputs.getByTestId(id);
const state = (id: string) => inputs.getByTestId(`${id}-state`).textContent();
const settled = () => new Promise((resolve) => setTimeout(resolve, 300));
const mod = process.platform === 'darwin' ? 'cmd' : 'ctrl';

await field('amount').click();
await field('amount').press('end 2');
await settled();
await field('amount').press('a');
await settled();
await field('amount').press('5');
await settled();
check('a number field the app echoes undoes a letter', await state('amount'), '125|125');

await field('free').click();
await field('free').press('1 a 2');
await settled();
await field('free').press('3');
await settled();
check('one nobody echoes drops a letter typed in a burst with digits and keeps the digits', await state('free'), '123|');

await field('level').click();
await field('level').press('up up up down up up up up up up up up');
await settled();
check('the arrows step to max and stop there', await state('level'), '1|10');

await field('secret').click();
await field('secret').press('a b c');
await settled();
await field('secret').press('left left backspace');
await settled();
await field('secret').press('x enter');
await settled();
check('a password field takes edits inside its bullets', await state('secret'), '3:BCX|BCX');

await field('secret').press(`${mod}-a ${mod}-c`);
await field('email').click();
await field('email').press(`${mod}-v`);
await settled();
check('and copies bullets, not the password', /^(?:•[\u{E0100}-\u{E01EF}]){3}$/u.test(await state('email')), true);
await inputs.close();

finish('automation-live', screenshots ? 9 : 8);
