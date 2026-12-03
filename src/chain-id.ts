import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import {LocalupEthereumError, type Env} from './errors.js';

/**
 * The local dev chain id convention of rocketh (`freshLocalDevChainId`, ADR 0020): `31337`
 * followed by 10 digits of seconds since 2026-01-01 UTC. Copied rather than imported, so this
 * tool has no runtime dependency; `test/chain-id.test.ts` pins it to rocketh's own.
 */
export const LOCAL_DEV_CHAIN_ID_EPOCH_MS = Date.UTC(2026, 0, 1);
export const LOCAL_DEV_CHAIN_ID_RANGE_START = 313370000000000;
export const LOCAL_DEV_CHAIN_ID_RANGE_END = 313379999999999;
/** The ids a dev node declares without the range: hardhat and anvil (31337), ganache and geth dev (1337). */
export const DECLARED_LOCAL_DEV_CHAIN_IDS: readonly number[] = [31337, 1337];

export function isInLocalDevChainIdRange(id: number): boolean {
	return (
		Number.isSafeInteger(id) &&
		id >= LOCAL_DEV_CHAIN_ID_RANGE_START &&
		id <= LOCAL_DEV_CHAIN_ID_RANGE_END
	);
}

/** 31337, 1337, or an id of the convention range: the ids rocketh's `localDevChainId()` accepts. */
export function isLocalDevChainId(id: number): boolean {
	return (
		DECLARED_LOCAL_DEV_CHAIN_IDS.includes(id) || isInLocalDevChainIdRange(id)
	);
}

/** The id of the convention range for the instant `nowMs`; throws outside the range. */
export function freshLocalDevChainId(nowMs: number): number {
	if (!Number.isFinite(nowMs)) {
		throw new LocalupEthereumError(
			`the clock reading ${nowMs} is not a number of milliseconds`,
		);
	}
	const seconds = Math.floor((nowMs - LOCAL_DEV_CHAIN_ID_EPOCH_MS) / 1000);
	if (seconds < 0) {
		throw new LocalupEthereumError(
			`the clock reads before 2026-01-01T00:00:00Z, where the local dev chain id range starts; check the system clock`,
		);
	}
	const id = LOCAL_DEV_CHAIN_ID_RANGE_START + seconds;
	if (id > LOCAL_DEV_CHAIN_ID_RANGE_END) {
		throw new LocalupEthereumError(
			`the clock reads past the end of the local dev chain id range (${LOCAL_DEV_CHAIN_ID_RANGE_END})`,
		);
	}
	return id;
}

/**
 * The per-user registry of claimed ids: `$XDG_STATE_HOME/localup/chain-ids` (XDG only when
 * absolute, as the XDG spec says), else `~/.local/state/localup/chain-ids`; on Windows
 * `%LOCALAPPDATA%\localup\chain-ids`.
 */
export function registryDir(
	env: Env,
	platform: NodeJS.Platform,
	homedir: string,
): string {
	if (platform === 'win32') {
		const local = env.LOCALAPPDATA;
		const base =
			local && path.win32.isAbsolute(local)
				? local
				: path.win32.join(homedir, 'AppData', 'Local');
		return path.win32.join(base, 'localup', 'chain-ids');
	}
	const xdg = env.XDG_STATE_HOME;
	const base =
		xdg && path.posix.isAbsolute(xdg)
			? xdg
			: path.posix.join(homedir, '.local', 'state');
	return path.posix.join(base, 'localup', 'chain-ids');
}

/**
 * Drops the entries whose recorded directory no longer exists (a deleted generation or worktree),
 * so the registry needs no release hook. Only ids BELOW `belowId` are dropped (the claim passes
 * the id of the current second): the clock only moves forward, so a dropped id is never minted
 * again, while an entry of the current second or later (a clash pushed an id ahead) stays and
 * keeps that id from being handed out twice. An entry still empty (being written) or not an
 * absolute path is left alone. Returns the ids removed.
 */
export function pruneRegistry(dir: string, belowId: number): number[] {
	const removed: number[] = [];
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return removed;
	}
	for (const name of names) {
		if (!/^\d+$/.test(name) || Number(name) >= belowId) continue;
		const file = path.join(dir, name);
		let recorded: string;
		try {
			recorded = readFileSync(file, 'utf8').trim();
		} catch {
			continue;
		}
		if (recorded === '' || !path.isAbsolute(recorded)) continue;
		if (existsSync(recorded)) continue;
		rmSync(file, {force: true});
		removed.push(Number(name));
	}
	return removed;
}

/**
 * Claims the id of `nowMs` in the registry with an exclusive create, recording `stateDir` in the
 * entry; on a clash takes the next id (the next second), up to the range's end.
 */
export function claimChainId(options: {
	dir: string;
	stateDir: string;
	nowMs: number;
}): number {
	mkdirSync(options.dir, {recursive: true});
	for (
		let id = freshLocalDevChainId(options.nowMs);
		id <= LOCAL_DEV_CHAIN_ID_RANGE_END;
		id++
	) {
		try {
			writeFileSync(
				path.join(options.dir, String(id)),
				options.stateDir + '\n',
				{flag: 'wx'},
			);
			return id;
		} catch (e) {
			if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
		}
	}
	throw new LocalupEthereumError(
		`every id from the current second to the end of the local dev chain id range is claimed in ${options.dir}`,
	);
}

/**
 * `localup-ethereum chain-id`, localup's generation command: prunes the registry, claims a new id
 * for the generation in `STATE_DIR` and returns the line to print.
 */
export function chainIdCommand(options: {
	env: Env;
	platform: NodeJS.Platform;
	homedir: string;
	nowMs: number;
}): string {
	const stateDir = options.env.STATE_DIR;
	if (!stateDir) {
		throw new LocalupEthereumError(
			'STATE_DIR is not set: `chain-id` is the generation command of localup (dev/localup.json), which gives it the new generation directory',
		);
	}
	const dir = registryDir(options.env, options.platform, options.homedir);
	pruneRegistry(dir, freshLocalDevChainId(options.nowMs));
	const id = claimChainId({
		dir,
		stateDir: path.resolve(stateDir),
		nowMs: options.nowMs,
	});
	return `DEV_CHAIN_ID=${id}`;
}
