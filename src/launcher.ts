import path from 'node:path';
import {isLocalDevChainId} from './chain-id.js';
import {LocalupEthereumError, type Env} from './errors.js';

/** anvil's state file inside a generation: `dev/localup.json`'s `reuseIfExists` names it too. */
export const ANVIL_STATE_FILE = 'anvil-state.json';

/** The oldest anvil that keeps its genesis across `--state` reloads and dumps on SIGHUP. */
export const ANVIL_MIN_VERSION: readonly [number, number, number] = [1, 10, 0];

export const ANVIL_INSTALL_HINT =
	"Install Foundry 1.10 or later with foundryup (https://getfoundry.sh: `curl -L https://foundry.paradigm.xyz | bash`, then `foundryup`). npm's @foundry-rs/anvil stopped at 1.7.1, and a distribution package may be older too (nixpkgs had 1.7.1 in December 2026).";

export type NodeArgs = {port: number; fallback: string[]};

export const NODE_USAGE =
	'usage: localup-ethereum node --port <port> -- <fallback command> [args...]';

function parsePort(value: string): number {
	const port = /^[0-9]+$/.test(value) ? Number(value) : Number.NaN;
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		throw new LocalupEthereumError(
			`--port ${value} is not a port (1 to 65535)\n${NODE_USAGE}`,
		);
	}
	return port;
}

/** `--port <n>` / `--port=<n>` (the last one wins), then `--` and the fallback command. */
export function parseNodeArgs(args: readonly string[]): NodeArgs {
	let port: number | undefined;
	let i = 0;
	for (; i < args.length; i++) {
		const arg = args[i];
		if (arg === '--') break;
		if (arg === '--port') {
			const value = args[++i];
			if (value === undefined)
				throw new LocalupEthereumError(`--port needs a value\n${NODE_USAGE}`);
			port = parsePort(value);
		} else if (arg.startsWith('--port=')) {
			port = parsePort(arg.slice('--port='.length));
		} else {
			throw new LocalupEthereumError(`unknown option ${arg}\n${NODE_USAGE}`);
		}
	}
	const fallback = args.slice(i + 1);
	if (i >= args.length || fallback.length === 0) {
		throw new LocalupEthereumError(
			`a fallback command after -- is required\n${NODE_USAGE}`,
		);
	}
	if (port === undefined)
		throw new LocalupEthereumError(`--port is required\n${NODE_USAGE}`);
	return {port, fallback: [...fallback]};
}

/** The first `x.y.z` of `anvil --version`'s output. */
export function parseAnvilVersion(
	text: string,
): [number, number, number] | undefined {
	const m = /(\d+)\.(\d+)\.(\d+)/.exec(text);
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
}

function atLeast(v: readonly number[], min: readonly number[]): boolean {
	for (let i = 0; i < min.length; i++) {
		if (v[i] !== min[i]) return v[i] > min[i];
	}
	return true;
}

/** Everything the launcher reads outside its arguments, injected so tests control it. */
export type LauncherDeps = {
	env: Env;
	/** `anvil --version`'s stdout, or undefined when no anvil is found on PATH. */
	anvilVersion: () => string | undefined;
	/** The chain id a JSON-RPC node answers on 127.0.0.1:<port>, or undefined when none does. */
	rpcAnswers: (port: number) => Promise<string | undefined>;
	exists: (file: string) => boolean;
};

export type NodePlan = {
	kind: 'fallback' | 'anvil';
	/** argv of the node to run, resolved on PATH. */
	argv: string[];
	/** Printed to stderr before the node starts. */
	warnings: string[];
	notes: string[];
};

/** Flags of ANVIL_ARGS that would take the node off its allocated port, chain id or generation. */
const REFUSED_ANVIL_FLAGS = [
	'--port',
	'-p',
	'--chain-id',
	'--state',
	'--load-state',
	'--dump-state',
];
const STATE_INTERVAL_FLAGS = ['--state-interval', '-s'];

/** The flag an argument sets: `--x=v` and `--x` give `--x`; `-p8545` gives `-p`, as clap reads it. */
function flagName(arg: string): string {
	if (/^-[A-Za-z]./.test(arg)) return arg.slice(0, 2);
	const eq = arg.indexOf('=');
	return arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
}

