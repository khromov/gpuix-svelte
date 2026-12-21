/**
 * Tailwind CSS v4 utilities in a GPUI window: `tailwind()` compiles app.css against the class names
 * in this directory and registers them before the window opens.
 */

import { fileURLToPath } from 'node:url';
import { render } from 'gpuix-svelte';
import { root_style, tailwind } from 'gpuix-svelte/tailwind';
import App from './App.svelte';

const sheet = await tailwind(fileURLToPath(new URL('./app.css', import.meta.url)));
if (sheet.dropped.length > 0) console.warn(`[tailwind] no GPUI equivalent: ${sheet.dropped.join(' ')}`);

render(App, { title: 'Tailwind', width: 960, height: 640, rootStyle: root_style(sheet) });
