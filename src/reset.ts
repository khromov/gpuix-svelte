// Each entry is a tag GPUI draws with no look of its own, and what takes the browser's look off it.
const RULES: Record<string, string> = {
	button: 'display:block;margin:0;padding:0;border:0;background:none;font:inherit;color:inherit;text-align:inherit;appearance:none'
};

/** Layered first in `<head>` with `:where()`, so unlayered CSS and `@layer utilities` (Tailwind v4) both outrank the reset. */
export const RESET_CSS = `@layer{${Object.entries(RULES)
	.map(([selector, declarations]) => `:where(${selector}){${declarations}}`)
	.join('')}}`;
