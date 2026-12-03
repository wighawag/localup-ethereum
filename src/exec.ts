import {spawn, spawnSync} from 'node:child_process';
import {accessSync, constants, readFileSync, statSync} from 'node:fs';
import path from 'node:path';
import {LocalupEthereumError as LocalupError, type Env} from './errors.js';

export type ResolvedCommand = {file: string; args: string[]};

export type RunResult = {code: number; signal?: NodeJS.Signals};

function pathKey(env: Env, platform: NodeJS.Platform): string {
	if (platform !== 'win32') return 'PATH';
	return Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'Path';
}

function isFile(p: string): boolean {
	try {
		return statSync(p).isFile();
	} catch {
		return false;
	}
}

function isExecutable(p: string): boolean {
	try {
		accessSync(p, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

/** Searches PATH (and PATHEXT on Windows) for `command`; returns its full path. */
export function which(
	command: string,
	env: Env,
	platform: NodeJS.Platform = process.platform,
	cwd = process.cwd(),
): string | undefined {
	const pathMod = platform === 'win32' ? path.win32 : path.posix;
	const exts =
		platform === 'win32'
			? [
					'',
					...(env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean),
				]
			: [''];
	const hasDir =
		command.includes('/') || (platform === 'win32' && command.includes('\\'));
	const dirs = hasDir
		? [cwd]
		: (env[pathKey(env, platform)] ?? '')
				.split(pathMod.delimiter)
				.filter(Boolean);
	for (const dir of dirs) {
		const base = pathMod.resolve(dir, command);
		for (const ext of exts) {
			const candidate = base + ext;
			if (
				platform === 'win32' &&
				ext === '' &&
				!/\.[A-Za-z0-9]+$/.test(command)
			)
				continue;
			if (
				isFile(candidate) &&
				(platform === 'win32' || isExecutable(candidate))
			)
				return candidate;
		}
	}
	return undefined;
}

/**
 * Reads the JavaScript entry an npm or pnpm `.cmd` shim points at. Both
 * generators (cmd-shim) write the target as `"%~dp0\<relative path>"`.
 */
export function shimTarget(
	cmdFile: string,
	content: string,
): string | undefined {
	const m = /"%~?dp0%?\\?([^"%]+?\.[cm]?js)"/i.exec(content);
	if (!m) return undefined;
	return path.win32.resolve(path.win32.dirname(cmdFile), m[1]);
}

// which, shimTarget and resolveCommand are localup's own (src/exec.ts there), copied: this
// package has no dependency on localup.

/**
 * Turns argv into something `spawn` can run WITHOUT a shell on every platform.
 * On Windows a `.cmd`/`.bat` shim cannot be spawned without a shell, so an npm
 * or pnpm shim is resolved to its JavaScript entry, run with this Node.
 */
export type ResolveOptions = {
	env: Env;
	platform?: NodeJS.Platform;
	cwd?: string;
	readFile?: (p: string) => string;
	which?: (command: string) => string | undefined;
};

export function resolveCommand(
	argv: readonly string[],
	options: ResolveOptions,
): ResolvedCommand {
	const platform = options.platform ?? process.platform;
	const cwd = options.cwd ?? process.cwd();
	const readFile = options.readFile ?? ((p: string) => readFileSync(p, 'utf8'));
	const find =
		options.which ?? ((c: string) => which(c, options.env, platform, cwd));
	const [command, ...args] = argv;
	if (!command) throw new LocalupError('no command given');
	if (platform !== 'win32') return {file: command, args};
	const found = find(command);
	if (!found) return {file: command, args};
	if (/\.(cmd|bat)$/i.test(found)) {
		const target = shimTarget(found, readFile(found));
		if (!target) {
			throw new LocalupError(
				`${found} is a batch file that is not an npm/pnpm shim; localup-ethereum runs commands without a shell, so give it an executable or a Node script`,
			);
		}
		return {file: process.execPath, args: [target, ...args]};
	}
	if (/\.[cm]?js$/i.test(found)) {
		return {file: process.execPath, args: [found, ...args]};
	}
	return {file: found, args};
}

/** `anvil --version`'s stdout, or undefined when no anvil is found on PATH. */
export function anvilVersion(env: Env): string | undefined {
	if (process.platform !== 'win32' && !which('anvil', env)) return undefined;
	// Throws for an anvil.cmd/.bat that is not an npm shim: found, but not runnable without a shell.
	const resolved = resolveCommand(['anvil', '--version'], {env});
	const result = spawnSync(resolved.file, resolved.args, {
		env: env as NodeJS.ProcessEnv,
		encoding: 'utf8',
		timeout: 10000,
		stdio: ['ignore', 'pipe', 'pipe'],
	});
	if (result.error) {
		if ((result.error as NodeJS.ErrnoException).code === 'ENOENT')
			return undefined;
		throw result.error;
	}
	return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

/** The chain id a JSON-RPC node answers on 127.0.0.1:<port> within a second, or undefined. */
export async function rpcAnswers(port: number): Promise<string | undefined> {
	try {
		const response = await fetch(`http://127.0.0.1:${port}`, {
			method: 'POST',
			headers: {'content-type': 'application/json'},
			body: JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				method: 'eth_chainId',
				params: [],
			}),
			signal: AbortSignal.timeout(1000),
		});
		const body = (await response.json()) as {
			jsonrpc?: unknown;
			result?: unknown;
		};
		if (body && typeof body === 'object' && 'jsonrpc' in body) {
			return typeof body.result === 'string' ? body.result : 'unknown';
		}
	} catch {
		// Nothing listening, not HTTP, not JSON: no node answers.
	}
	return undefined;
}

