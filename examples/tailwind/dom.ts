/**
 * The entry Vite serves (`npm run demo:tailwind-dom`): the same App.svelte and app.css that
 * `demo:tailwind` opens in a GPUI window, compiled through Tailwind v4 on the DOM.
 */

import './app.css';
import { render } from 'gpuix-svelte';
import App from './App.svelte';

render(App, { title: 'GPUIX + Svelte — Tailwind' });
