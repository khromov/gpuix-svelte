// Renders README.md and docs/*.md to static HTML in dist/docs, which the Dockerfile serves; code blocks are
// coloured in the browser by docs/assets/prism.js, a vendored Prism build. A ```svelte demo <name>
// block is also a live demo: its source is compiled as a component in the DOM and mounted into
// the page beside the code (see bundle_demos). Beside each page goes a standalone markdown copy,
// indexed by llms.txt (https://llmstxt.org) for coding agents. The homepage (homepage/) is copied
// to the root, so the README renders as overview.html. --serve then serves dist/docs on PORT
// (default 4321), opens it in the browser (--no-open skips that) and rebuilds whenever README.md,
// docs/, homepage/, the DOM versions of the components or this script changes: the parent only watches and restarts a
// child (--serve-child) that builds and serves, so an edit to the template here takes effect too
// and a failed build just waits for the next save.

import { spawn, type ChildProcess } from 'node:child_process';
import { copyFileSync, cpSync, createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, watch, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, extname, join, posix, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Marked, type Tokens } from 'marked';
import { build as vite_build } from 'vite';
import { dom_plugins } from './vite-dom.ts';
import { PLAYGROUND_BODY, PLAYGROUND_CSS, build_playground } from './playground.ts';

const REPO = 'https://github.com/khromov/gpuix-svelte';
const RAW = REPO.replace('https://github.com/', 'https://raw.githubusercontent.com/');
const SITE = 'https://gpuix-svelte.stanislav.garden/';
const NPM = 'https://www.npmjs.com/package/gpuix-svelte';

const PAGES = [
	{ source: 'README.md', name: 'overview', nav: 'Overview', about: 'what the package is, setup, how it differs from Svelte on the web, TypeScript config' },
	{ source: 'docs/styling.md', name: 'styling', nav: 'Styling', about: 'every CSS property and value GPUI accepts, what is dropped, theming with var(), :root and set_css_vars' },
	{ source: 'docs/components.md', name: 'components', nav: 'Components', about: 'Scroller (scrollbars, virtual lists), Portal (modals, menus, toasts), Tooltip, Popover, the native <anchored> they build on, and RtlText (right-to-left paragraphs)' },
	{ source: 'docs/guide.md', name: 'guide', nav: 'Guide', about: 'forms and inputs, keyboard shortcuts and focus, window and desktop helpers, state that survives hot reload' },
	{ source: 'docs/accessibility.md', name: 'accessibility', nav: 'Accessibility', about: 'what reaches a screen reader (text, roles, aria-* attributes), what GPUI lacks and what to use instead, keyboard and focus patterns for menus, dialogs and lists' },
	{ source: 'docs/testing.md', name: 'testing', nav: 'Testing', about: 'headless tests through gpuix-svelte/test: mount, click, type, read back, screenshot; gpuix-svelte/automation drives a running window' },
	{ source: 'docs/shipping.md', name: 'shipping', nav: 'Shipping', about: 'standalone binaries with Bun, macOS signing, running in a browser on WebGPU' },
	{ source: 'docs/dom.md', name: 'dom', nav: 'DOM', about: 'rendering Svelte components in both gpuix-svelte and normal DOM, with Vite or SvelteKit: IS_GPUIX, the DOM versions of the helpers and components, writing for both renderers' },
	{ source: 'docs/ui.md', name: 'ui', nav: 'UI toolkit', about: 'gpuix-svelte-ui: buttons, fields, choices, menus, dialogs, toasts, layout and feedback components for a GPUI window and the DOM alike, the theme behind them, and responsive layouts with @media and media_query' },
	{ source: 'docs/updating.md', name: 'updating', nav: 'Updating', about: 'in-app updates from a static manifest with hash and signature checks, the GitHub release workflow, what install() does' },
	{ source: 'docs/migrating.md', name: 'migrating', nav: 'Migrating', about: 'what to change when upgrading between releases, with instructions to paste to a coding agent' },
	{ source: 'docs/contributing.md', name: 'contributing', nav: 'Contributing', about: 'working on the gpuix-svelte repository itself', optional: true }
];
type Page = (typeof PAGES)[number];

const root = fileURLToPath(new URL('..', import.meta.url));
const out_dir = join(root, 'dist/docs');
const demos_dir = join(root, 'dist/docs-demos');
const { version } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as { version: string };

interface Demo {
	id: string;
	source: string;
}

