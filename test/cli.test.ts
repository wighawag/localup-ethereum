import {spawn, spawnSync, type ChildProcess} from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {afterAll, beforeAll, describe, expect, it} from 'vitest';
import {isInLocalDevChainIdRange} from '../src/chain-id.js';
import {OWN_MNEMONIC, tempDir} from './helpers.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(ROOT, 'dist', 'cli.js');

/** The launcher replaces itself with the node (Linux, macOS, Node >= 22.15). */
const EXEC_REPLACES =
	process.platform !== 'win32' && typeof process.execve === 'function';

/** Ports this suite may bind: 8680 to 8689. */
const BUSY_PORT = 8680;

/** A fake command: a Node script, plus a `.cmd` shim of the npm/pnpm form for Windows. */
function fakeCommand(bin: string, name: string, script: string): void {
	const js = path.join(bin, `${name}.mjs`);
	writeFileSync(js, script);
	const unix = path.join(bin, name);
	writeFileSync(
		unix,
		`#!/usr/bin/env node\nimport(${JSON.stringify('./' + name + '.mjs')});\n`,
	);
	chmodSync(unix, 0o755);
	writeFileSync(
		path.join(bin, `${name}.cmd`),
		`@node "%~dp0\\${name}.mjs" %*\r\n`,
	);
}

/** Records argv and pid to $FAKE_LOG, prints a version for --version, exits with $FAKE_EXIT. */
const recorder = (name: string) =>
	[
		"import {appendFileSync} from 'node:fs';",
		'const args = process.argv.slice(2);',
		"if (args[0] === '--version') { process.stdout.write(process.env.FAKE_ANVIL_VERSION ?? 'anvil Version: 1.10.1\\n'); process.exit(0); }",
		`appendFileSync(process.env.FAKE_LOG, JSON.stringify({name: ${JSON.stringify(name)}, args, pid: process.pid}) + "\\n");`,
		'process.exit(Number(process.env.FAKE_EXIT ?? 0));',
	].join('\n');

let bin: string;
let log: string;
let baseEnv: Record<string, string>;
let busy: ChildProcess;

function pathWith(
	dir: string,
	env: Record<string, string>,
): Record<string, string> {
	const key =
		Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
	return {
		...env,
		[key]: [dir, path.dirname(process.execPath), env[key] ?? ''].join(
			path.delimiter,
		),
	};
}

function runCli(args: string[], env: Record<string, string> = {}) {
	const result = spawnSync(process.execPath, [CLI, ...args], {
		env: {...baseEnv, ...env},
		encoding: 'utf8',
		timeout: 20000,
	});
	return {
		code: result.status,
		stdout: result.stdout,
		stderr: result.stderr,
		pid: result.pid,
	};
}

function calls(): {name: string; args: string[]; pid: number}[] {
	if (!existsSync(log)) return [];
	return readFileSync(log, 'utf8')
		.trim()
		.split('\n')
		.map((l) => JSON.parse(l));
}

beforeAll(async () => {
	if (!existsSync(CLI))
		throw new Error(
			`${CLI} missing: run \`pnpm build\` first (\`pnpm test\` does)`,
		);
	bin = tempDir('le-bin-');
	log = path.join(bin, 'calls.jsonl');
	fakeCommand(bin, 'hardhat', recorder('hardhat'));
	fakeCommand(bin, 'anvil', recorder('anvil'));
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) {
		if (
			v !== undefined &&
			![
				'DEV_NODE',
				'DEV_CHAIN_ID',
				'STATE_DIR',
				'ANVIL_ARGS',
				'WEBEVM_NODE_ARGS',
				'MNEMONIC',
			].includes(k)
		)
			env[k] = v;
	}
	baseEnv = {...pathWith(bin, env), FAKE_LOG: log};
	// In its own process: runCli blocks this one (spawnSync), so a server here could not answer.
	busy = spawn(
		process.execPath,
		[
			'-e',
			`require('node:http').createServer((q, r) => { r.setHeader('content-type', 'application/json'); r.end(JSON.stringify({jsonrpc: '2.0', id: 1, result: '0x7a69'})); }).listen(${BUSY_PORT}, '127.0.0.1', () => console.log('listening'));`,
		],
		{stdio: ['ignore', 'pipe', 'inherit']},
	);
	await new Promise<void>((resolve) =>
		busy.stdout!.once('data', () => resolve()),
	);
});

afterAll(() => {
	busy.kill();
});

