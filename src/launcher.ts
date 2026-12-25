import path from 'node:path';
import {freshLocalDevChainId, isLocalDevChainId} from './chain-id.js';
import {LocalupEthereumError, type Env} from './errors.js';

/** anvil's state file inside a generation: `dev/localup.json`'s `reuseIfExists` names it too. */
export const ANVIL_STATE_FILE = 'anvil-state.json';

/** The oldest anvil that keeps its genesis across `--state` reloads and dumps on SIGHUP. */
export const ANVIL_MIN_VERSION: readonly [number, number, number] = [1, 10, 0];

export const ANVIL_INSTALL_HINT =
	"Install Foundry 1.10 or later with foundryup (https://getfoundry.sh: `curl -L https://foundry.paradigm.xyz | bash`, then `foundryup`). npm's @foundry-rs/anvil stopped at 1.7.1, and a distribution package may be older too (nixpkgs had 1.7.1 in December 2026).";

export const WEBEVM_INSTALL_HINT =
	'Add `@webevm/node` as a devDependency of the package that runs the launcher (`pnpm add -D @webevm/node`).';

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
	/** Default: the clock. */
	nowMs?: () => number;
};

export type NodePlan = {
	kind: 'fallback' | 'webevm' | 'anvil';
	/** argv of the node to run, resolved on PATH. */
	argv: string[];
	/** Printed to stderr before the node starts. */
	warnings: string[];
	notes: string[];
	/** What to do when the command is not found. */
	installHint?: string;
};

/** Flags of ANVIL_ARGS that would take the node off its allocated port, chain id or generation. */
const REFUSED_ANVIL_FLAGS = [
	'--port',
	'-p',
	'--chain-id',
	'--state',
	'--load-state',
	'--dump-state',
	'--mnemonic',
	'-m',
];
/** The same of WEBEVM_NODE_ARGS. */
const OWNED_WEBEVM_FLAGS = [
	'--port',
	'-p',
	'--chain-id',
	'-c',
	'--mnemonic',
	'-m',
];
/** anvil's other ways to choose its accounts: fine alone, contradictory beside MNEMONIC. */
const ANVIL_ACCOUNT_SOURCE_FLAGS = [
	'--mnemonic-random',
	'--mnemonic-seed-unsafe',
];
const STATE_INTERVAL_FLAGS = ['--state-interval', '-s'];

/** The flag an argument sets: `--x=v` and `--x` give `--x`; `-p8545` gives `-p`, as clap reads it. */
function flagName(arg: string): string {
	if (/^-[A-Za-z]./.test(arg)) return arg.slice(0, 2);
	const eq = arg.indexOf('=');
	return arg.startsWith('--') && eq > 0 ? arg.slice(0, eq) : arg;
}

/** The extra arguments in the variable `name`, split on whitespace, checked against the launcher's own. */
function extraArgs(
	env: Env,
	name: string,
	owned: readonly string[],
	owner: string,
): string[] {
	const extra = (env[name] ?? '').split(/\s+/).filter(Boolean);
	for (const arg of extra) {
		if (owned.includes(flagName(arg))) {
			throw new LocalupEthereumError(
				`${name} sets ${flagName(arg)}, which the launcher owns (${owner}); remove it from ${name}`,
			);
		}
	}
	return extra;
}

export const anvilExtraArgs = (env: Env): string[] =>
	extraArgs(
		env,
		'ANVIL_ARGS',
		REFUSED_ANVIL_FLAGS,
		'the port from --port, the chain id from DEV_CHAIN_ID, the state in STATE_DIR, the mnemonic from MNEMONIC',
	);

/**
 * `MNEMONIC` as one argument, which *_ARGS cannot carry since they are split on whitespace. The
 * nodes take a mnemonic no other way than as an argument. Nothing here may print its value.
 */
function mnemonicArgs(env: Env): string[] {
	const mnemonic = env.MNEMONIC?.trim() ?? '';
	if (mnemonic === '') return [];
	if (mnemonic === 'SECRET' || mnemonic.startsWith('SECRET:')) {
		throw new LocalupEthereumError(
			'MNEMONIC is SECRET or SECRET:<name>, which stands for a keystore entry, not a mnemonic, and the local node cannot read the keystore; set MNEMONIC to a mnemonic for development, or leave it empty for the default accounts (MNEMONIC_<network>=SECRET keeps the keystore for a network you deploy to)',
		);
	}
	return [`--mnemonic=${mnemonic}`];
}

/** Said when the accounts are not the default ones: MNEMONIC may have been set for deploying. */
const MNEMONIC_NOTE = 'the funded accounts are those of MNEMONIC';

