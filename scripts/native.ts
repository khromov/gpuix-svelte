/**
 * Builds, packages, verifies, installs, and publishes `@gpuix-svelte/native` from the pinned
 * `remorses/gpuix` commit and the patches in `patches/`.
 *
 * Subcommands:
 *   bun scripts/native.ts prepare          [--dir .native-build] [--no-submodules]
 *   bun scripts/native.ts build            [--dir .native-build] [--target <triple>] [--skip-prepare]
 *   bun scripts/native.ts build-wasm       [--dir .native-build] [--skip-prepare]
 *   bun scripts/native.ts package          [--dir .native-build] [--artifacts <dir>] [--wasm-dir <dir>] [--generated-dir <dir>] [--pack-dir <dir>] [--allow-missing-wasm]
 *   bun scripts/native.ts verify-tarballs  <tarballs-dir> [--has-test-renderer]
 *   bun scripts/native.ts install-tarballs <tarballs-dir>
 *   bun scripts/native.ts publish          [--dir .native-build | --tarballs <dir>] [--dry-run] [--allow-existing]
 *   bun scripts/native.ts install-local    [--dir .native-build] [--rebuild] [--wasm]
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface UpstreamConfig {
	repo: string;
	commit: string;
	packageName: string;
	binaryName: string;
	version: string;
	repository: string;
	wasmNightlyToolchain: string;
	wasmBindgenVersion: string;
	targets: string[];
	patches: string[];
}

interface TargetInfo {
	triple: string;
	npmDir: string;
	platformSuffix: string;
	nodeFile: string;
	buildScript: 'build' | 'build:release';
}

const TARGETS: Record<string, TargetInfo> = {
	'aarch64-apple-darwin': {
		triple: 'aarch64-apple-darwin',
		npmDir: 'darwin-arm64',
		platformSuffix: 'darwin-arm64',
		nodeFile: 'gpuix-native.darwin-arm64.node',
		buildScript: 'build'
	},
	'x86_64-unknown-linux-gnu': {
		triple: 'x86_64-unknown-linux-gnu',
		npmDir: 'linux-x64-gnu',
		platformSuffix: 'linux-x64-gnu',
		nodeFile: 'gpuix-native.linux-x64-gnu.node',
		buildScript: 'build:release'
	},
	'x86_64-pc-windows-msvc': {
		triple: 'x86_64-pc-windows-msvc',
		npmDir: 'win32-x64-msvc',
		platformSuffix: 'win32-x64-msvc',
		nodeFile: 'gpuix-native.win32-x64-msvc.node',
		buildScript: 'build'
	},
	'aarch64-pc-windows-msvc': {
		triple: 'aarch64-pc-windows-msvc',
		npmDir: 'win32-arm64-msvc',
		platformSuffix: 'win32-arm64-msvc',
		nodeFile: 'gpuix-native.win32-arm64-msvc.node',
		buildScript: 'build'
	}
};

/** Commands that may be `.cmd` shims on Windows and need `shell: true` there. */
const WIN_SHIMS = new Set(['npm', 'npx', 'bun', 'bunx']);

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PATCHES_DIR = join(ROOT, 'patches');
const CONFIG: UpstreamConfig = JSON.parse(readFileSync(join(PATCHES_DIR, 'upstream.json'), 'utf8'));

function arg(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	if (index === -1 || index + 1 >= process.argv.length) return undefined;
	return process.argv[index + 1];
}

function has(name: string): boolean {
	return process.argv.includes(name);
}

function run(command: string, args: string[], cwd: string, extraEnv?: Record<string, string>) {
	console.log(`[native] (${cwd}) $ ${command} ${args.join(' ')}`);
	const shell = process.platform === 'win32' && WIN_SHIMS.has(command);
	const result = spawnSync(command, args, {
		cwd,
		stdio: 'inherit',
		shell,
		env: extraEnv ? { ...process.env, ...extraEnv } : process.env
	});
	if (result.error) throw result.error;
	if (result.status !== 0) {
		throw new Error(`${command} ${args.join(' ')} exited with status ${result.status ?? 1}`);
	}
}

