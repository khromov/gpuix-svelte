# Shipping an app

An app made with `npm create gpuix-svelte` builds into something you can hand to people with one
command:

```bash
npm run build
```

For a project created as `my-app`, on macOS that is `dist/my-app.app`, an application bundle
with its icon that opens from Finder or the Dock. On Windows it is `dist/my-app.exe`, with the
icon and version info in its file properties. On Linux it is the executable `dist/my-app`, which
gives its window an icon by installing a desktop entry when it starts ([Linux](#linux) below).
Each carries the Bun runtime, Svelte and the GPUI addon. On Linux the machine also needs the
system libraries `libxcb`, `libxkbcommon` and `libxkbcommon-x11`, which desktop installs have.

The build needs [Bun](https://bun.com) 1.4 or later, whichever runtime you develop on, because Bun
is the compiler. Notarizing on macOS also needs the Xcode Command Line Tools, for `notarytool`.

## What the app is called, and its icon

The build reads the name, identifier, version and icon from the same place the window gets its
title: the `render()` call in `standalone.ts`, under `app`:

```ts
import { render } from 'gpuix-svelte';
import App from './App.svelte';

render(App, {
	title: 'My App',
	width: 640,
	height: 480,
	app: {
		identifier: 'com.example.my-app',
		icon: './icon.png'
	}
});
```

Everything under `app` is optional, and it exists for the build. The window takes only two things
from it: `name` when there is no `title` and for macOS's Hide and Quit menu items (which would
otherwise read the title), and `identifier` as its app id on Linux.

| Field         | Used for                                                              | Default                                      |
| ------------- | --------------------------------------------------------------------- | -------------------------------------------- |
| `name`        | The `.app` name, the Dock and menu bar, the Windows product name      | the window `title`, else `package.json`'s `name` |
| `identifier`  | The bundle identifier, which signing and macOS's per-app state key on; the window's app id on Linux | `local.<slug>` (the name lowercased, with dashes) in the build, which a Linux build's window takes as its app id too; under `npm start`, no app id on the window. Set a reverse-DNS one before you sign |
| `version`     | `CFBundleShortVersionString` on macOS, the file version on Windows    | `package.json`'s `version`                   |
| `icon`        | The `.icns` on macOS; on Windows the `.exe`'s icon, which its window's title bar and the taskbar show too; on Linux the icon of the desktop entry the executable installs, and of its window under X11 | the gpuix-svelte icon |
| `copyright`   | `NSHumanReadableCopyright` and the Windows copyright field            | none                                         |
| `publisher`, `description` | Windows file properties                                   | the app's name                               |
| `update`      | `{ manifest, publicKey? }`, where the built app checks for updates; see [Updating](updating.md) | none |

`icon` is a square PNG, 1024 × 1024 for macOS's largest size; until you set one, the app wears the
gpuix-svelte icon. A relative path is read from `standalone.ts`'s directory. The build cuts
every size the platform wants from it with tools the platform has: `sips` and `iconutil` on macOS,
.NET's `System.Drawing` through PowerShell on Windows, Bun's own `Bun.Image` on Linux. Windows file properties take numbers only,
so a `1.0.0-beta.1` is written there as `1.0.0`; on macOS it goes into
`CFBundleShortVersionString` as written and `CFBundleVersion` gets its numbers, `1.0.0`.

If `name` is not set, the window title doubles as the app name. The reverse holds too: with a
`name` and no `title`, the window takes the name.

## What `npm run build` does

`build.ts` in the scaffold is one call:

```ts
import { build } from 'gpuix-svelte/build';

await build({
	entry: './standalone.ts',
	archive: process.argv.includes('--archive'),
	aot: process.argv.includes('--aot'),
	trim: process.argv.includes('--trim')
});
```

It reads the `app` options and the `title` from `standalone.ts`'s source, so they have to be
written out: each value a string, either in place or in a top-level `const`
(`icon` can also be `new URL('./icon.png', import.meta.url)`). A value under `app` that is only
known at runtime, such as `version: pkg.version`, fails the build with an error naming it; leave it
out and the default covers it. A `title` worked out at runtime is skipped, so the name then comes
from `package.json`. The entry needs exactly one `render()` call at its top level. Then the build
bundles the entry with Bun's compiler, checks that the GPUI addon made it in, and packages the
executable for the platform it is running on.

`entry` and `outdir` (`dist` by default) are resolved from the working directory, so run `build.ts`
from the project root. The returned object names the `output` to ship, the `binary` inside it, the
resolved `app` metadata, and whether it was `signed` and `notarized`. `archive: true`
(`bun build.ts --archive` in a scaffolded app) also writes the archive to distribute,
`<slug>-<version>-<platform>.zip`, and the fragment an update manifest is made
from. [Updating](updating.md) covers that, including a GitHub workflow that builds and uploads every
platform on each release.

Good to know:

- **One platform per build.** npm installs only the GPUI addon for the machine you are on, so run
  `npm run build` on macOS (Apple Silicon), Windows (x64 or arm64) and Linux (x64) in turn. The
  starter's release workflow does that in a GitHub Actions matrix.
- **It is 110 to 155 MB:** about 110 MB on macOS, 115 MB on Windows arm64, 130 MB on Windows x64
  and 155 MB on Linux. That is Bun's runtime plus Svelte plus the addon, which is 17 MB or more on
  every platform and 50 MB on Linux.
- **Logs.** A double-clicked app has no terminal, so `console.log` output goes nowhere. To see it
  on macOS or Linux, start the executable from a shell: `dist/my-app.app/Contents/MacOS/my-app` or
  `dist/my-app`. The Windows `.exe` is a GUI program, so a shell neither waits for it nor shows
  its output; redirect it instead: `dist\my-app.exe > log.txt 2>&1`.
- **Unsigned by default.** macOS blocks a downloaded, unsigned app until the person allows it under
  System Settings → Privacy & Security, and Windows SmartScreen warns about an unsigned `.exe`. For
  anything you distribute, see [Signing and notarizing on macOS](#signing-and-notarizing-on-macos).

## A smaller executable (experimental)

Bun has two experimental compile options that make the executable smaller. `build()` takes both,
and both are off by default:

- `aot: true` compiles the JavaScript to machine code ahead of time and leaves the JIT out
  ([Bun's docs](https://bun.com/docs/compiler/aot)).
- `trim: true` leaves out the Bun and Node.js APIs the app never calls
  ([Bun's docs](https://bun.com/docs/compiler/size)).

`bun build.ts --aot --trim` turns them on in a scaffolded app. They need a Bun that has them, which
for now means a canary build. On any other Bun the build prints that they have no effect and makes
the usual executable. On macOS (Apple Silicon), Bun 1.4.4-canary.1 builds the tic-tac-toe example at
139 MB with neither, 88 MB with `trim`, 125 MB with `aot` and 80 MB with both. The canary's runtime
is larger than 1.4.4's, which builds the same app at 109 MB.

`trim` only removes what the compiler can prove the app never uses. When it can't, an object goes
straight to Bun: `remove` takes features out anyway. Bun's
[feature names](https://bun.com/docs/compiler/size#feature-names) list what each one covers. For
tic-tac-toe, this brings both options together down to 67 MB:

```ts
await build({
	entry: './standalone.ts',
	aot: true,
	trim: {
		remove: ['bundler', 'plugin', 'sql', 'redis', 'sqlite', 'image', 's3', 'test', 'fs-router', 'profiler',
			'inspector', 'http2', 'http3', 'interpreter', 'serve', 'worker', 'webassembly', 'source-maps', 'temporal']
	}
});
```

None of those are features gpuix-svelte uses, but your own code might. A removed feature throws
`ERR_FEATURE_REMOVED` when the app reaches it, so leave out of the list anything the app calls:
`serve` for `Bun.serve()`, `sqlite` for `bun:sqlite`, `interpreter` for `eval()`.

Both options are Bun's and still experimental, so run the executable itself before you ship it. With
`aot`, a type error in your own `.ts` files stops the build, and code can't be loaded from disk at
run time. Bun's [compatibility page](https://bun.com/docs/compiler/compatibility) lists the rest.

## Linux

A Linux executable carries no icon that the desktop reads, so the built app gives its window one
when it starts:

- It installs a desktop entry, `~/.local/share/applications/<identifier>.desktop`, and the icon at
  each size under `~/.local/share/icons/hicolor` (an absolute `$XDG_DATA_HOME` in place of
  `~/.local/share`). Both are named after the window's app id, which is `identifier` unless
  `render()` is given an `appId`. The entry is hidden from the app grid and names that id as its
  `StartupWMClass`, which is how GNOME and KDE find the icon for the dock, the window switcher and
  the overview. It is rewritten only when something in it changes, such as the executable moving;
  delete the files to remove it.
- It leaves alone an entry of that name that a package installed (anywhere in `$XDG_DATA_DIRS`, such
  as `/usr/share/applications`) or that someone else wrote in `~/.local/share/applications`, so a
  `.deb` or `.rpm` that ships its own entry keeps it.
- On GNOME that is the only way: GNOME 46 and later show no icon a window supplies itself. The
  first launch shows the generic icon for about five seconds, until GNOME rereads its list of apps;
  later launches have the icon at once.
- Under X11 it also sets the window's own icon (`_NET_WM_ICON`), which window managers that don't
  read desktop entries, such as Xfce's, draw in the title bar.

`build({ desktopEntry: false })` leaves the user's home alone; the window then keeps only its own
icon under X11, and GNOME shows the generic one unless a package installs a desktop entry named
after `identifier`. An `identifier` that can't name a file (anything but letters, digits, `.`, `-`
and `_`) gets no entry either, and the build says so. Under `npm start` none of this happens.

The file manager shows `dist/my-app` itself with the generic executable icon whatever the build
does: Files and the others draw an executable by its file type, and read nothing inside it for an
icon.

## Signing and notarizing on macOS

`build()` signs and notarizes when two environment variables are set. Put them in a `.env` next to
`package.json` (a new app's `.gitignore` already lists it); Bun loads it when it runs `build.ts`,
so a plain `npm run build` signs from then on:

```
CODESIGN_IDENTITY="Developer ID Application: Your Name (TEAMID)"
NOTARY_PROFILE=notary
```

With `CODESIGN_IDENTITY` set to a Developer ID Application certificate in your keychain, the build
signs the `.app` with the hardened runtime and the entitlements Bun's JIT and the GPUI addon need.
With `NOTARY_PROFILE` as well, it submits the app to Apple with `notarytool`, waits, staples the
ticket and leaves a zip next to the `.app` as the file to distribute: `dist/my-app.zip`, or with
`--archive` the versioned archive itself. Give the app a real `identifier` first; the default
`local.<slug>` is a placeholder.

The one-time setup for the notary profile:

1. Create an app-specific password at https://account.apple.com → Sign-In and Security →
   App-Specific Passwords.
2. Store it under a profile name, with the team ID from your certificate:

   ```bash
   xcrun notarytool store-credentials notary --apple-id you@example.com --team-id TEAMID --password xxxx-xxxx-xxxx-xxxx
   ```

   A 403 "required agreement is missing or has expired" means the Account Holder has to accept the
   current Program License Agreement at https://appstoreconnect.apple.com/agreements. It can take
   a while to propagate after that.

If Apple rejects a submission, the build fails and prints what `notarytool` returned.
`xcrun notarytool log <submission-id> --keychain-profile notary` shows the reason.

On a CI runner there is no keychain profile; set `APPLE_ID`, `APPLE_PASSWORD` (the app-specific
password) and `APPLE_TEAM_ID` instead of `NOTARY_PROFILE`, keep `CODESIGN_IDENTITY` set, and import
the certificate into a keychain first. The starter's release workflow does both from secrets; see
[Updating](updating.md#on-github).

On Windows, sign the `.exe` with `signtool` if you have a certificate. Do it before the archive
is made, since the archive's hash goes into the update manifest: `build()`'s `beforeArchive`
callback runs on the packaged output at that point and gets the `binary` path. On macOS it runs
before signing, so the signature and the notarized archive both cover what it changes.

## Run it in a browser

The same components run on the web, because GPUI itself compiles to WebAssembly and paints a
WebGPU canvas (WebGL2 where WebGPU is missing). You get the desktop app, pixel for pixel, inside a
`<canvas>`. The whole integration is the repository's [`scripts/web.ts`](../scripts/web.ts),
which bundles the tic-tac-toe example and serves it:

```bash
npm run demo:web                  # in a clone of the repository → http://localhost:4173
npm run demo:web -- --production  # minified, Svelte's production runtime
npm run demo:web -- --build-only  # writes dist/web and stops
```

`PORT` picks a different port. To build your own app, copy that script into your project, change
its plugin import to `gpuix-svelte/plugin`, and point its paths at an entry like
[`examples/tic-tac-toe/web.ts`](../examples/tic-tac-toe/web.ts), which makes the same two calls as
the desktop one, and at a page like the example's `index.html` (the build writes only the bundle
and the wasm; the page is yours). The component, the renderer and your styles stay the same. Only
the plumbing differs:

- **It's built with Bun.** `@gpuix-svelte/native` ships the wasm and exposes it through its `browser`
  export condition, and its loader imports the binary with `with { type: 'file' }`, an import
  attribute that Bun's bundler reads.
- **The page must be cross-origin isolated.** GPUI's wasm uses shared memory, so whatever serves
  it has to send `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`, and serve `.wasm` as `application/wasm`.
  `scripts/web.ts` does all of this, and the docs site's [`nginx.conf`](../nginx.conf) does it for
  the playground. Browsers only honour those headers over HTTPS (or on
  `localhost`), and `file://` can't work at all.
- **The page sizes the canvas.** The canvas fills the page, styled by the page's CSS. `title`,
  `width` and `height` apply only to desktop windows.
- **It draws only the fonts it embeds.** GPUI's wasm build can't reach the system's fonts or add
  one, so it has IBM Plex Sans and Lilex, which cover Latin, Greek and Cyrillic; Arabic, Persian,
  Hebrew and CJK draw as boxes. See [Other scripts and right-to-left
  text](guide.md#other-scripts-and-right-to-left-text).
- **The browser has no `process`.** Bun doesn't shim it for a browser bundle, so a bare
  `process.env.X` in your app code throws a `ReferenceError` there.
- **It's about a 20 MB download** uncompressed, almost all of it the wasm, so serve it with
  compression.

This is GPUI itself in the browser. To have Svelte's regular DOM renderer draw the same component
instead, with the helpers and components swapped for DOM versions, see
[Rendering Svelte components in both gpuix-svelte and normal DOM](dom.md).

## In the repository

`npm run compile` builds the tic-tac-toe example the same way a scaffolded app is built:
[`scripts/compile.ts`](../scripts/compile.ts) is the same `build()` call, and
[`examples/tic-tac-toe/standalone.ts`](../examples/tic-tac-toe/standalone.ts) carries the `app`
options. The implementation is [`src/build.ts`](../src/build.ts) (the Bun compile) and
[`src/app-bundle.ts`](../src/app-bundle.ts) (the plist, icons, signing and notarization).

## Addendum: Remote Desktop hosts

On a Windows Server 2019 session host with no GPU, a window's title bar has been reported not to
respond to the mouse over Remote Desktop. Turning DirectComposition off may help, but the report
of it helping came from a build that also carried a native title-bar patch, so it is not
confirmed. Set this before the first `render()`; without DirectComposition a window can't be
see-through, so `transparent` and `windowBackground` stop showing what is behind it:

```js
if (process.env.SESSIONNAME?.startsWith('RDP-')) process.env.GPUI_DISABLE_DIRECT_COMPOSITION = '1';
```
