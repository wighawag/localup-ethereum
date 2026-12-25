import {spawn} from 'node:child_process';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {describe, expect, it} from 'vitest';
import {OWN_ACCOUNT, OWN_MNEMONIC, TEST_ACCOUNT} from './helpers.js';

/**
 * A REAL webevm-node behind the launcher: runs only when LOCALUP_ETHEREUM_WEBEVM_NODE names it
 * (npm's `@webevm/node`, `node_modules/.bin/webevm-node`).
 */
const WEBEVM_NODE = process.env.LOCALUP_ETHEREUM_WEBEVM_NODE;
const PORT = 8683;
const CLI = path.join(
	path.dirname(fileURLToPath(import.meta.url)),
	'..',
	'dist',
	'cli.js',
);

async function rpc(method: string, params: unknown[] = []): Promise<any> {
	const response = await fetch(`http://127.0.0.1:${PORT}`, {
		method: 'POST',
		headers: {'content-type': 'application/json'},
		body: JSON.stringify({jsonrpc: '2.0', id: 1, method, params}),
		signal: AbortSignal.timeout(2000),
	});
	return ((await response.json()) as {result?: unknown}).result;
}

describe.skipIf(!WEBEVM_NODE || process.platform === 'win32')(
	'a real webevm-node behind the launcher',
	() => {
		it.each([
			['', TEST_ACCOUNT, OWN_ACCOUNT],
			[OWN_MNEMONIC, OWN_ACCOUNT, TEST_ACCOUNT],
		])(
			'with MNEMONIC=%j, funds the accounts it should',
			async (MNEMONIC, funded, other) => {
				const pane = spawn(
					process.execPath,
					[CLI, 'node', '--port', String(PORT), '--', 'false'],
					{
						env: {
							...process.env,
							PATH: [path.dirname(WEBEVM_NODE!), process.env.PATH ?? ''].join(
								path.delimiter,
							),
							DEV_NODE: 'webevm',
							DEV_CHAIN_ID: '',
							WEBEVM_NODE_ARGS: '',
							MNEMONIC,
						},
						detached: true,
						stdio: 'ignore',
					},
				);
				const exited = new Promise((resolve) => pane.once('exit', resolve));
				try {
					let accounts: string[] | undefined;
					for (let i = 0; i < 100 && !accounts; i++) {
						accounts = await rpc('eth_accounts').catch(() => undefined);
						if (!accounts) await new Promise((r) => setTimeout(r, 100));
					}
					expect(accounts?.[0].toLowerCase()).toBe(funded);
					expect(BigInt(await rpc('eth_getBalance', [funded, 'latest']))).toBe(
						10000n * 10n ** 18n,
					);
					expect(BigInt(await rpc('eth_getBalance', [other, 'latest']))).toBe(
						0n,
					);
				} finally {
					if (pane.exitCode === null && pane.signalCode === null)
						process.kill(-pane.pid!, 'SIGHUP');
					await exited;
				}
			},
		);
	},
);