function capture(command: string, args: string[], cwd: string): { status: number; stdout: string; stderr: string } {
	const shell = process.platform === 'win32' && WIN_SHIMS.has(command);
	const result = spawnSync(command, args, { cwd, encoding: 'utf8', shell });
	return {
		status: result.status ?? 1,
		stdout: (result.stdout ?? '').trim(),
		stderr: (result.stderr ?? '').trim()
	};
}

function host_target(): TargetInfo {
	const key = `${process.platform}-${process.arch}`;
	if (key === 'darwin-arm64') return TARGETS['aarch64-apple-darwin'];
	if (key === 'linux-x64') return TARGETS['x86_64-unknown-linux-gnu'];
	if (key === 'win32-x64') return TARGETS['x86_64-pc-windows-msvc'];
	if (key === 'win32-arm64') return TARGETS['aarch64-pc-windows-msvc'];
	throw new Error(`Unsupported host platform ${key}; pass --target explicitly`);
}

function repo_dir(baseDir: string): string {
	return join(baseDir, 'gpuix');
}

function native_dir(baseDir: string): string {
	return join(repo_dir(baseDir), 'packages', 'native');
}

function file_ref(filePath: string): string {
	return `file:${resolve(filePath).replaceAll('\\', '/')}`;
}

/** Expected npm tarball filename for a package name and version (`@scope/pkg` -> `scope-pkg-1.2.3.tgz`). */
function tarball_name(pkgName: string, version: string): string {
	return `${pkgName.replace(/^@/, '').replaceAll('/', '-')}-${version}.tgz`;
}

/** Maps `@gpuix-svelte/native` and its 4 platform packages to absolute `file:` refs in `tarballsDir`. */
export function tarball_overrides(tarballsDir: string): Record<string, string> {
	const dir = resolve(tarballsDir);
	const names = [CONFIG.packageName, ...CONFIG.targets.map((triple) => `${CONFIG.packageName}-${TARGETS[triple].platformSuffix}`)];
	const overrides: Record<string, string> = {};
	for (const name of names) {
		const tgz = join(dir, tarball_name(name, CONFIG.version));
		if (!existsSync(tgz)) throw new Error(`Missing native tarball ${tgz}`);
		overrides[name] = file_ref(tgz);
	}
	return overrides;
}