/** True where {@link handOver} replaces this process: Linux and macOS, Node >= 22.15. */
export function canReplaceProcess(): boolean {
	return process.platform !== 'win32' && typeof process.execve === 'function';
}

/** Waits until everything written to stdout and stderr so far is flushed. */
function flushOutput(): Promise<void> {
	const flush = (stream: NodeJS.WriteStream) =>
		new Promise<void>((resolve) => stream.write('', () => resolve()));
	return Promise.all([flush(process.stdout), flush(process.stderr)]).then(
		() => undefined,
	);
}

/**
 * Runs the node as a child (Windows, or Node older than 22.15) and resolves with its status. The
 * child stays in this process group: the terminal delivers Ctrl-C (and, on POSIX, a hangup) to the
 * whole group, the node included, so the launcher only waits for those; it forwards SIGTERM, which
 * is sent to it alone.
 */
export function runAsChild(
	argv: readonly string[],
	env: Env,
): Promise<RunResult> {
	const {file, args} = resolveCommand(argv, {env});
	return new Promise((resolve, reject) => {
		const child = spawn(file, args, {
			env: env as NodeJS.ProcessEnv,
			stdio: 'inherit',
		});
		const wait = () => {};
		const forward = () => child.kill('SIGTERM');
		const waited: NodeJS.Signals[] =
			process.platform === 'win32'
				? ['SIGINT', 'SIGBREAK']
				: ['SIGINT', 'SIGHUP'];
		for (const s of waited) process.on(s, wait);
		if (process.platform !== 'win32') process.on('SIGTERM', forward);
		const cleanup = () => {
			for (const s of waited) process.off(s, wait);
			process.off('SIGTERM', forward);
		};
		child.once('error', (err) => {
			cleanup();
			const e = err as NodeJS.ErrnoException;
			reject(
				e.code === 'ENOENT'
					? new LocalupError(`command not found: ${argv[0]}`)
					: err,
			);
		});
		child.once('exit', (code, signal) => {
			cleanup();
			resolve({code: code ?? 1, signal: signal ?? undefined});
		});
	});
}

/**
 * Hands this process over to the node for good. On Linux and macOS (Node >= 22.15) the node
 * REPLACES this process (`process.execve`: the same pid, nothing of the launcher left in memory,
 * every signal straight to the node) and this never returns. Elsewhere it runs the node with
 * {@link runAsChild} and exits as the node did.
 */
export async function handOver(
	argv: readonly string[],
	env: Env,
): Promise<never> {
	const [command, ...args] = argv;
	if (!command) throw new LocalupError('no command given');
	if (canReplaceProcess()) {
		const file = which(command, env);
		if (!file) throw new LocalupError(`command not found: ${command}`);
		await flushOutput();
		// Node puts a stdout or stderr PIPE in non-blocking mode once it has used it, and that flag
		// belongs to the open file, so it would survive execve: a command writing to a full pipe
		// would then get EAGAIN. Put both back to blocking (a terminal and a file already are).
		for (const stream of [process.stdout, process.stderr]) {
			(
				stream as unknown as {_handle?: {setBlocking?: (b: boolean) => unknown}}
			)._handle?.setBlocking?.(true);
		}
		// Node starts with SIGPIPE and SIGXFSZ ignored, and an ignored signal stays ignored across
		// execve: adding then removing a listener puts them back to their default for the node.
		const noop = () => {};
		for (const signal of ['SIGPIPE', 'SIGXFSZ'] as const) {
			process.on(signal, noop);
			process.off(signal, noop);
		}
		const clean: Record<string, string> = {};
		for (const [k, v] of Object.entries(env)) if (v !== undefined) clean[k] = v;
		process.execve!(file, [command, ...args], clean);
	}
	const result = await runAsChild(argv, env);
	if (result.signal) {
		// Die of the same signal, so a parent sees what the node saw.
		process.kill(process.pid, result.signal);
	}
	process.exit(result.code);
}