describe('localup-ethereum chain-id', () => {
	it('prints DEV_CHAIN_ID=<in-range id> and claims it in the registry', () => {
		const state = tempDir('le-state-');
		const stateDir = path.join(tempDir('le-co-'), 'gen');
		mkdirSync(stateDir);
		const result = runCli(['chain-id'], {
			XDG_STATE_HOME: state,
			LOCALAPPDATA: state,
			STATE_DIR: stateDir,
		});
		expect(result.stderr).toBe('');
		expect(result.code).toBe(0);
		const m = /^DEV_CHAIN_ID=(\d+)\n$/.exec(result.stdout);
		expect(m).not.toBeNull();
		const id = Number(m![1]);
		expect(isInLocalDevChainIdRange(id)).toBe(true);
		expect(
			readFileSync(
				path.join(state, 'localup', 'chain-ids', String(id)),
				'utf8',
			),
		).toBe(stateDir + '\n');
		const again = runCli(['chain-id'], {
			XDG_STATE_HOME: state,
			LOCALAPPDATA: state,
			STATE_DIR: stateDir,
		});
		expect(Number(/=(\d+)/.exec(again.stdout)![1])).toBeGreaterThan(id);
	});

	it('refuses without STATE_DIR, printing nothing on stdout', () => {
		const result = runCli(['chain-id'], {XDG_STATE_HOME: tempDir('le-state-')});
		expect(result.code).toBe(1);
		expect(result.stdout).toBe('');
		expect(result.stderr).toMatch(/STATE_DIR is not set/);
	});
});

describe('localup-ethereum node', () => {
	it('runs the fallback command with --port, replacing itself where it can', () => {
		const before = calls().length;
		const result = runCli([
			'node',
			'--port',
			'8546',
			'--',
			'hardhat',
			'--network',
			'local',
			'node',
		]);
		expect(result.code).toBe(0);
		const call = calls()[before];
		expect(call.name).toBe('hardhat');
		expect(call.args).toEqual(['--network', 'local', 'node', '--port', '8546']);
		if (EXEC_REPLACES) expect(call.pid).toBe(result.pid);
		else expect(call.pid).not.toBe(result.pid);
	});

	it("exits with the node's exit code", () => {
		const result = runCli(['node', '--port', '8546', '--', 'hardhat', 'node'], {
			FAKE_EXIT: '7',
		});
		expect(result.code).toBe(7);
	});

	it('runs anvil with DEV_NODE=anvil', () => {
		const stateDir = tempDir('le-gen-');
		const before = calls().length;
		const result = runCli(['node', '--port', '8681', '--', 'hardhat', 'node'], {
			DEV_NODE: 'anvil',
			STATE_DIR: stateDir,
			DEV_CHAIN_ID: '313370029085407',
			ANVIL_ARGS: '--block-time 3',
		});
		expect(result.code).toBe(0);
		expect(result.stderr).toMatch(/anvil 1\.10\.1 starts a new chain/);
		const call = calls()[before];
		expect(call.name).toBe('anvil');
		expect(call.args).toEqual([
			'--port',
			'8681',
			'--chain-id',
			'313370029085407',
			'--state',
			path.join(stateDir, 'anvil-state.json'),
			'--state-interval',
			'1',
			'--block-time',
			'3',
		]);
	});

	it('runs webevm-node with DEV_NODE=webevm, or says what to install', () => {
		const args = ['node', '--port', '8681', '--', 'hardhat', 'node'];
		const missing = runCli(args, {DEV_NODE: 'webevm'});
		expect(missing.code).toBe(1);
		expect(missing.stderr).toMatch(
			/command not found: webevm-node\..*@webevm\/node/,
		);
		fakeCommand(bin, 'webevm-node', recorder('webevm-node'));
		const before = calls().length;
		const result = runCli(args, {
			DEV_NODE: 'webevm',
			DEV_CHAIN_ID: '1337',
			WEBEVM_NODE_ARGS: '-b 3',
		});
		expect(result.code).toBe(0);
		expect(JSON.stringify(calls().slice(before))).toContain(
			'"--port","8681","--chain-id","1337","-b","3"',
		);
	});

	it.each(['anvil', 'webevm'])(
		'gives MNEMONIC to %s as one argument, and does not print it',
		(devNode) => {
			fakeCommand(bin, 'webevm-node', recorder('webevm-node'));
			const args = ['node', '--port', '8681', '--', 'hardhat', 'node'];
			const env = {DEV_NODE: devNode, STATE_DIR: tempDir('le-gen-')};
			const before = calls().length;
			const result = runCli(args, {...env, MNEMONIC: OWN_MNEMONIC});
			expect(result.code).toBe(0);
			expect(calls()[before].args).toContain(`--mnemonic=${OWN_MNEMONIC}`);
			expect(result.stderr).toMatch(/those of MNEMONIC/);
			expect(result.stdout + result.stderr).not.toMatch(/legal|winner/);
			const secret = runCli(args, {...env, MNEMONIC: 'SECRET'});
			expect(secret.code).toBe(1);
			expect(secret.stderr).toMatch(/keystore/);
			expect(calls().length).toBe(before + 1);
		},
	);

	it('refuses an anvil older than 1.10, running nothing', () => {
		const before = calls().length;
		const result = runCli(['node', '--port', '8681', '--', 'hardhat', 'node'], {
			DEV_NODE: 'anvil',
			STATE_DIR: tempDir('le-gen-'),
			FAKE_ANVIL_VERSION: 'anvil Version: 1.7.1-dev\n',
		});
		expect(result.code).toBe(1);
		expect(result.stderr).toMatch(/anvil 1\.7\.1 is too old.*foundryup/s);
		expect(calls().length).toBe(before);
	});

	it('refuses when a JSON-RPC node already answers on the port', () => {
		const result = runCli(
			['node', '--port', String(BUSY_PORT), '--', 'hardhat', 'node'],
			{
				DEV_NODE: 'anvil',
				STATE_DIR: tempDir('le-gen-'),
			},
		);
		expect(result.code).toBe(1);
		expect(result.stderr).toMatch(
			new RegExp(`already answers on port ${BUSY_PORT} \\(chain id 0x7a69\\)`),
		);
	});

	it.skipIf(process.platform !== 'linux')(
		'hands the node a blocking stdout, though the launcher used the pipe',
		() => {
			const result = runCli([
				'node',
				'--port',
				'8546',
				'--',
				'sh',
				'-c',
				'grep flags /proc/self/fdinfo/1',
			]);
			expect(result.code).toBe(0);
			const flags = parseInt(/flags:\s+(\d+)/.exec(result.stdout)![1], 8);
			expect(flags & 0o4000).toBe(0); // O_NONBLOCK
		},
	);

	it('refuses without --port', () => {
		const result = runCli(['node', '--', 'hardhat', 'node']);
		expect(result.code).toBe(1);
		expect(result.stderr).toMatch(/--port is required/);
	});
});