/** The id `DEV_CHAIN_ID` names, checked. `fresh`, or nothing, is the caller's to read. */
function declaredChainId(raw: string): number {
	const id = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
	if (!Number.isSafeInteger(id) || !isLocalDevChainId(id)) {
		throw new LocalupEthereumError(
			`DEV_CHAIN_ID=${raw} is not a local dev chain id (31337, 1337, or 313370000000000 to 313379999999999)`,
		);
	}
	return id;
}

function anvilChainIdArgs(env: Env): string[] {
	const raw = env.DEV_CHAIN_ID?.trim() ?? '';
	if (raw === '') return [];
	if (raw === 'fresh') {
		throw new LocalupEthereumError(
			"DEV_CHAIN_ID=fresh with DEV_NODE=anvil: a persistent anvil keeps its generation's chain id (localup sets DEV_CHAIN_ID in .localup/env); remove the `fresh` (most likely from a .env.local, which ranks above .localup/env)",
		);
	}
	return ['--chain-id', String(declaredChainId(raw))];
}

/** For a node that is a new chain at each start: hardhat, webevm. */
function freshIdWarnings(env: Env): string[] {
	return env.DEV_CHAIN_ID?.trim() === 'fresh' && env.STATE_DIR
		? [
				"DEV_CHAIN_ID=fresh while localup manages the chain id (STATE_DIR is set): the `fresh` (most likely from a .env.local, which ranks above .localup/env) overrides the generation's id; remove it",
			]
		: [];
}

/** `webevm-node` (npm's `@webevm/node`), found on PATH as the fallback command is. */
function planWebevm(
	args: NodeArgs,
	{env, nowMs = Date.now}: LauncherDeps,
): NodePlan {
	const raw = env.DEV_CHAIN_ID?.trim() ?? '';
	const id =
		raw === ''
			? undefined
			: raw === 'fresh'
				? freshLocalDevChainId(nowMs())
				: declaredChainId(raw);
	const mnemonic = mnemonicArgs(env);
	return {
		kind: 'webevm',
		argv: [
			'webevm-node',
			'--port',
			String(args.port),
			...(id === undefined ? [] : ['--chain-id', String(id)]),
			...mnemonic,
			...extraArgs(
				env,
				'WEBEVM_NODE_ARGS',
				OWNED_WEBEVM_FLAGS,
				'the port from --port, the chain id from DEV_CHAIN_ID, the mnemonic from MNEMONIC',
			),
		],
		warnings: freshIdWarnings(env),
		notes: mnemonic.length > 0 ? [MNEMONIC_NOTE] : [],
		installHint: WEBEVM_INSTALL_HINT,
	};
}

/** What `localup-ethereum node` runs, or why it refuses. */
export async function planNode(
	args: NodeArgs,
	deps: LauncherDeps,
): Promise<NodePlan> {
	const {env} = deps;
	const devNode = env.DEV_NODE?.trim() ?? '';
	if (devNode === '' || devNode === 'hardhat') {
		return {
			kind: 'fallback',
			argv: [...args.fallback, '--port', String(args.port)],
			warnings: freshIdWarnings(env),
			notes: [],
		};
	}
	if (devNode === 'webevm') return planWebevm(args, deps);
	if (devNode !== 'anvil') {
		throw new LocalupEthereumError(
			`DEV_NODE=${devNode} is not a node this launcher knows (unset, hardhat, webevm or anvil)`,
		);
	}

	const stateDir = env.STATE_DIR;
	if (!stateDir) {
		throw new LocalupEthereumError(
			'DEV_NODE=anvil needs STATE_DIR (the generation directory anvil keeps its state in): start the stack with `localup start --persistent`',
		);
	}
	const chainIdArgs = anvilChainIdArgs(env);
	const mnemonic = mnemonicArgs(env);
	const extra = anvilExtraArgs(env);
	const otherSource = extra
		.map(flagName)
		.find((flag) => ANVIL_ACCOUNT_SOURCE_FLAGS.includes(flag));
	if (mnemonic.length > 0 && otherSource) {
		throw new LocalupEthereumError(
			`MNEMONIC is set and ANVIL_ARGS sets ${otherSource}: both choose the funded accounts; remove ${otherSource} from ANVIL_ARGS, or leave MNEMONIC empty`,
		);
	}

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
		...(mnemonic.length > 0 ? [MNEMONIC_NOTE] : []),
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
			...mnemonic,
			...extra,
		],
		warnings: [],
		notes,
	};
}
