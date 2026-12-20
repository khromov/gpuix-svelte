/**
 * Builds, packages, installs locally, and publishes `@gpuix-svelte/native` from the pinned
 * `remorses/gpuix` commit and the patches in `patches/`.
 *
 * Subcommands:
 *   bun scripts/native.ts prepare       [--dir .native-build]
 *   bun scripts/native.ts build         [--dir .native-build] [--target <triple>] [--skip-prepare]
 *   bun scripts/native.ts build-wasm    [--dir .native-build] [--skip-prepare]
 *   bun scripts/native.ts package       [--dir .native-build] [--artifacts <dir>] [--wasm-dir <dir>] [--generated-dir <dir>] [--allow-missing-wasm]
 *   bun scripts/native.ts publish       [--dir .native-build] [--dry-run]
 *   bun scripts/native.ts install-local [--dir .native-build] [--rebuild] [--wasm]
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface UpstreamConfig {
	repo: string;
	commit: string;
	packageName: string;
	binaryName: string;
	version: string;
	repository: string;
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
	const shell = process.platform === 'win32' && command !== process.execPath;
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
	const shell = process.platform === 'win32' && command !== process.execPath;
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

function rewrite_native_package(repoDir: string, nativeDir: string) {
	// Keep the workspace scoped to packages/native so renaming `@gpuix/native` does not break
	// upstream's react/solid/example workspace references during `bun install`.
	const rootManifestPath = join(repoDir, 'package.json');
	if (existsSync(rootManifestPath)) {
		const rootPkg = JSON.parse(readFileSync(rootManifestPath, 'utf8'));
		rootPkg.workspaces = ['packages/native'];
		writeFileSync(rootManifestPath, JSON.stringify(rootPkg, null, 2) + '\n');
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

function prepare(baseDir: string) {
	const dir = repo_dir(baseDir);
	mkdirSync(baseDir, { recursive: true });

	if (!existsSync(join(dir, '.git'))) {
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir, { recursive: true });
		run('git', ['init'], dir);
		run('git', ['remote', 'add', 'origin', CONFIG.repo], dir);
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
	run('git', ['submodule', 'update', '--init', '--recursive', '--depth', '1'], dir);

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

	run('cargo', ['+nightly', 'build', '--target', 'wasm32-unknown-unknown', '--no-default-features', '--release', '--lib'], pkgDir);
	mkdirSync(wasmOut, { recursive: true });
	run('wasm-bindgen', [wasmBin, '--target', 'web', '--out-dir', wasmOut, '--out-name', 'gpuix-web'], pkgDir);
	console.log(`[native] built browser wasm in ${wasmOut} (from ${dir})`);
}

function collect_node_files(fromDir: string, intoDir: string) {
	mkdirSync(intoDir, { recursive: true });
	for (const entry of readdirSync(fromDir, { recursive: true }) as string[]) {
		if (!entry.endsWith('.node')) continue;
		const src = join(fromDir, entry);
		const name = entry.split(/[/\\]/).at(-1)!;
		copyFileSync(src, join(intoDir, name));
	}
}

function package_all(baseDir: string) {
	if (!has('--skip-prepare')) prepare(baseDir);
	const dir = repo_dir(baseDir);
	const pkgDir = native_dir(baseDir);
	const artifactsArg = arg('--artifacts');
	const wasmArg = arg('--wasm-dir');
	const generatedArg = arg('--generated-dir');
	const allowMissingWasm = has('--allow-missing-wasm');

	run('bun', ['install'], dir);

	if (generatedArg) {
		const genDir = resolve(generatedArg);
		for (const file of ['index.js', 'index.cjs', 'index.d.ts']) {
			const src = join(genDir, file);
			if (existsSync(src)) copyFileSync(src, join(pkgDir, file));
		}
	}

	run('bun', ['run', 'build:js'], pkgDir);

	if (wasmArg) {
		const wasmSrc = resolve(wasmArg);
		rmSync(join(pkgDir, 'wasm'), { recursive: true, force: true });
		cpSync(wasmSrc, join(pkgDir, 'wasm'), { recursive: true });
	}
	if (!allowMissingWasm) {
		for (const file of ['gpuix-web.js', 'gpuix-web_bg.wasm']) {
			if (!existsSync(join(pkgDir, 'wasm', file))) {
				throw new Error(`Missing browser wasm artifact ${join(pkgDir, 'wasm', file)}; pass --wasm-dir or build wasm first`);
			}
		}
	}

	const artifactsDir = join(pkgDir, 'artifacts');
	rmSync(artifactsDir, { recursive: true, force: true });
	if (artifactsArg) {
		collect_node_files(resolve(artifactsArg), artifactsDir);
	} else {
		collect_node_files(pkgDir, artifactsDir);
	}

	rmSync(join(pkgDir, 'npm'), { recursive: true, force: true });
	run('bunx', ['@napi-rs/cli', 'create-npm-dirs'], pkgDir);
	run('bunx', ['@napi-rs/cli', 'artifacts', '--output-dir', artifactsDir], pkgDir);

	// Ensure optionalDependencies and each platform package's manifest carry exact version, repo, and public publishConfig.
	const optionalDependencies: Record<string, string> = {};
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
	}

	const rootManifestPath = join(pkgDir, 'package.json');
	const rootPkg = JSON.parse(readFileSync(rootManifestPath, 'utf8'));
	rootPkg.optionalDependencies = optionalDependencies;
	writeFileSync(rootManifestPath, JSON.stringify(rootPkg, null, 2) + '\n');

	// Verify generated loaders point at the renamed package, not `@gpuix/native`.
	for (const loader of ['index.js', 'index.cjs']) {
		const text = readFileSync(join(pkgDir, loader), 'utf8');
		if (!text.includes(`${CONFIG.packageName}-darwin-arm64`)) {
			throw new Error(`${loader} does not reference ${CONFIG.packageName}-darwin-arm64; pass --generated-dir from a native build`);
		}
	}

	console.log(`[native] packaged ${CONFIG.packageName}@${CONFIG.version} with ${Object.keys(optionalDependencies).length} platform packages`);
}

function already_published(name: string, version: string): boolean {
	const check = capture('npm', ['view', `${name}@${version}`, 'version'], ROOT);
	return check.status === 0 && check.stdout === version;
}

function publish_all(baseDir: string) {
	const pkgDir = native_dir(baseDir);
	const dryRun = has('--dry-run');
	const npmDirs = CONFIG.targets.map((triple) => join(pkgDir, 'npm', TARGETS[triple].npmDir));

	for (const dir of npmDirs) {
		const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
		if (!dryRun && already_published(pkg.name, pkg.version)) {
			console.log(`[native] ${pkg.name}@${pkg.version} is already on npm, skipping`);
			continue;
		}
		run('npm', ['publish', '--access', 'public', ...(dryRun ? ['--dry-run'] : [])], dir);
	}

	const rootPkg = JSON.parse(readFileSync(join(pkgDir, 'package.json'), 'utf8'));
	if (!dryRun && already_published(rootPkg.name, rootPkg.version)) {
		console.log(`[native] ${rootPkg.name}@${rootPkg.version} is already on npm, skipping`);
		return;
	}
	run('npm', ['publish', '--access', 'public', '--ignore-scripts', ...(dryRun ? ['--dry-run'] : [])], pkgDir);
}

function install_local(baseDir: string) {
	const target = host_target();
	const pkgDir = native_dir(baseDir);
	const binaryPath = join(pkgDir, target.nodeFile);

	if (has('--rebuild') || !existsSync(binaryPath) || !existsSync(join(pkgDir, 'dist', 'host.js'))) {
		build(baseDir);
	}
	if (has('--wasm')) {
		build_wasm(baseDir);
	} else if (!existsSync(join(pkgDir, 'wasm', 'gpuix-web.js'))) {
		// Copy wasm from an existing `@gpuix/native` in node_modules (if present) so browser tests can run locally without nightly Rust.
		const fallbackWasm = [
			join(ROOT, 'node_modules', '@gpuix', 'native', 'wasm'),
			join(ROOT, '..', '..', '..', 'node_modules', '@gpuix', 'native', 'wasm')
		].find((candidate) => existsSync(join(candidate, 'gpuix-web.js')));
		if (fallbackWasm) {
			console.log(`[native] copying fallback wasm from ${fallbackWasm} (pass --wasm to rebuild wasm locally)`);
			cpSync(fallbackWasm, join(pkgDir, 'wasm'), { recursive: true });
		}
	}

	// Stage `@gpuix-svelte/native` and its host platform package in node_modules/@gpuix-svelte/.
	const scopeDir = join(ROOT, 'node_modules', '@gpuix-svelte');
	const mainDest = join(scopeDir, 'native');
	const platformName = `native-${target.platformSuffix}`;
	const platformDest = join(scopeDir, platformName);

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
	// Ensure runtime dependencies (eventsource-parser, zod) are resolvable from mainDest.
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
	case 'publish':
		publish_all(baseDir);
		break;
	case 'install-local':
		install_local(baseDir);
		break;
	default:
		console.error('Usage: bun scripts/native.ts <prepare|build|build-wasm|package|publish|install-local> [options]');
		process.exit(1);
}
