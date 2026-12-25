import {spawn, type ChildProcess} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {OWN_ACCOUNT, OWN_MNEMONIC, TEST_ACCOUNT, tempDir} from './helpers.js';

/**
 * A REAL anvil, 1.10 or later, behind the launcher: runs only when LOCALUP_ETHEREUM_ANVIL names
 * its binary (CI has none), e.g. the v1.10.1 release tarball's `anvil`. Linux and macOS: the
 * node pane's hangup is a SIGHUP to the whole process group.
 */
const ANVIL = process.env.LOCALUP_ETHEREUM_ANVIL;
const PORT = 8682;
const CLI = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	'..',
	'dist',
	'cli.js',
);
const CHAIN_ID = 313370000000777;

async function rpc(method: string, params: unknown[] = []): Promise<any> {
	const response = await fetch(`http://127.0.0.1:${PORT}`, {
		method: 'POST',
		headers: {'content-type': 'application/json'},
		body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
		signal: AbortSignal.timeout(2000),
	});
	const body = (await response.json()) as {result?: unknown; error?: unknown};
	if (body.error) throw new Error(JSON.stringify(body.error));
	return body.result;
}

async function waitForNode(): Promise<void> {
	for (let i = 0; i < 100; i++) {
		try {
			await rpc('eth_chainId');
			return;
		} catch {
			await new Promise((r) => setTimeout(r, 100));
		}
	}
	throw new Error(`no node on ${PORT}`);
}

function startPane(stateDir: string, mnemonic = ''): ChildProcess {
	const env = {
		...process.env,
		PATH: [path.dirname(ANVIL!), process.env.PATH ?? ''].join(path.delimiter),
		DEV_NODE: 'anvil',
		STATE_DIR: stateDir,
		DEV_CHAIN_ID: String(CHAIN_ID),
		ANVIL_ARGS: '--silent',
		MNEMONIC: mnemonic,
	};
	// detached: its own process group, as a zellij pane's command has.
	return spawn(
		process.execPath,
		[CLI, 'node', '--port', String(PORT), '--', 'false'],
		{
			env,
			detached: true,
			stdio: 'ignore',
		},
	);
}

function hangUp(pane: ChildProcess): Promise<number | null> {
	return new Promise((resolve) => {
		pane.once('exit', (code) => resolve(code));
		process.kill(-pane.pid!, 'SIGHUP');
	});
}

describe.skipIf(!ANVIL || process.platform === 'win32')(
	'a real anvil behind the launcher',
	() => {
		it('keeps the chain id, the genesis and a nonce across a pane hangup and restart', async () => {
			const stateDir = tempDir('le-anvil-');
			const stateFile = path.join(stateDir, 'anvil-state.json');

			const first = startPane(stateDir);
			try {
				await waitForNode();
				if (process.platform === 'linux') {
					// The launcher became anvil: same pid.
					expect(readFileSync(`/proc/${first.pid}/comm`, 'utf8').trim()).toBe(
						'anvil',
					);
				}
				expect(Number(await rpc('eth_chainId'))).toBe(CHAIN_ID);
				const [from, to] = (await rpc('eth_accounts')) as string[];
				await rpc('eth_sendTransaction', [{from, to, value: '0x1'}]);
				await rpc('evm_mine');
				const genesis = (
					(await rpc('eth_getBlockByNumber', ['0x0', false])) as {hash: string}
				).hash;
				const height = Number(await rpc('eth_blockNumber'));
				expect(
					Number(await rpc('eth_getTransactionCount', [from, 'latest'])),
				).toBe(1);

				expect(await hangUp(first)).toBe(0);
				expect(existsSync(stateFile)).toBe(true);

				const second = startPane(stateDir);
				try {
					await waitForNode();
					expect(Number(await rpc('eth_chainId'))).toBe(CHAIN_ID);
					expect(
						(
							(await rpc('eth_getBlockByNumber', ['0x0', false])) as {
								hash: string;
							}
						).hash,
					).toBe(genesis);
					expect(Number(await rpc('eth_blockNumber'))).toBeGreaterThanOrEqual(
						height,
					);
					expect(
						Number(await rpc('eth_getTransactionCount', [from, 'latest'])),
					).toBe(1);
				} finally {
					if (second.exitCode === null) await hangUp(second);
				}
			} finally {
				if (first.exitCode === null && first.signalCode === null)
					await hangUp(first).catch(() => {});
			}
		});

		it('funds the accounts of MNEMONIC, on a new chain and on one it already has', async () => {
			const stateDir = tempDir('le-anvil-');
			const TEN_THOUSAND = 10000n * 10n ** 18n;
			const balance = async (address: string) =>
				BigInt((await rpc('eth_getBalance', [address, 'latest'])) as string);
			const during = async (mnemonic: string, check: () => Promise<void>) => {
				const pane = startPane(stateDir, mnemonic);
				try {
					await waitForNode();
					await check();
				} finally {
					if (pane.exitCode === null) await hangUp(pane);
				}
			};
			const firstAccount = async () =>
				((await rpc('eth_accounts')) as string[])[0].toLowerCase();

			let genesis = '';
			const genesisHash = async () =>
				(
					(await rpc('eth_getBlockByNumber', ['0x0', false])) as {
						hash: string;
					}
				).hash;
			await during('', async () => {
				expect(await firstAccount()).toBe(TEST_ACCOUNT);
				expect(await balance(OWN_ACCOUNT)).toBe(0n);
				genesis = await genesisHash();
				await rpc('eth_sendTransaction', [
					{from: TEST_ACCOUNT, to: TEST_ACCOUNT, value: '0x1'},
				]);
			});
			await during(OWN_MNEMONIC, async () => {
				expect(await firstAccount()).toBe(OWN_ACCOUNT);
				expect(await balance(OWN_ACCOUNT)).toBe(TEN_THOUSAND);
				// The chain is kept, and the old accounts on it, though not to sign with.
				expect(await genesisHash()).toBe(genesis);
				expect(
					Number(
						await rpc('eth_getTransactionCount', [TEST_ACCOUNT, 'latest']),
					),
				).toBe(1);
				await expect(
					rpc('eth_sendTransaction', [
						{from: TEST_ACCOUNT, to: OWN_ACCOUNT, value: '0x1'},
					]),
				).rejects.toThrow(/No Signer/i);
			});
			const fresh = tempDir('le-anvil-');
			const pane = startPane(fresh, OWN_MNEMONIC);
			try {
				await waitForNode();
				expect(await firstAccount()).toBe(OWN_ACCOUNT);
				expect(await balance(OWN_ACCOUNT)).toBe(TEN_THOUSAND);
				expect(await balance(TEST_ACCOUNT)).toBe(0n);
			} finally {
				if (pane.exitCode === null) await hangUp(pane);
			}
		});
	},
);
