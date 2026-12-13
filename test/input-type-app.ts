/** `test/InputType.svelte` in a real window, for `test:automation-live` to drive. */

import { render } from 'gpuix-svelte';
import InputType from './InputType.svelte';

render(InputType, { title: 'input types', width: 520, height: 320 });