function rewrite_native_package(repoDir: string, nativeDir: string) {
	// Keep the workspace scoped to packages/native so renaming `@gpuix/native` does not break
	// upstream's react/solid/example workspace references during `bun install`.
	const rootManifestPath = join(repoDir, 'package.json');
	if (existsSync(rootManifestPath)) {
		const rootPkg = JSON.parse(readFileSync(rootManifestPath, 'utf8'));
		rootPkg.workspaces = ['packages/native'];
		writeFileSync(rootManifestPath, JSON.stringify(rootPkg, null, 2) + '\n');
	}

	// Keep Cargo.toml's `[package] version` in sync with `CONFIG.version`, because `@napi-rs/cli`
	// embeds it into the generated `index.js`/`index.cjs` version-check guard.
	const cargoTomlPath = join(nativeDir, 'Cargo.toml');
	if (existsSync(cargoTomlPath)) {
		const before = readFileSync(cargoTomlPath, 'utf8');
		const after = before.replace(/^(version\s*=\s*")[^"]+(")/m, `$1${CONFIG.version}$2`);
		if (after !== before) writeFileSync(cargoTomlPath, after);
	}

	const manifestPath = join(nativeDir, 'package.json');
	const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
	pkg.name = CONFIG.packageName;
	pkg.version = CONFIG.version;
	pkg.description = 'Patched @gpuix/native prebuilt bindings for gpuix-svelte';
	pkg.repository = { type: 'git', url: CONFIG.repository };
	pkg.publishConfig = { registry: 'https://registry.npmjs.org/', access: 'public' };
	pkg.napi = {
		...(pkg.napi ?? {}),
		packageName: CONFIG.packageName,
		binaryName: CONFIG.binaryName,
		targets: CONFIG.targets
	};
	// Remove upstream's prepublishOnly hook; `scripts/native.ts package` + `publish` orchestrates publishing cleanly.
	if (pkg.scripts?.prepublishOnly) delete pkg.scripts.prepublishOnly;
	writeFileSync(manifestPath, JSON.stringify(pkg, null, 2) + '\n');

	// Rewrite self-imports inside packages/native/js/runtime.ts from `@gpuix/native` to our package name.
	const runtimePath = join(nativeDir, 'js', 'runtime.ts');
	if (existsSync(runtimePath)) {
		const before = readFileSync(runtimePath, 'utf8');
		const after = before.replaceAll('"@gpuix/native"', JSON.stringify(CONFIG.packageName));
		if (after !== before) writeFileSync(runtimePath, after);
	}
}

function prepare(baseDir: string, options: { submodules?: boolean } = {}) {
	const dir = repo_dir(baseDir);
	mkdirSync(baseDir, { recursive: true });

	if (!existsSync(join(dir, '.git'))) {
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir, { recursive: true });
		run('git', ['init'], dir);
		run('git', ['remote', 'add', 'origin', CONFIG.repo], dir);
	} else {
		// Refuse to run destructive reset/clean on an unrelated checkout (e.g. `--dir ..` hitting a sibling repo).
		const origin = capture('git', ['remote', 'get-url', 'origin'], dir);
		if (origin.status !== 0 || origin.stdout !== CONFIG.repo) {
			throw new Error(`Refusing to reset ${dir}: origin is "${origin.stdout}", expected "${CONFIG.repo}"`);
		}
	}

	const head = capture('git', ['rev-parse', 'HEAD'], dir);
	if (head.status !== 0 || head.stdout !== CONFIG.commit) {
		run('git', ['fetch', '--depth', '1', 'origin', CONFIG.commit], dir);
		run('git', ['checkout', '--force', '--detach', 'FETCH_HEAD'], dir);
	} else {
		run('git', ['reset', '--hard', CONFIG.commit], dir);
	}
	// Preserve Cargo targets, node_modules, wasm, and initialized submodules across incremental local builds.
	run(
		'git',
		[
			'clean',
			'-fdx',
			'-e',
			'target',
			'-e',
			'packages/native/target',
			'-e',
			'node_modules',
			'-e',
			'packages/native/node_modules',
			'-e',
			'packages/native/wasm'
		],
		dir
	);
	if (options.submodules !== false && !has('--no-submodules')) {
		run('git', ['submodule', 'update', '--init', '--recursive', '--depth', '1'], dir);
	}

	for (const patch of CONFIG.patches) {
		const patchPath = join(PATCHES_DIR, patch);
		if (!existsSync(patchPath)) throw new Error(`Patch file not found: ${patchPath}`);
		run('git', ['apply', '--whitespace=nowarn', patchPath], dir);
	}

	rewrite_native_package(dir, native_dir(baseDir));
	console.log(`[native] prepared ${CONFIG.packageName}@${CONFIG.version} at ${dir}`);
}

function build(baseDir: string) {
	if (!has('--skip-prepare')) prepare(baseDir);
	const targetTriple = arg('--target') ?? host_target().triple;
	const target = TARGETS[targetTriple];
	if (!target) throw new Error(`Unknown target ${targetTriple}; expected one of ${Object.keys(TARGETS).join(', ')}`);

	const dir = repo_dir(baseDir);
	const pkgDir = native_dir(baseDir);
	run('bun', ['install'], dir);
	run('bun', ['run', target.buildScript], pkgDir, { CARGO_BUILD_TARGET: target.triple });

	const binaryPath = join(pkgDir, target.nodeFile);
	if (!existsSync(binaryPath)) {
		throw new Error(`Expected built native addon at ${binaryPath}, but it was not produced`);
	}
	console.log(`[native] built ${target.nodeFile} (${(statSync(binaryPath).size / 1048576).toFixed(1)} MB)`);
}

function build_wasm(baseDir: string) {
	if (!has('--skip-prepare')) prepare(baseDir);
	const dir = repo_dir(baseDir);
	const pkgDir = native_dir(baseDir);
	const wasmOut = join(pkgDir, 'wasm');
	const wasmBin = join(pkgDir, 'target', 'wasm32-unknown-unknown', 'release', 'gpuix_native.wasm');

	run(
		'cargo',
		[`+${CONFIG.wasmNightlyToolchain}`, 'build', '--target', 'wasm32-unknown-unknown', '--no-default-features', '--release', '--lib'],
		pkgDir
	);
	mkdirSync(wasmOut, { recursive: true });
	run('wasm-bindgen', [wasmBin, '--target', 'web', '--out-dir', wasmOut, '--out-name', 'gpuix-web'], pkgDir);
	console.log(`[native] built browser wasm in ${wasmOut} (from ${dir})`);
}

function collect_node_files(fromDir: string, intoDir: string, recursive: boolean) {
	mkdirSync(intoDir, { recursive: true });
	const entries = readdirSync(fromDir, { recursive }) as string[];
	for (const entry of entries) {
		if (!entry.endsWith('.node')) continue;
		const src = join(fromDir, entry);
		const name = entry.split(/[/\\]/).at(-1)!;
		copyFileSync(src, join(intoDir, name));
	}
}

function package_all(baseDir: string) {
	// Packaging needs no Rust compilation, so skip cloning the Zed submodule.
	if (!has('--skip-prepare')) prepare(baseDir, { submodules: false });
	const dir = repo_dir(baseDir);
	const pkgDir = native_dir(baseDir);
	const artifactsArg = arg('--artifacts');
	const wasmArg = arg('--wasm-dir');
	const generatedArg = arg('--generated-dir');
	const packDirArg = arg('--pack-dir');
	const allowMissingWasm = has('--allow-missing-wasm');

	run('bun', ['install'], dir);

	if (generatedArg) {
		const genDir = resolve(generatedArg);
		for (const file of ['index.js', 'index.cjs', 'index.d.ts']) {
			const src = join(genDir, file);
			if (!existsSync(src)) throw new Error(`Missing generated loader/declaration ${src}`);
			copyFileSync(src, join(pkgDir, file));
		}
	}

	run('bun', ['run', 'build:js'], pkgDir);

	if (wasmArg) {
		const wasmSrc = resolve(wasmArg);
		rmSync(join(pkgDir, 'wasm'), { recursive: true, force: true });
		cpSync(wasmSrc, join(pkgDir, 'wasm'), { recursive: true });
	}
	if (!allowMissingWasm) {
		for (const file of ['gpuix-web.js', 'gpuix-web.d.ts', 'gpuix-web_bg.wasm']) {
			if (!existsSync(join(pkgDir, 'wasm', file))) {
				throw new Error(`Missing browser wasm artifact ${join(pkgDir, 'wasm', file)}; pass --wasm-dir or build wasm first`);
			}
		}
	}

	const artifactsDir = join(pkgDir, 'artifacts');
	rmSync(artifactsDir, { recursive: true, force: true });
	if (artifactsArg) {
		collect_node_files(resolve(artifactsArg), artifactsDir, true);
	} else {
		// Non-recursive when reading directly from `pkgDir` so `node_modules/` and `target/` are never scanned.
		collect_node_files(pkgDir, artifactsDir, false);
	}

	rmSync(join(pkgDir, 'npm'), { recursive: true, force: true });
	// Run the pinned `@napi-rs/cli` devDependency installed in `packages/native/node_modules/.bin/napi`.
	run('bun', ['run', 'napi', 'create-npm-dirs'], pkgDir);
	run('bun', ['run', 'napi', 'artifacts', '--output-dir', artifactsDir], pkgDir);

	// Ensure optionalDependencies and each platform package's manifest carry exact version, repo, and public publishConfig.
	const optionalDependencies: Record<string, string> = {};
	const platformDirs: string[] = [];
	for (const triple of CONFIG.targets) {
		const target = TARGETS[triple];
		const platformDir = join(pkgDir, 'npm', target.npmDir);
		const platformManifestPath = join(platformDir, 'package.json');
		if (!existsSync(platformManifestPath)) {
			throw new Error(`Missing platform package directory ${platformDir}`);
		}
		const platformNode = join(platformDir, target.nodeFile);
		if (!existsSync(platformNode)) {
			throw new Error(`Missing platform binary ${platformNode} (check --artifacts)`);
		}
		const platformPkg = JSON.parse(readFileSync(platformManifestPath, 'utf8'));
		platformPkg.version = CONFIG.version;
		platformPkg.license = 'Apache-2.0';
		platformPkg.repository = { type: 'git', url: CONFIG.repository };
		platformPkg.publishConfig = { registry: 'https://registry.npmjs.org/', access: 'public' };
		writeFileSync(platformManifestPath, JSON.stringify(platformPkg, null, 2) + '\n');
		optionalDependencies[platformPkg.name] = CONFIG.version;
		platformDirs.push(platformDir);
	}

	const rootManifestPath = join(pkgDir, 'package.json');
	const rootPkg = JSON.parse(readFileSync(rootManifestPath, 'utf8'));
	rootPkg.optionalDependencies = optionalDependencies;
	writeFileSync(rootManifestPath, JSON.stringify(rootPkg, null, 2) + '\n');

	// Verify generated loaders point at the renamed package and match `CONFIG.version`.
	for (const loader of ['index.js', 'index.cjs']) {
		const text = readFileSync(join(pkgDir, loader), 'utf8');
		if (!text.includes(`${CONFIG.packageName}-darwin-arm64`)) {
			throw new Error(`${loader} does not reference ${CONFIG.packageName}-darwin-arm64; pass --generated-dir from a native build`);
		}
		if (!text.includes(`'${CONFIG.version}'`)) {
			throw new Error(`${loader} does not embed expected version '${CONFIG.version}' (check Cargo.toml version rewrite)`);
		}
	}

	if (packDirArg) {
		const packDir = resolve(packDirArg);
		rmSync(packDir, { recursive: true, force: true });
		mkdirSync(packDir, { recursive: true });
		for (const pdir of [...platformDirs, pkgDir]) {
			run('npm', ['pack', '--pack-destination', packDir], pdir);
		}
		// Verify all 5 expected tarballs exist.
		tarball_overrides(packDir);
		console.log(`[native] packed 5 tarballs into ${packDir}`);
	}

	console.log(`[native] packaged ${CONFIG.packageName}@${CONFIG.version} with ${Object.keys(optionalDependencies).length} platform packages`);
}

function verify_tarballs(tarballsDir: string) {
	const overrides = tarball_overrides(tarballsDir);
	const hasTestRenderer = has('--has-test-renderer');
	const scratch = mkdtempSync(join(tmpdir(), 'gpuix-svelte-native-verify-'));
	try {
		writeFileSync(
			join(scratch, 'package.json'),
			JSON.stringify(
				{
					name: 'native-verify',
					version: '0.0.0',
					private: true,
					type: 'module',
					dependencies: { [CONFIG.packageName]: `>=${CONFIG.version}` },
					overrides
				},
				null,
				2
			) + '\n'
		);
		run('bun', ['install'], scratch);

		const script = `
			import { existsSync, statSync } from 'node:fs';
			import { createRequire } from 'node:module';
			import { dirname, join } from 'node:path';
			const req = createRequire(import.meta.url);
			const pkgDir = dirname(req.resolve(${JSON.stringify(`${CONFIG.packageName}/package.json`)}));
			for (const rel of ['browser.mjs', 'wasm/gpuix-web.js', 'wasm/gpuix-web.d.ts', 'wasm/gpuix-web_bg.wasm']) {
				if (!existsSync(join(pkgDir, rel))) throw new Error('missing ' + rel + ' in installed tarball');
			}
			const esm = await import(${JSON.stringify(CONFIG.packageName)});
			const cjs = req(${JSON.stringify(CONFIG.packageName)});
			for (const [label, mod] of [['esm', esm], ['cjs', cjs]]) {
				const r = new mod.GpuixRenderer();
				for (const m of ['closeWindow', 'startWindowMove', 'startWindowResize', 'getWindowState']) {
					if (typeof r[m] !== 'function') throw new Error(label + ' missing ' + m);
				}
				for (const call of [
					() => r.closeWindow(),
					() => r.startWindowMove(),
					() => r.startWindowResize('topLeft'),
					() => r.getWindowState()
				]) {
					let threw = false;
					try { call(); } catch (e) {
						threw = /GPUI (window|application) is not initialized/.test(e.message);
					}
					if (!threw) throw new Error(label + ' expected uninitialized error');
				}
				let badEdge = false;
				try { r.startWindowResize('center'); } catch (e) {
					badEdge = /Unknown window resize edge: center/.test(e.message);
				}
				if (!badEdge) throw new Error(label + ' expected invalid resize edge error');
			}
			const host = await import(${JSON.stringify(`${CONFIG.packageName}/host`)});
			if (typeof host.isUniversalProp !== 'function') throw new Error('missing host.isUniversalProp');
			if (${JSON.stringify(hasTestRenderer)}) {
				const t = new esm.TestGpuixRenderer(320, 200);
				t.applyBatch(JSON.stringify([['createElement', 1, 'text'], ['setText', 1, 'ok'], ['setRoot', 1]]));
				t.flush();
				if (t.getAllText()[0] !== 'ok') throw new Error('TestGpuixRenderer text mismatch');
				t.captureScreenshot('verify.png');
				if (statSync('verify.png').size === 0) throw new Error('TestGpuixRenderer empty screenshot');
			}
			console.log('verify ok (' + (process.versions.bun ? 'bun' : 'node') + ')');
		`;
		writeFileSync(join(scratch, 'verify.mjs'), script);
		const env = { NAPI_RS_ENFORCE_VERSION_CHECK: '1' };
		run('node', ['verify.mjs'], scratch, env);
		run('bun', ['verify.mjs'], scratch, env);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

/**
 * Installs root workspace dependencies with `@gpuix-svelte/native` and its 4 platform packages
 * overridden to the local `.tgz` tarballs in `tarballsDir`, then restores `package.json` and
 * `bun.lock` so the working tree stays clean.
 */
function install_tarballs(tarballsDir: string) {
	const overrides = tarball_overrides(tarballsDir);
	const manifestPath = join(ROOT, 'package.json');
	const lockPath = join(ROOT, 'bun.lock');
	const originalManifest = readFileSync(manifestPath, 'utf8');
	const originalLock = existsSync(lockPath) ? readFileSync(lockPath, 'utf8') : null;

	const pkg = JSON.parse(originalManifest);
	pkg.overrides = { ...(pkg.overrides ?? {}), ...overrides };
	writeFileSync(manifestPath, JSON.stringify(pkg, null, '\t') + '\n');
	try {
		run('bun', ['install'], ROOT);
	} finally {
		writeFileSync(manifestPath, originalManifest);
		if (originalLock !== null) writeFileSync(lockPath, originalLock);
	}
	console.log(`[native] installed workspace dependencies using tarballs from ${resolve(tarballsDir)}`);
}

function published_shasum(name: string, version: string): string | null {
	const check = capture('npm', ['view', `${name}@${version}`, 'dist.shasum'], ROOT);
	if (check.status === 0 && check.stdout) return check.stdout;
	if (/E404|404 Not Found/.test(check.stderr)) return null;
	throw new Error(`npm view ${name}@${version} failed: ${check.stderr || check.stdout}`);
}

function sha1_file(path: string): string {
	return createHash('sha1').update(readFileSync(path)).digest('hex');
}

function publish_all(baseDir: string) {
	const dryRun = has('--dry-run');
	const allowExisting = has('--allow-existing');
	const tarballsArg = arg('--tarballs');

	if (tarballsArg) {
		const dir = resolve(tarballsArg);
		const orderedNames = [...CONFIG.targets.map((triple) => `${CONFIG.packageName}-${TARGETS[triple].platformSuffix}`), CONFIG.packageName];
		for (const name of orderedNames) {
			const tgz = join(dir, tarball_name(name, CONFIG.version));
			if (!existsSync(tgz)) throw new Error(`Missing tarball to publish: ${tgz}`);
			if (!dryRun) {
				const existing = published_shasum(name, CONFIG.version);
				if (existing) {
					if (allowExisting || existing === sha1_file(tgz)) {
						console.log(`[native] ${name}@${CONFIG.version} is already on npm, skipping`);
						continue;
					}
					throw new Error(
						`${name}@${CONFIG.version} is already published on npm with a different shasum (${existing}); bump "version" in patches/upstream.json`
					);
				}
			}
			run('npm', ['publish', tgz, '--access', 'public', ...(dryRun ? ['--dry-run'] : [])], dir);
		}
		return;
	}

	const pkgDir = native_dir(baseDir);
	const npmDirs = CONFIG.targets.map((triple) => join(pkgDir, 'npm', TARGETS[triple].npmDir));

	for (const dir of npmDirs) {
		const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
		if (!dryRun && published_shasum(pkg.name, pkg.version)) {
			if (!allowExisting) {
				throw new Error(`${pkg.name}@${pkg.version} is already published on npm; bump "version" in patches/upstream.json`);
			}
			console.log(`[native] ${pkg.name}@${pkg.version} is already on npm, skipping`);
			continue;
		}
		run('npm', ['publish', '--access', 'public', ...(dryRun ? ['--dry-run'] : [])], dir);
	}

	const rootPkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
	if (!dryRun && published_shasum(rootPkg.name, rootPkg.version)) {
		if (!allowExisting) {
			throw new Error(`${rootPkg.name}@${rootPkg.version} is already published on npm; bump "version" in patches/upstream.json`);
		}
		console.log(`[native] ${rootPkg.name}@${rootPkg.version} is already on npm, skipping`);
		return;
	}
	run('npm', ['publish', '--access', 'public', '--ignore-scripts', ...(dryRun ? ['--dry-run'] : [])], pkgDir);
}

function install_local(baseDir: string) {
	const target = host_target();
	const pkgDir = native_dir(baseDir);
	const binaryPath = join(pkgDir, target.nodeFile);
	const scopeDir = join(ROOT, 'node_modules', '@gpuix-svelte');
	const mainDest = join(scopeDir, 'native');
	const platformName = `native-${target.platformSuffix}`;
	const platformDest = join(scopeDir, platformName);

	if (has('--rebuild') || !existsSync(binaryPath) || !existsSync(join(pkgDir, 'dist', 'host.js'))) {
		build(baseDir);
	}
	if (has('--wasm')) {
		build_wasm(baseDir);
	} else if (!existsSync(join(pkgDir, 'wasm', 'gpuix-web.js'))) {
		// Preserve any existing `@gpuix-svelte/native/wasm` before replacing `mainDest`.
		const fallbackWasm = [join(mainDest, 'wasm'), join(ROOT, 'node_modules', '@gpuix', 'native', 'wasm')].find((candidate) =>
			existsSync(join(candidate, 'gpuix-web.js'))
		);
		if (fallbackWasm) {
			console.log(`[native] copying existing wasm from ${fallbackWasm} (pass --wasm to rebuild wasm locally)`);
			cpSync(fallbackWasm, join(pkgDir, 'wasm'), { recursive: true });
		} else {
			console.warn('[native] no browser wasm found; pass --wasm if you need demo:web or docs playground');
		}
	}

	rmSync(mainDest, { recursive: true, force: true });
	rmSync(platformDest, { recursive: true, force: true });
	mkdirSync(mainDest, { recursive: true });
	mkdirSync(platformDest, { recursive: true });

	const rootPkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
	rootPkg.optionalDependencies = {
		[`${CONFIG.packageName}-${target.platformSuffix}`]: CONFIG.version
	};
	writeFileSync(join(mainDest, 'package.json'), JSON.stringify(rootPkg, null, 2) + '\n');

	for (const file of ['index.js', 'index.cjs', 'index.d.ts', 'browser.mjs', 'LICENSE']) {
		copyFileSync(join(pkgDir, file), join(mainDest, file));
	}
	cpSync(join(pkgDir, 'dist'), join(mainDest, 'dist'), { recursive: true });
	if (existsSync(join(pkgDir, 'wasm'))) {
		cpSync(join(pkgDir, 'wasm'), join(mainDest, 'wasm'), { recursive: true });
	}
	for (const dep of Object.keys(rootPkg.dependencies ?? {})) {
		const fromNative = join(repo_dir(baseDir), 'node_modules', dep);
		const intoMain = join(mainDest, 'node_modules', dep);
		if (existsSync(fromNative) && !existsSync(join(ROOT, 'node_modules', dep))) {
			mkdirSync(join(mainDest, 'node_modules'), { recursive: true });
			cpSync(fromNative, intoMain, { recursive: true });
		}
	}

	const platformPkg = {
		name: `${CONFIG.packageName}-${target.platformSuffix}`,
		version: CONFIG.version,
		license: 'Apache-2.0',
		main: target.nodeFile,
		files: [target.nodeFile],
		os: [process.platform],
		cpu: [process.arch],
		...(process.platform === 'linux' ? { libc: ['glibc'] } : {}),
		repository: { type: 'git', url: CONFIG.repository },
		publishConfig: { registry: 'https://registry.npmjs.org/', access: 'public' }
	};
	writeFileSync(join(platformDest, 'package.json'), JSON.stringify(platformPkg, null, 2) + '\n');
	copyFileSync(binaryPath, join(platformDest, target.nodeFile));

	console.log(`[native] installed ${CONFIG.packageName}@${CONFIG.version} + ${platformPkg.name} into node_modules/@gpuix-svelte/`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	const command = process.argv[2];
	const baseDir = resolve(arg('--dir') ?? join(ROOT, '.native-build'));

	switch (command) {
		case 'prepare':
			prepare(baseDir);
			break;
		case 'build':
			build(baseDir);
			break;
		case 'build-wasm':
			build_wasm(baseDir);
			break;
		case 'package':
			package_all(baseDir);
			break;
		case 'verify-tarballs': {
			const tarballsDir = process.argv[3];
			if (!tarballsDir) throw new Error('Usage: bun scripts/native.ts verify-tarballs <tarballs-dir> [--has-test-renderer]');
			verify_tarballs(tarballsDir);
			break;
		}
		case 'install-tarballs': {
			const tarballsDir = process.argv[3];
			if (!tarballsDir) throw new Error('Usage: bun scripts/native.ts install-tarballs <tarballs-dir>');
			install_tarballs(tarballsDir);
			break;
		}
		case 'publish':
			publish_all(baseDir);
			break;
		case 'install-local':
			install_local(baseDir);
			break;
		default:
			console.error(
				'Usage: bun scripts/native.ts <prepare|build|build-wasm|package|verify-tarballs|install-tarballs|publish|install-local> [options]'
			);
			process.exit(1);
	}
}