/** ANVIL_ARGS split on whitespace, checked. */
export function anvilExtraArgs(env: Env): string[] {
	const extra = (env.ANVIL_ARGS ?? '').split(/\s+/).filter(Boolean);
	for (const arg of extra) {
		if (REFUSED_ANVIL_FLAGS.includes(flagName(arg))) {
			throw new LocalupEthereumError(
				`ANVIL_ARGS sets ${flagName(arg)}, which the launcher owns (the port from --port, the chain id from DEV_CHAIN_ID, the state in STATE_DIR); remove it from ANVIL_ARGS`,
			);
		}
	}
	return extra;
}

function devChainIdArgs(env: Env): string[] {
	const raw = env.DEV_CHAIN_ID?.trim() ?? '';
	if (raw === '') return [];
	if (raw === 'fresh') {
		throw new LocalupEthereumError(
			"DEV_CHAIN_ID=fresh with DEV_NODE=anvil: a persistent anvil keeps its generation's chain id (localup sets DEV_CHAIN_ID in .localup/env); remove the `fresh` (most likely from a .env.local, which ranks above .localup/env)",
		);
	}
	const id = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
	if (!Number.isSafeInteger(id) || !isLocalDevChainId(id)) {
		throw new LocalupEthereumError(
			`DEV_CHAIN_ID=${raw} is not a local dev chain id (31337, 1337, or 313370000000000 to 313379999999999)`,
		);
	}
	return ['--chain-id', String(id)];
}

/** What `localup-ethereum node` runs, or why it refuses. */
export async function planNode(
	args: NodeArgs,
	deps: LauncherDeps,
): Promise<NodePlan> {
	const {env} = deps;
	const devNode = env.DEV_NODE?.trim() ?? '';
	if (devNode === '' || devNode === 'hardhat') {
		const warnings: string[] = [];
		if (env.DEV_CHAIN_ID?.trim() === 'fresh' && env.STATE_DIR) {
			warnings.push(
				"DEV_CHAIN_ID=fresh while localup manages the chain id (STATE_DIR is set): the `fresh` (most likely from a .env.local, which ranks above .localup/env) overrides the generation's id; remove it",
			);
		}
		return {
			kind: 'fallback',
			argv: [...args.fallback, '--port', String(args.port)],
			warnings,
			notes: [],
		};
	}
	if (devNode !== 'anvil') {
		throw new LocalupEthereumError(
			`DEV_NODE=${devNode} is not a node this launcher knows (unset, hardhat or anvil)`,
		);
	}

	const stateDir = env.STATE_DIR;
	if (!stateDir) {
		throw new LocalupEthereumError(
			'DEV_NODE=anvil needs STATE_DIR (the generation directory anvil keeps its state in): start the stack with `localup start --persistent`',
		);
	}
	const chainIdArgs = devChainIdArgs(env);
	const extra = anvilExtraArgs(env);

	const versionText = deps.anvilVersion();
	if (versionText === undefined) {
		throw new LocalupEthereumError(
			`DEV_NODE=anvil but no \`anvil\` was found on PATH. ${ANVIL_INSTALL_HINT}`,
		);
	}
	const version = parseAnvilVersion(versionText);
	if (!version) {
		throw new LocalupEthereumError(
			`cannot read anvil's version from \`anvil --version\` (${JSON.stringify(versionText.trim())}). ${ANVIL_INSTALL_HINT}`,
		);
	}
	if (!atLeast(version, ANVIL_MIN_VERSION)) {
		throw new LocalupEthereumError(
			`anvil ${version.join('.')} is too old: persistent mode needs anvil 1.10 or later (older ones can reload a state with another genesis, and do not dump on SIGHUP). ${ANVIL_INSTALL_HINT}`,
		);
	}

	const answering = await deps.rpcAnswers(args.port);
	if (answering !== undefined) {
		throw new LocalupEthereumError(
			`a JSON-RPC node already answers on port ${args.port} (chain id ${answering}); stop it first`,
		);
	}

	const stateFile = path.join(path.resolve(stateDir), ANVIL_STATE_FILE);
	const ownInterval = extra.some((a) =>
		STATE_INTERVAL_FLAGS.includes(flagName(a)),
	)
		? []
		: ['--state-interval', '1'];
	const notes = [
		deps.exists(stateFile)
			? `anvil ${version.join('.')} loads ${stateFile}; if it cannot load it (an anvil upgrade can change the format), run \`localup reset\``
			: `anvil ${version.join('.')} starts a new chain, its state in ${stateFile}`,
	];
	return {
		kind: 'anvil',
		argv: [
			'anvil',
			'--port',
			String(args.port),
			...chainIdArgs,
			'--state',
			stateFile,
			...ownInterval,
			...extra,
		],
		warnings: [],
		notes,
	};
}