// The info string of a fenced block that is also a live demo; the name is optional and becomes part of its id.
const DEMO = /^svelte\s+demo(?:\s+([\w-]+))?$/;

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// GitHub's anchor rule, so `file.md#heading` links written for github.com land here too.
const slug = (text: string) =>
	text
		.toLowerCase()
		.replace(/<[^>]+>/g, '')
		.replace(/&#?\w+;/g, '')
		.replace(/[^\p{L}\p{N}\s_-]/gu, '')
		.trim()
		.replace(/\s/g, '-');

// Links between published pages stay on the site (as absolute .md URLs in the markdown copies,
// which are read on their own); everything else in the repo goes to GitHub.
function rewrite(href: string, from: string, as: 'html' | 'md') {
	if (/^[a-z]+:/i.test(href) || href.startsWith('#')) return href;
	const [path, hash = ''] = href.split('#');
	const anchor = hash ? `#${hash}` : '';
	const target = posix.normalize(posix.join(posix.dirname(from), path)).replace(/\/$/, '');
	const page = PAGES.find((p) => p.source === target);
	if (page) return as === 'html' ? `${page.name}.html${anchor}` : `${SITE}${page.name}.md${anchor}`;
	// A markdown copy's image has to be the file itself, where a blob URL is GitHub's page about it.
	if (as === 'md' && target.endsWith('.png')) return `${RAW}/main/${target}`;
	return `${REPO}/blob/main/${target}${anchor}`;
}

// The README links its image through raw.githubusercontent so npm shows it too, and `rewrite` has
// already turned a relative path into a blob URL; either names a file in this checkout.
function local_image(href: string) {
	for (const prefix of [`${RAW}/`, `${REPO}/blob/`]) {
		if (href.startsWith(prefix)) return join(root, href.slice(prefix.length).replace(/^[^/]+\//, ''));
	}
	return null;
}

// Width and height from the IHDR chunk, which every PNG starts with.
function png_size(path: string): [number, number] | null {
	if (!existsSync(path)) return null;
	const png = readFileSync(path);
	if (png.toString('hex', 0, 8) !== '89504e470d0a1a0a') return null;
	return [png.readUInt32BE(16), png.readUInt32BE(20)];
}

// Fenced code is left alone, since a `](` inside an example is not a link.
const markdown = (source: string) =>
	readFileSync(join(root, source), 'utf8')
		.split(/(^```[\s\S]*?^```)/m)
		.map((part, i) => (i % 2 ? part : part.replace(/\]\(([^)\s]+)\)/g, (_, href: string) => `](${rewrite(href, source, 'md')})`)))
		.join('');

function llms_txt() {
	const entry = (p: (typeof PAGES)[number]) => `- [${p.nav}](${SITE}${p.name}.md): ${p.about}`;
	return `# gpuix-svelte

> A Svelte custom renderer for GPUI, the GPU-accelerated UI framework behind the Zed editor: Svelte 5
> components rendered straight into a native desktop window on Node.js >= 24 or Bun >= 1.4.

Elements are GPUI's (\`div\`, \`text\`, \`img\`, \`input\`, \`textarea\`, \`virtual-list\`, ...), styling is CSS
text for a flexbox layout in logical pixels, events go to the element under the pointer (\`hitbox="self"\`
hands a clickable element the clicks on its children), and inputs report their value in event
payloads. Read the Styling page before writing CSS. A project depends on \`gpuix-svelte\` and on
\`svelte\` 5.59.1 or later, its peer, and runs its entry through the \`gpuix-svelte\` bin.

## Docs

${PAGES.filter((p) => !p.optional).map(entry).join('\n')}

## Optional

${PAGES.filter((p) => p.optional).map(entry).join('\n')}
- [Everything in one file](${SITE}llms-full.txt): all of the pages above, concatenated
`;
}

function render({ source, name }: Page, demos: Demo[]) {
	let unnamed = 0;
	const marked = new Marked({
		gfm: true,
		walkTokens(token) {
			if (token.type === 'link' || token.type === 'image') token.href = rewrite(token.href, source, 'html');
		},
		renderer: {
			heading({ tokens, depth }: Tokens.Heading) {
				const html = this.parser.parseInline(tokens);
				const id = slug(html);
				return `<h${depth} id="${id}"><a class="anchor" href="#${id}">${html}</a></h${depth}>\n`;
			},
			// A demo block renders as the live result over the code; `false` leaves every other block to marked.
			code({ text, lang }: Tokens.Code) {
				const demo = DEMO.exec(lang ?? '');
				if (!demo) return false;
				const id = `${name}-${demo[1] ?? ++unnamed}`;
				if (demos.some((d) => d.id === id)) throw new Error(`[docs] ${source} has two demos named "${id}"`);
				demos.push({ id, source: text });
				return `<div class="demo">
<div class="demo-head"><span class="demo-live">Demo</span><a href="dom.html#the-components-in-the-dom">Renderer: DOM</a></div>
<div class="demo-result" data-demo="${id}"><noscript>The live result needs JavaScript.</noscript></div>
<pre><code class="language-svelte">${escape(text)}\n</code></pre>
</div>\n`;
			},
			// A PNG from this checkout is served from the site, so the page shows this commit's image rather
			// than what GitHub has, and carries its size, so the page does not shift while it loads.
			image({ href, title, text }: Tokens.Image) {
				const file = local_image(href);
				const size = file && png_size(file);
				if (!file || !size) return false;
				// Under img/, out of the way of the pages and of the homepage's files at the root.
				mkdirSync(join(out_dir, 'img'), { recursive: true });
				copyFileSync(file, join(out_dir, 'img', basename(file)));
				return `<img src="img/${basename(file)}" alt="${escape(text)}" width="${size[0]}" height="${size[1]}" loading="lazy" decoding="async"${title ? ` title="${escape(title)}"` : ''}>`;
			}
		}
	});
	const html = marked.parse(readFileSync(join(root, source), 'utf8'), { async: false });
	return (
		html
			.replace(
				/<blockquote>\s*<p>\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*/g,
				(_, kind: string) => `<blockquote class="alert ${kind.toLowerCase()}"><p class="alert-title">${kind[0]}${kind.slice(1).toLowerCase()}</p><p>`
			)
			// A table written with an empty header row (`| | |`) is a list of pairs, and an empty row would only draw a blank band.
			.replace(/<thead>\s*<tr>\s*(?:<th[^>]*><\/th>\s*)+<\/tr>\s*<\/thead>\s*/g, '')
			.replace(/<table>/g, '<div class="table"><table>')
			.replace(/<\/table>/g, '</table></div>')
			.replace(/<pre>/g, '<div class="code"><pre>')
			.replace(/<\/pre>/g, '</pre></div>')
			// Short one-token code like `border-width` would otherwise split at its hyphen into two chips.
			.replace(/<code>([^<\s]{1,32})<\/code>/g, '<code class="nowrap">$1</code>')
	);
}

const CSS = `
@font-face { font-family: "Geist"; src: url("assets/fonts/Geist-Variable.woff2") format("woff2"); font-weight: 100 900; font-style: normal; font-display: swap; }
@font-face { font-family: "Geist Mono"; src: url("assets/fonts/GeistMono-Variable.woff2") format("woff2"); font-weight: 100 900; font-style: normal; font-display: swap; }
:root { color-scheme: dark; --sans: "Geist", ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; --mono: "Geist Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; --bg: #000; --surface: #0a0a0a; --chip: #1a1a1a; --line: #242424; --line-strong: #404040; --fg: #ededed; --text: #d4d4d4; --muted: #a1a1a1; --faint: #8f8f8f; --link: #ededed; --accent: #ff3e00; --gut: 32px; --corner: 56px; --note: #52a8ff; --tip: #4cc38a; --important: #a78bfa; --warning: #f5a524; --caution: #ff6166; --t-comment: #8f8f8f; --t-punct: #a1a1a1; --t-keyword: #e9a5c7; --t-string: #abd09f; --t-fn: #c1b1f1; --t-tag: #97cdd8; --t-attr: #e1c398; --t-num: #94bff0; }
:root { --paper: #111111; --ink: #ededed; --panel: #1f1f1f; --raised: #2c2c2c; --dim: #a1a1a1; --tooltip-surface: #ededed; --tooltip-ink: #000; --popover-surface: #1f1f1f; --popover-border: #404040; --popover-ink: #ededed; --scroller-thumb: #404040; --scroller-thumb-hover: #5a5a5a; }
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; scroll-padding-top: 80px; }
body { margin: 0; background: var(--bg); color: var(--text); font: 16px/1.7 var(--sans); -webkit-font-smoothing: antialiased; -moz-osx-font-smoothing: grayscale; }
::selection { background: color-mix(in srgb, var(--accent) 35%, transparent); }
a { color: var(--link); }
:focus-visible { outline: 2px solid var(--fg); outline-offset: 2px; border-radius: 4px; }
.skip { position: absolute; left: 16px; top: -64px; z-index: 10; padding: 8px 12px; border-radius: 6px; background: var(--fg); color: var(--bg); font-size: 14px; text-decoration: none; }
.skip:focus { top: 12px; }
.wrap { max-width: calc(1200px + var(--gut) * 2); margin: 0 auto; padding: 0 var(--gut); }
.top { position: sticky; top: 0; z-index: 5; background: var(--bg); border-bottom: 1px solid var(--line); }
.top-inner { height: 56px; display: flex; align-items: center; gap: 12px; }
.wordmark { display: flex; align-items: center; gap: 9px; color: var(--fg); font-size: 15px; font-weight: 600; letter-spacing: -0.02em; text-decoration: none; }
.mark { display: block; width: 22px; height: 22px; flex: none; }
.version { color: var(--muted); font: 12px/20px var(--mono); padding: 0 8px; border: 1px solid var(--line); border-radius: 999px; text-decoration: none; }
.version:hover { color: var(--fg); border-color: var(--line-strong); }
.links { margin-left: auto; margin-right: max(0px, var(--corner) + 8px - var(--gut) - max(0px, (100vw - 1200px - var(--gut) * 2) / 2)); display: flex; gap: 24px; }
.links a { color: var(--muted); font-size: 14px; text-decoration: none; }
.links a:hover, .links a[aria-current] { color: var(--fg); }
.links a[aria-current] { text-decoration: underline; text-underline-offset: 5px; text-decoration-color: var(--accent); }
.github-corner { position: absolute; top: 0; right: 0; z-index: 20; display: block; width: var(--corner); height: var(--corner); pointer-events: none; }
.github-corner svg { display: block; width: 100%; height: 100%; fill: var(--surface); color: var(--muted); pointer-events: none; transition: fill 0.15s ease, color 0.15s ease; }
.github-corner .edge { fill: none; stroke: var(--line); stroke-width: 1px; transition: stroke 0.15s ease; }
.github-corner path { pointer-events: auto; }
.github-corner:hover svg { fill: #111; color: var(--fg); }
.github-corner:hover .edge { stroke: var(--line-strong); }
.github-corner:focus-visible { outline: none; }
.github-corner:focus-visible svg { fill: #ededed; color: #000; }
.octo-arm { transform-origin: 130px 106px; }
@media (hover: hover) and (min-width: 500px) and (prefers-reduced-motion: no-preference) { .github-corner:hover .octo-arm { animation: octocat-wave 560ms ease-in-out; } }
@keyframes octocat-wave { 0%, 100% { transform: rotate(0); } 20%, 60% { transform: rotate(-25deg); } 40%, 80% { transform: rotate(10deg); } }
.foot { border-top: 1px solid var(--line); padding: 36px 0 52px; }
.foot-inner { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 16px 32px; }
.foot p { margin: 0; color: var(--muted); font-size: 14px; }
.foot p b { color: var(--fg); font-weight: 600; letter-spacing: -0.02em; }
.foot a { color: var(--muted); text-decoration: none; }
.foot p a { text-decoration: underline; text-decoration-color: var(--line-strong); text-underline-offset: 3px; }
.foot a:hover { color: var(--fg); }
.foot ul { display: flex; flex-wrap: wrap; gap: 8px 24px; margin: 0; padding: 0; list-style: none; font-size: 14px; }
.foot .fine { flex-basis: 100%; color: var(--faint); font-size: 13px; }
.layout { display: grid; grid-template-columns: 220px minmax(0, 760px); gap: 96px; justify-content: start; }
.sidebar { position: sticky; top: 56px; align-self: start; padding: 48px 0; }
.sidebar ul { list-style: none; margin: 0; padding: 0; border-left: 1px solid var(--line); }
.sidebar a { display: block; margin-left: -1px; padding: 5px 0 5px 16px; border-left: 1px solid transparent; color: var(--muted); font-size: 14px; line-height: 1.5; text-decoration: none; }
.sidebar a:hover { color: var(--fg); }
.sidebar a[aria-current] { color: var(--fg); font-weight: 500; border-left-color: var(--accent); }
main { min-width: 0; padding: 48px 0 96px; }
.prose { overflow-wrap: break-word; }
.prose > :first-child { margin-top: 0; }
.prose :is(p, ul, ol, blockquote, .code, .table) { margin: 0 0 20px; }
.prose p { text-wrap: pretty; }
.prose :is(h1, h2, h3, h4) { position: relative; color: var(--fg); font-weight: 600; text-wrap: balance; }
.prose h1 { font-size: 40px; line-height: 1.1; letter-spacing: -0.045em; margin: 0 0 16px; }
.prose h2 { font-size: 24px; line-height: 1.3; letter-spacing: -0.03em; margin: 56px 0 12px; }
.prose h3 { font-size: 18px; line-height: 1.4; letter-spacing: -0.02em; margin: 36px 0 8px; }
.prose h4 { font-size: 16px; line-height: 1.5; letter-spacing: -0.01em; margin: 28px 0 8px; }
.prose h1 + p { font-size: 18px; line-height: 1.6; color: var(--fg); margin-bottom: 28px; }
.prose a.anchor { color: inherit; text-decoration: none; }
.prose :is(h2, h3, h4) a.anchor::before { content: "#"; position: absolute; left: -0.9em; color: var(--faint); font-weight: 400; opacity: 0; transition: opacity 0.15s; }
.prose :is(h2, h3, h4):hover a.anchor::before, .prose a.anchor:focus-visible::before { opacity: 1; }
.prose a:not(.anchor) { text-decoration-line: underline; text-decoration-thickness: 1px; text-underline-offset: 3px; text-decoration-color: color-mix(in srgb, var(--link) 40%, transparent); }
.prose a:not(.anchor):hover { text-decoration-color: var(--accent); }
.prose strong { color: var(--fg); font-weight: 600; }
.prose :is(ul, ol) { padding-left: 1.4em; }
.prose li { margin: 6px 0; padding-left: 2px; }
.prose li::marker { color: var(--faint); }
.prose li > :is(ul, ol) { margin: 6px 0 0; }
.prose img { display: block; max-width: 100%; height: auto; border: 1px solid var(--line); border-radius: 12px; }
.prose hr { border: 0; border-top: 1px solid var(--line); margin: 40px 0; }
code { font-family: var(--mono); font-size: 0.875em; font-variant-ligatures: none; }
.prose :not(pre) > code { padding: 0.15em 0.35em; border-radius: 5px; background: var(--chip); color: var(--fg); -webkit-box-decoration-break: clone; box-decoration-break: clone; }
.prose code.nowrap { white-space: nowrap; }
.prose a > code { color: inherit; }
.prose :is(h1, h2, h3, h4) code { padding: 0; border: 0; background: none; font-size: 0.9em; }
.code { position: relative; }
.code pre { margin: 0; padding: 16px 20px; overflow-x: auto; background: var(--surface); border: 1px solid var(--line); border-radius: 10px; color: var(--fg); font: 13.5px/1.65 var(--mono); tab-size: 2; }
.code pre code { font-size: inherit; }
.copy { position: absolute; top: 9px; right: 9px; padding: 5px 9px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--muted); font: 500 12px/1.2 var(--sans); cursor: pointer; }
.copy:hover { color: var(--fg); border-color: var(--line-strong); }
@media (hover: hover) { .copy { opacity: 0; transition: opacity 0.15s; } .code:hover .copy, .copy:focus-visible { opacity: 1; } }
@media (hover: none) { .code:has(.copy) pre { padding-top: 44px; } }
.token.comment, .token.prolog, .token.doctype, .token.cdata { color: var(--t-comment); }
.token.punctuation, .token.operator { color: var(--t-punct); }
.token.keyword, .token.atrule, .token.important, .token.rule { color: var(--t-keyword); }
.token.string, .token.char, .token.attr-value, .token.regex, .token.url, .token.template-string { color: var(--t-string); }
.token.function, .token.class-name, .token.selector { color: var(--t-fn); }
.token.tag { color: var(--t-tag); }
.token.attr-name, .token.property, .token.parameter, .token.variable { color: var(--t-attr); }
.token.number, .token.boolean, .token.constant, .token.builtin, .token.symbol { color: var(--t-num); }
.token.attr-value .token.punctuation { color: var(--t-punct); }
.table { overflow-x: auto; border: 1px solid var(--line); border-radius: 10px; }
.table table { width: 100%; border-collapse: collapse; font-size: 14.5px; line-height: 1.55; }
.table :is(th, td) { padding: 10px 16px; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }
.table th { background: var(--surface); color: var(--fg); font-weight: 500; }
.table tr:last-child td { border-bottom: 0; }
.table td:first-child { white-space: nowrap; }
.demo { margin: 0 0 20px; }
.demo-head { display: flex; align-items: center; justify-content: space-between; gap: 12px; height: 36px; padding: 0 14px; border: 1px solid var(--line); border-bottom: 0; border-radius: 10px 10px 0 0; background: var(--surface); font-size: 12px; }
.demo-live { display: flex; align-items: center; gap: 7px; color: var(--fg); font-weight: 500; }
.demo-live::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: var(--tip); box-shadow: 0 0 0 3px color-mix(in srgb, var(--tip) 25%, transparent); }
.prose .demo-head a { color: var(--muted); text-decoration: none; }
.prose .demo-head a:hover { color: var(--fg); }
.demo-result { padding: 24px; border: 1px solid var(--line); border-bottom: 0; background: var(--ui-bg, var(--paper)); color: var(--ui-ink, var(--ink)); font-size: 14px; line-height: 1.5; }
.demo-result noscript { color: var(--dim); font-size: 13px; }
.prose .demo .code { margin: 0; }
.demo .code pre { border-radius: 0 0 10px 10px; }
.prose blockquote:not(.alert) { padding-left: 16px; border-left: 2px solid var(--line); color: var(--muted); }
.alert { --accent: var(--note); padding: 14px 18px; border: 1px solid color-mix(in srgb, var(--accent) 30%, var(--line)); border-radius: 10px; background: color-mix(in srgb, var(--accent) 6%, var(--bg)); }
.alert.tip { --accent: var(--tip); }
.alert.important { --accent: var(--important); }
.alert.warning { --accent: var(--warning); }
.alert.caution { --accent: var(--caution); }
.alert .alert-title { margin: 0 0 4px; color: var(--accent); font-size: 14px; font-weight: 600; }
.alert > :last-child { margin-bottom: 0; }
.prose details { margin: 0 0 12px; padding: 0 18px; border: 1px solid var(--line); border-radius: 10px; }
.prose summary { position: relative; margin: 0 -18px; padding: 12px 18px 12px 42px; border-radius: 9px; color: var(--fg); font-weight: 500; list-style: none; cursor: pointer; }
.prose summary::-webkit-details-marker { display: none; }
.prose summary::before { content: ""; position: absolute; left: 20px; top: 50%; width: 6px; height: 6px; margin-top: -4px; border: solid var(--muted); border-width: 0 1.5px 1.5px 0; transform: rotate(-45deg); transition: transform 0.15s; }
.prose summary:hover { background: var(--surface); }
.prose details[open] > summary { margin-bottom: 16px; border-bottom: 1px solid var(--line); border-radius: 9px 9px 0 0; }
.prose details[open] > summary::before { transform: rotate(45deg); margin-top: -5px; }
.prose details > :last-child { margin-bottom: 16px; }
.page-tools { position: relative; z-index: 1; float: right; display: flex; gap: 8px; margin: 10px 0 12px 24px; }
.tool { display: inline-flex; align-items: center; height: 28px; padding: 0 10px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); color: var(--muted); font: 500 12px/1 var(--mono); text-decoration: none; white-space: nowrap; cursor: pointer; }
.tool:hover { color: var(--fg); border-color: var(--line-strong); }
.tool[hidden] { display: none; }
.page-end { margin-top: 72px; padding-top: 24px; border-top: 1px solid var(--line); }
.edit { color: var(--muted); font-size: 14px; text-decoration: none; }
.edit:hover { color: var(--fg); }
.pager { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; margin-top: 24px; }
.pager a { display: block; padding: 14px 18px; border: 1px solid var(--line); border-radius: 10px; color: var(--fg); font-weight: 500; line-height: 1.4; text-decoration: none; transition: border-color 0.15s; }
.pager a:hover { border-color: var(--line-strong); }
.pager span { display: block; margin-bottom: 2px; color: var(--muted); font-size: 13px; font-weight: 400; }
.pager .next { grid-column: 2; text-align: right; }
@media (max-width: 1180px) { .layout { grid-template-columns: 200px minmax(0, 760px); gap: 56px; } }
@media (max-width: 860px) {
  :root { --gut: 16px; --corner: 52px; }
  html { scroll-padding-top: 16px; }
  .top { position: static; }
  .top-inner { height: 52px; }
  .layout { display: block; }
  .sidebar { position: relative; top: auto; margin: 0 -16px; padding: 0; overflow-x: auto; scrollbar-width: none; box-shadow: inset 0 -1px 0 var(--line); -webkit-mask-image: linear-gradient(to right, transparent, #000 16px, #000 calc(100% - 48px), transparent); mask-image: linear-gradient(to right, transparent, #000 16px, #000 calc(100% - 48px), transparent); }
  .sidebar::-webkit-scrollbar { display: none; }
  .sidebar ul { display: flex; gap: 22px; width: max-content; min-width: 100%; padding: 0 48px 0 16px; border: 0; }
  .sidebar a { margin: 0; padding: 12px 0; border: 0; white-space: nowrap; }
  .sidebar a[aria-current] { box-shadow: inset 0 -2px 0 var(--accent); }
  main { padding: 32px 0 64px; }
  .page-tools { float: none; margin: 0 0 20px; }
  .prose h1 { font-size: 32px; }
  .prose h1 + p { font-size: 17px; }
  .prose h2 { font-size: 22px; margin-top: 44px; }
  .prose :is(h2, h3, h4) a.anchor::before { display: none; }
  .code pre { padding: 14px 16px; font-size: 13px; }
  .demo-result { padding: 16px; }
  .table table { font-size: 14px; }
  .table :is(th, td) { padding: 9px 12px; }
  .page-end { margin-top: 56px; }
}
@media (max-width: 480px) { .links { gap: 16px; } .links a:last-child { display: none; } }
@media (max-width: 400px) { .version { display: none; } }
`;

const SCRIPT = `{
if (navigator.clipboard) for (const pre of document.querySelectorAll('.code pre')) {
	const button = document.createElement('button');
	button.type = 'button';
	button.className = 'copy';
	button.textContent = 'Copy';
	button.addEventListener('click', () => navigator.clipboard.writeText(pre.textContent.replace(/\\n$/, '')).then(() => {
		button.textContent = 'Copied';
		setTimeout(() => (button.textContent = 'Copy'), 1500);
	}));
	pre.after(button);
}
const copy_page = document.querySelector('.page-tools button');
if (navigator.clipboard) {
	copy_page.hidden = false;
	const say = (text) => {
		copy_page.textContent = text;
		setTimeout(() => (copy_page.textContent = 'Copy page'), 1500);
	};
	const source = () => fetch(copy_page.dataset.src).then((response) => (response.ok ? response.text() : Promise.reject(new Error(response.statusText))));
	copy_page.addEventListener('click', () => {
		// Safari forgets the click across an await, so the fetch has to happen inside the clipboard write.
		const written = typeof ClipboardItem === 'function' ? navigator.clipboard.write([new ClipboardItem({ 'text/plain': source().then((text) => new Blob([text], { type: 'text/plain' })) })]) : Promise.reject();
		written.catch(() => source().then((text) => navigator.clipboard.writeText(text))).then(() => say('Copied'), () => say('Copy failed'));
	});
}
const strip = document.querySelector('.sidebar');
const current = strip.querySelector('[aria-current]');
strip.scrollLeft += current.getBoundingClientRect().left - strip.getBoundingClientRect().left - (strip.clientWidth - current.offsetWidth) / 2;
}`;

// The mark: an opening bracket in the text colour and a closing triangle in Svelte orange. The same
// paths sit in homepage/index.html's nav and favicon.
const MARK_PATHS = '<path d="M27 13 9 32l18 19" fill="none" stroke="currentColor" stroke-width="6" stroke-linecap="round" stroke-linejoin="round"/><path d="M36 13 57 32 36 51Z" fill="#ff3e00" stroke="#ff3e00" stroke-width="5" stroke-linejoin="round"/>';
const MARK = `<svg class="mark" viewBox="0 0 64 64" aria-hidden="true">${MARK_PATHS}</svg>`;
const ICON = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="#000"/><g transform="translate(32 32) scale(.72) translate(-32 -32)" color="#fff">${MARK_PATHS}</g></svg>`)}`;
const CORNER = `<a href="${REPO}" class="github-corner" aria-label="View source on GitHub"><svg width="56" height="56" viewBox="0 0 250 250" aria-hidden="true"><path d="M0,0 L250,250 L250,0 Z"></path><path class="edge" d="M0,0 L250,250" vector-effect="non-scaling-stroke"></path><path d="M128.3,109.0 C113.8,99.7 119.0,89.6 119.0,89.6 C122.0,82.7 120.5,78.6 120.5,78.6 C119.2,72.0 123.4,76.3 123.4,76.3 C127.3,80.9 125.5,87.3 125.5,87.3 C122.9,97.6 130.6,101.9 134.4,103.2" fill="currentColor" class="octo-arm"></path><path d="M115.0,115.0 C114.9,115.1 118.7,116.5 119.8,115.4 L133.7,101.6 C136.9,99.2 139.9,98.4 142.2,98.6 C133.8,88.0 127.5,74.4 143.8,58.0 C148.5,53.4 154.0,51.2 159.7,51.0 C160.3,49.4 163.2,43.6 171.4,40.1 C171.4,40.1 176.1,42.5 178.8,56.2 C183.1,58.6 187.2,61.8 190.9,65.4 C194.5,69.0 197.7,73.2 200.1,77.6 C213.8,80.2 216.3,84.9 216.3,84.9 C212.7,93.1 206.9,96.0 205.4,96.6 C205.1,102.4 203.0,107.8 198.3,112.5 C181.9,128.9 168.3,122.5 157.7,114.1 C157.9,116.9 156.7,120.9 152.7,124.9 L141.0,136.5 C139.8,137.7 141.6,141.9 141.8,141.8 Z" fill="currentColor" class="octo-body"></path></svg></a>`;
const OG_IMAGE = `${SITE}og-docs.png`;
const OG_ALT = 'The Overview page of the gpuix-svelte docs: page list, opening paragraph and a screenshot of the Hacker News, tic-tac-toe and control center demos.';

// The Overview is where the docs start, so its description starts with what the package is.
const description = (p: Page) =>
	`${p.name === 'overview' ? 'A Svelte custom renderer for GPUI, the UI framework behind Zed. ' : ''}${p.about[0].toUpperCase()}${p.about.slice(1)}.`;

interface Head {
	title: string;
	about: string;
	url: string;
	/** Markup for the end of `<head>`, after the site's stylesheet. */
	extra: string;
}

const head = ({ title, about, url, extra }: Head) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<meta name="description" content="${about}">
<link rel="canonical" href="${url}">
<meta name="color-scheme" content="dark">
<meta name="theme-color" content="#000000">
<link rel="icon" href="${ICON}">
<link rel="preload" href="assets/fonts/Geist-Variable.woff2" as="font" type="font/woff2" crossorigin>
<meta property="og:type" content="website">
<meta property="og:site_name" content="gpuix-svelte">
<meta property="og:title" content="${title}">
<meta property="og:description" content="${about}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${OG_IMAGE}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="${OG_ALT}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${title}">
<meta name="twitter:description" content="${about}">
<meta name="twitter:image" content="${OG_IMAGE}">
<meta name="twitter:image:alt" content="${OG_ALT}">
<style>${CSS}</style>
<script src="prism.js" defer></script>
${extra}<script defer crossorigin="anonymous" src="https://u.khromov.se/u.js" data-website-id="4acad772-f733-4a21-ba45-e25689155f2a"></script>
</head>
<body>
<a class="skip" href="#content">Skip to content</a>`;

const top = (section: 'docs' | 'playground') => `<header class="top">
<div class="wrap top-inner">
<a class="wordmark" href="index.html">${MARK}gpuix-svelte</a>
<a class="version" href="${REPO}/blob/main/CHANGELOG.md" title="Changelog">v${version}</a>
<nav class="links" aria-label="Site">
<a href="overview.html"${section === 'docs' ? ' aria-current="true"' : ''}>Docs</a>
<a href="playground.html"${section === 'playground' ? ' aria-current="page"' : ''}>Playground</a>
<a href="index.html#examples">Examples</a>
</nav>
</div>
</header>
${CORNER}`;

const FOOT = `<footer class="foot">
<div class="wrap foot-inner">
<p><b>gpuix-svelte</b> · MIT license · <a href="https://stanislav.garden">Stanislav Khromov</a></p>
<ul>
<li><a href="index.html">Home</a></li>
<li><a href="${REPO}">GitHub</a></li>
<li><a href="${NPM}">npm</a></li>
<li><a href="${REPO}/blob/main/CHANGELOG.md">Changelog</a></li>
</ul>
<p class="fine">An independent project, not part of Svelte, Zed or GPUI.</p>
</div>
</footer>`;

function page(current: Page, body: string, live: boolean) {
	const heading = body.match(/<h1[^>]*>(.*?)<\/h1>/s)?.[1].replace(/<[^>]+>/g, '') ?? 'gpuix-svelte';
	const title = escape(heading === 'gpuix-svelte' ? heading : `${heading} · gpuix-svelte`);
	const i = PAGES.indexOf(current);
	const [prev, next] = [PAGES[i - 1], PAGES[i + 1]];
	const nav = PAGES.map((p) => `<li><a href="${p.name}.html"${p === current ? ' aria-current="page"' : ''}>${p.nav}</a></li>`).join('\n');
	const extra = `<link rel="alternate" type="text/markdown" href="${current.name}.md">\n${live ? '<script type="module" src="demos.js"></script>\n' : ''}`;
	return `${head({ title, about: escape(description(current)), url: `${SITE}${current.name}.html`, extra })}
${top('docs')}
<div class="wrap layout">
<nav class="sidebar" aria-label="Pages">
<ul>
${nav}
</ul>
</nav>
<main id="content">
<div class="page-tools">
<a class="tool" href="${current.name}.md" title="This page as Markdown, the copy llms.txt lists">llms.txt</a>
<button class="tool" type="button" data-src="${current.name}.md" title="Copy this page as Markdown" hidden>Copy page</button>
</div>
<article class="prose">
${body}
</article>
<div class="page-end">
<a class="edit" href="${REPO}/edit/main/${current.source}">Edit this page on GitHub</a>
<nav class="pager" aria-label="Previous and next page">
${prev ? `<a class="prev" href="${prev.name}.html" rel="prev"><span>Previous</span>${prev.nav}</a>` : ''}
${next ? `<a class="next" href="${next.name}.html" rel="next"><span>Next</span>${next.nav}</a>` : ''}
</nav>
</div>
</main>
</div>
${FOOT}
<script>${SCRIPT}</script>
</body>
</html>
`;
}

const PLAYGROUND_ABOUT = 'Edit a Svelte component and watch gpuix-svelte render it in the browser: on GPUI compiled to WebAssembly or in the DOM, with the element tree, the mutations and the compiled JavaScript beside it.';

const playground_page = () => `${head({
	title: 'Playground · gpuix-svelte',
	about: escape(PLAYGROUND_ABOUT),
	url: `${SITE}playground.html`,
	extra: `<style>${PLAYGROUND_CSS}</style>\n<script type="module" src="playground/main.js"></script>\n`
})}
${top('playground')}
${PLAYGROUND_BODY}
${FOOT}
</body>
</html>
`;

// One bundle for every page, built as a consumer's Vite would build it, so `gpuix-svelte` and its components
// resolve to the DOM versions of the components; its entry mounts each demo into the `data-demo` element of the same id.
async function bundle_demos(demos: Demo[]) {
	rmSync(demos_dir, { recursive: true, force: true });
	mkdirSync(demos_dir, { recursive: true });
	for (const d of demos) writeFileSync(join(demos_dir, `${d.id}.svelte`), d.source);
	const entry = join(demos_dir, 'demos.js');
	writeFileSync(
		entry,
		`import { mount } from 'svelte';
${demos.map((d, i) => `import demo_${i} from './${d.id}.svelte';`).join('\n')}

const DEMOS = {
${demos.map((d, i) => `\t${JSON.stringify(d.id)}: demo_${i}`).join(',\n')}
};

export function mount_demos(root = document) {
	const mounted = [];
	const failed = [];
	for (const target of root.querySelectorAll('[data-demo]')) {
		const id = target.dataset.demo;
		try {
			if (!Object.hasOwn(DEMOS, id)) throw new Error('not in this bundle');
			target.replaceChildren();
			mount(DEMOS[id], { target });
			mounted.push(id);
		} catch (error) {
			console.error(\`[docs] the demo "\${id}" failed to mount:\`, error);
			failed.push(id);
		}
	}
	return { mounted, failed };
}

mount_demos();
`
	);
	await vite_build({
		root: demos_dir,
		configFile: false,
		logLevel: 'warn',
		plugins: dom_plugins({ emitCss: false }),
		build: {
			outDir: out_dir,
			emptyOutDir: false,
			copyPublicDir: false,
			rolldownOptions: {
				input: entry,
				// An app build drops its entry's exports, and the test imports mount_demos from the built file.
				preserveEntrySignatures: 'strict',
				output: { entryFileNames: 'demos.js', chunkFileNames: 'demos-[name].js', assetFileNames: 'demos-[name][extname]' }
			}
		}
	});
}

async function build() {
	rmSync(out_dir, { recursive: true, force: true });
	mkdirSync(out_dir, { recursive: true });
	const demos: Demo[] = [];
	for (const p of PAGES) {
		const before = demos.length;
		const body = render(p, demos);
		writeFileSync(join(out_dir, `${p.name}.html`), page(p, body, demos.length > before));
		writeFileSync(join(out_dir, `${p.name}.md`), markdown(p.source));
	}
	if (demos.length) await bundle_demos(demos);
	writeFileSync(join(out_dir, 'playground.html'), playground_page());
	await build_playground(out_dir);
	writeFileSync(join(out_dir, 'llms.txt'), llms_txt());
	writeFileSync(join(out_dir, 'llms-full.txt'), PAGES.map((p) => markdown(p.source).trim()).join('\n\n---\n\n') + '\n');
	copyFileSync(join(root, 'docs/assets/prism.js'), join(out_dir, 'prism.js'));
	copyFileSync(join(root, 'docs/assets/og-docs.png'), join(out_dir, 'og-docs.png'));
	// A name the homepage shares with the docs output fails the build instead of silently replacing one of them.
	for (const entry of readdirSync(join(root, 'homepage')).filter((e) => !e.startsWith('.'))) {
		if (existsSync(join(out_dir, entry))) throw new Error(`[docs] homepage/${entry} collides with the docs output`);
		cpSync(join(root, 'homepage', entry), join(out_dir, entry), { recursive: true, filter: (src) => !basename(src).startsWith('.') });
	}
	console.log(`[docs] ${PAGES.length} pages, their markdown and llms.txt, ${demos.length} live demos in demos.js, the playground, with homepage/ at the root → ${out_dir}`);
}

if (process.argv.includes('--serve')) {
	supervise();
} else {
	await build();
	if (process.argv.includes('--serve-child')) serve(process.argv.includes('--open'));
}

function supervise() {
	const script = fileURLToPath(import.meta.url);
	let child: ChildProcess | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let busy = false;
	let again = false;
	const start = (open: boolean) => {
		child = spawn(process.execPath, [script, '--serve-child', ...(open ? ['--open'] : [])], { stdio: 'inherit' });
	};
	const cycle = async () => {
		if (busy) {
			again = true;
			return;
		}
		busy = true;
		console.log('[docs] change detected, rebuilding');
		// The port is free only once the old child has exited.
		const old = child;
		if (old && old.exitCode === null) {
			const gone = new Promise((r) => old.once('exit', r));
			old.kill();
			await gone;
		}
		start(false);
		busy = false;
		if (again) {
			again = false;
			void cycle();
		}
	};
	const restart = () => {
		clearTimeout(timer);
		timer = setTimeout(cycle, 300);
	};
	for (const path of ['README.md', 'docs', 'homepage', 'playground', 'scripts/docs.ts', 'scripts/playground.ts', 'scripts/vite-dom.ts', 'src', 'packages/ui/src']) {
		const target = join(root, path);
		watch(target, { recursive: statSync(target).isDirectory() }, (_, file) => {
			if (!file || !basename(file).startsWith('.')) restart();
		});
	}
	// A signal ends the parent without an 'exit' event, so the child is stopped by hand.
	for (const signal of ['SIGINT', 'SIGTERM'] as const) {
		process.on(signal, () => {
			child?.kill();
			process.exit();
		});
	}
	process.on('exit', () => child?.kill());
	start(!process.argv.includes('--no-open'));
}

function serve(open: boolean) {
	const types: Record<string, string> = {
		'.html': 'text/html; charset=utf-8',
		'.md': 'text/markdown; charset=utf-8',
		'.txt': 'text/plain; charset=utf-8',
		'.js': 'text/javascript',
		'.css': 'text/css',
		'.png': 'image/png',
		'.jpg': 'image/jpeg',
		'.webp': 'image/webp',
		'.json': 'application/json',
		'.svg': 'image/svg+xml',
		'.woff2': 'font/woff2',
		// instantiateStreaming rejects a wasm response typed as anything else.
		'.wasm': 'application/wasm'
	};
	const server = createServer((req, res) => {
		const pathname = decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname);
		const file = join(out_dir, pathname.endsWith('/') ? `${pathname}index.html` : pathname);
		if (!file.startsWith(out_dir + sep) || !existsSync(file) || !statSync(file).isFile()) {
			res.writeHead(404).end('Not found');
			return;
		}
		const headers: Record<string, string> = { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' };
		// Mirror nginx.conf: the playground's GPUI frame needs shared memory, which only a cross-origin isolated page gets.
		if (/^\/playground(\.html)?(\/|$)/.test(pathname)) {
			headers['Cross-Origin-Opener-Policy'] = 'same-origin';
			headers['Cross-Origin-Embedder-Policy'] = 'require-corp';
		}
		res.writeHead(200, headers);
		createReadStream(file).pipe(res);
	});
	server.listen(Number(process.env.PORT || 4321), process.env.HOST || '127.0.0.1', () => {
		const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
		console.log(`[docs] ${url}`);
		// Vite's convention; xdg-open would ignore it and fall back to x-www-browser.
		if (!open || process.env.BROWSER === 'none') return;
		// `start` is a cmd.exe builtin, and its first quoted argument is the window title.
		const [command, ...args] =
			process.platform === 'darwin' ? ['open', url] : process.platform === 'win32' ? ['cmd', '/c', 'start', '', url] : ['xdg-open', url];
		spawn(command, args, { stdio: 'ignore', detached: true })
			.on('error', () => {})
			.unref();
	});
}