describe.skipIf(process.platform === 'win32')(
	'the launcher as a child (Windows, older Node)',
	() => {
		it('runAsChild waits out SIGHUP and SIGINT sent to it, forwards SIGTERM, and reports how the node ended', async () => {
			const dir = tempDir('le-child-');
			const marker = path.join(dir, 'node-got');
			const node = path.join(dir, 'node.mjs');
			writeFileSync(
				node,
				[
					"import {writeFileSync} from 'node:fs';",
					`process.on('SIGTERM', () => { writeFileSync(${JSON.stringify(marker)}, 'SIGTERM'); process.kill(process.pid, 'SIGKILL'); });`,
					"process.stdout.write('ready\\n');",
					'setInterval(() => {}, 1000);',
				].join('\n'),
			);
			const runner = path.join(dir, 'runner.mjs');
			writeFileSync(
				runner,
				[
					`import {runAsChild} from ${JSON.stringify(path.join(ROOT, 'dist', 'exec.js'))};`,
					`const r = await runAsChild([process.execPath, ${JSON.stringify(node)}], process.env);`,
					"process.stdout.write('done ' + JSON.stringify(r) + '\\n');",
				].join('\n'),
			);
			const child = spawn(process.execPath, [runner], {
				stdio: ['ignore', 'pipe', 'inherit'],
			});
			let out = '';
			child.stdout.setEncoding('utf8');
			child.stdout.on('data', (d: string) => (out += d));
			const until = async (pred: () => boolean) => {
				for (let i = 0; i < 100 && !pred(); i++)
					await new Promise((r) => setTimeout(r, 50));
			};
			await until(() => out.includes('ready'));
			child.kill('SIGHUP');
			child.kill('SIGINT');
			await new Promise((r) => setTimeout(r, 300));
			expect(child.exitCode).toBeNull();
			expect(existsSync(marker)).toBe(false);
			child.kill('SIGTERM');
			await until(() => out.includes('done'));
			expect(readFileSync(marker, 'utf8')).toBe('SIGTERM');
			expect(out).toMatch(/done \{"code":1,"signal":"SIGKILL"\}/);
		});
	},
);
