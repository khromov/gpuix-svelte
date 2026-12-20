import { render_hot } from 'gpuix-svelte';
import 'gpuix-svelte/jxl';

render_hot(new URL('./DesktopApis.svelte', import.meta.url), {
	title: 'GPUIX + Svelte — Desktop APIs',
	width: 1180,
	height: 820
});
