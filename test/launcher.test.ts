import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {
	ANVIL_STATE_FILE,
	type LauncherDeps,
	parseAnvilVersion,
	parseNodeArgs,
	planNode,
} from '../src/launcher.js';
import {OWN_MNEMONIC} from './helpers.js';

const FALLBACK = ['hardhat', '--network', 'local', 'node'];
const STATE_DIR = path.resolve('/tmp/checkout/.localup/state/20261203T153007Z');
const STATE_FILE = path.join(STATE_DIR, ANVIL_STATE_FILE);

function deps(
	overrides: Partial<LauncherDeps> & {env?: LauncherDeps['env']} = {},
): LauncherDeps {
	return {
		env: {},
		anvilVersion: () => 'anvil Version: 1.10.1\nCommit SHA: 7c15a1d\n',
		rpcAnswers: async () => undefined,
		exists: () => false,
		nowMs: () => Date.UTC(2026, 0, 2),
		...overrides,
	};
}

const ANVIL = {DEV_NODE: 'anvil', STATE_DIR};

describe('node arguments', () => {
	it('reads --port and the fallback command after --', () => {
		expect(parseNodeArgs(['--port', '8546', '--', ...FALLBACK])).toEqual({
			port: 8546,
			fallback: FALLBACK,
		});
	});
	it('takes the last --port, in both forms', () => {
		expect(
			parseNodeArgs(['--port', '8546', '--port=9000', '--', 'x']).port,
		).toBe(9000);
		expect(
			parseNodeArgs(['--port=9000', '--port', '31962', '--', 'x']).port,
		).toBe(31962);
	});
	it.each([
		[['--', 'x'], /--port is required/],
		[['--port', '0', '--', 'x'], /not a port/],
		[['--port', '65536', '--', 'x'], /not a port/],
		[['--port', '85a', '--', 'x'], /not a port/],
		[['--port'], /--port needs a value/],
		[['--port', '8546'], /a fallback command after --/],
		[['--port', '8546', '--'], /a fallback command after --/],
		[['--port', '8546', '--verbose', '--', 'x'], /unknown option --verbose/],
	])('refuses %j', (args, error) => {
		expect(() => parseNodeArgs(args as string[])).toThrow(error);
	});
});

describe('DEV_NODE=webevm: webevm-node', () => {
	const plan = (env: LauncherDeps['env']) =>
		planNode(
			{port: 8546, fallback: FALLBACK},
			deps({env: {DEV_NODE: 'webevm', ...env}}),
		);

	it('runs webevm-node on the port, with the declared chain id and the extra arguments', async () => {
		expect(await plan({})).toEqual({
			kind: 'webevm',
			argv: ['webevm-node', '--port', '8546'],
			warnings: [],
			notes: [],
			installHint: expect.stringContaining('@webevm/node'),
		});
		const {argv} = await plan({
			DEV_CHAIN_ID: '313370000000001',
			WEBEVM_NODE_ARGS: ' --block-time 3  --accounts=5 ',
		});
		expect(argv.slice(3)).toEqual([
			'--chain-id',
			'313370000000001',
			'--block-time',
			'3',
			'--accounts=5',
		]);
	});

	it('mints an id for DEV_CHAIN_ID=fresh, and warns when localup manages it', async () => {
		const alone = await plan({DEV_CHAIN_ID: 'fresh'});
		expect(alone.argv.slice(3)).toEqual(['--chain-id', '313370000086400']);
		expect(alone.warnings).toEqual([]);
		const managed = await plan({DEV_CHAIN_ID: 'fresh', STATE_DIR});
		expect(managed.warnings.join('\n')).toMatch(/DEV_CHAIN_ID=fresh.*localup/s);
	});

	it("refuses another chain's id, and the arguments it owns", async () => {
		await expect(plan({DEV_CHAIN_ID: '1'})).rejects.toThrow(
			/not a local dev chain id/,
		);
		for (const args of ['--port 1', '-p1', '--chain-id=1', '-c 1'])
			await expect(plan({WEBEVM_NODE_ARGS: args})).rejects.toThrow(
				/WEBEVM_NODE_ARGS sets -{1,2}[pc]/,
			);
	});
});

describe('MNEMONIC: the accounts of the local node', () => {
	const plan = (env: LauncherDeps['env']) =>
		planNode({port: 8546, fallback: FALLBACK}, deps({env}));
	const WEBEVM = {DEV_NODE: 'webevm'};
	const NODES = [
		['webevm', WEBEVM, 'WEBEVM_NODE_ARGS'],
		['anvil', ANVIL, 'ANVIL_ARGS'],
	] as const;

	describe.each(NODES)('%s', (_, node, argsName) => {
		it('gets it as one argument, before the extra ones, and a note that does not hold it', async () => {
			const extra = {[argsName]: '--block-time 3'};
			const without = await plan({...node, ...extra});
			const result = await plan({
				...node,
				...extra,
				MNEMONIC: ` ${OWN_MNEMONIC}\n`,
			});
			expect(result.argv).toEqual([
				...without.argv.slice(0, -2),
				`--mnemonic=${OWN_MNEMONIC}`,
				'--block-time',
				'3',
			]);
			expect(result.notes).toEqual([
				...without.notes,
				'the funded accounts are those of MNEMONIC',
			]);
			expect(result.warnings).toEqual([]);
		});

		it.each(['', '  '])('is unchanged for MNEMONIC=%j', async (MNEMONIC) => {
			expect(await plan({...node, MNEMONIC})).toEqual(await plan(node));
		});

		it.each(['SECRET', 'SECRET:somename', ' SECRET '])(
			'is not started on the keystore entry %j',
			async (MNEMONIC) => {
				const error = await plan({...node, MNEMONIC}).catch((e) => e);
				expect(error.message).toMatch(/MNEMONIC is SECRET.*keystore/);
				expect(error.message).not.toContain('somename');
			},
		);

		it.each(['--mnemonic legal winner', '--mnemonic=legal', '-m legal'])(
			`refuses %j in ${argsName}, naming MNEMONIC and not the words`,
			async (args) => {
				for (const MNEMONIC of [undefined, OWN_MNEMONIC]) {
					const error = await plan({
						...node,
						MNEMONIC,
						[argsName]: args,
					}).catch((e) => e);
					expect(error.message).toMatch(
						new RegExp(`${argsName} sets -.*from MNEMONIC`),
					);
					expect(error.message).not.toMatch(/legal|winner/);
				}
			},
		);
	});

	it.each(['--mnemonic-random', '--mnemonic-seed-unsafe=3'])(
		'lets %s in ANVIL_ARGS choose the accounts, but not beside MNEMONIC',
		async (args) => {
			const alone = await plan({...ANVIL, ANVIL_ARGS: args});
			expect(alone.argv.at(-1)).toBe(args);
			const error = await plan({
				...ANVIL,
				ANVIL_ARGS: args,
				MNEMONIC: OWN_MNEMONIC,
			}).catch((e) => e);
			expect(error.message).toMatch(
				/MNEMONIC is set and ANVIL_ARGS sets --mnemonic-/,
			);
			expect(error.message).not.toMatch(/legal|winner/);
		},
	);

	it.each([OWN_MNEMONIC, 'SECRET'])(
		'is left to the fallback command, which reads it itself (%s)',
		async (MNEMONIC) => {
			expect(await plan({MNEMONIC})).toEqual({
				kind: 'fallback',
				argv: [...FALLBACK, '--port', '8546'],
				warnings: [],
				notes: [],
			});
		},
	);
});

describe('the default branch: the fallback command', () => {
	it.each([[{}], [{DEV_NODE: ''}], [{DEV_NODE: 'hardhat'}]])(
		'runs the fallback with --port for %j',
		async (env) => {
			const plan = await planNode(
				{port: 8546, fallback: FALLBACK},
				deps({env}),
			);
			expect(plan).toEqual({
				kind: 'fallback',
				argv: [...FALLBACK, '--port', '8546'],
				warnings: [],
				notes: [],
			});
		},
	);

	it('warns when DEV_CHAIN_ID=fresh while localup manages the id (STATE_DIR set)', async () => {
		const plan = await planNode(
			{port: 8546, fallback: FALLBACK},
			deps({env: {DEV_CHAIN_ID: 'fresh', STATE_DIR}}),
		);
		expect(plan.warnings.join('\n')).toMatch(/DEV_CHAIN_ID=fresh.*localup/s);
		const plain = await planNode(
			{port: 8546, fallback: FALLBACK},
			deps({env: {DEV_CHAIN_ID: 'fresh'}}),
		);
		expect(plain.warnings).toEqual([]);
	});

	it('does not look for anvil or probe the port', async () => {
		let asked = false;
		await planNode(
			{port: 8546, fallback: FALLBACK},
			deps({
				anvilVersion: () => {
					asked = true;
					return undefined;
				},
				rpcAnswers: async () => {
					asked = true;
					return '0x7a69';
				},
			}),
		);
		expect(asked).toBe(false);
	});

	it('refuses an unknown DEV_NODE', async () => {
		await expect(
			planNode(
				{port: 8546, fallback: FALLBACK},
				deps({env: {DEV_NODE: 'geth'}}),
			),
		).rejects.toThrow(/DEV_NODE=geth/);
	});
});

describe('the anvil branch', () => {
	it('runs anvil on the port with its state in STATE_DIR, every second', async () => {
		const plan = await planNode(
			{port: 31962, fallback: FALLBACK},
			deps({env: ANVIL}),
		);
		expect(plan.kind).toBe('anvil');
		expect(plan.argv).toEqual([
			'anvil',
			'--port',
			'31962',
			'--state',
			STATE_FILE,
			'--state-interval',
			'1',
		]);
	});

	it('passes DEV_CHAIN_ID and ANVIL_ARGS', async () => {
		const plan = await planNode(
			{port: 31962, fallback: FALLBACK},
			deps({
				env: {
					...ANVIL,
					DEV_CHAIN_ID: '313370029085407',
					ANVIL_ARGS: '  --block-time 3   --silent ',
				},
			}),
		);
		expect(plan.argv).toEqual([
			'anvil',
			'--port',
			'31962',
			'--chain-id',
			'313370029085407',
			'--state',
			STATE_FILE,
			'--state-interval',
			'1',
			'--block-time',
			'3',
			'--silent',
		]);
	});

	it.each(['31337', '1337'])('passes the declared dev id %s', async (id) => {
		const plan = await planNode(
			{port: 1, fallback: FALLBACK},
			deps({env: {...ANVIL, DEV_CHAIN_ID: id}}),
		);
		expect(plan.argv.slice(3, 5)).toEqual(['--chain-id', id]);
	});

	it.each([['--state-interval 5'], ['--state-interval=5'], ['-s 5'], ['-s5']])(
		'lets %s in ANVIL_ARGS replace its own --state-interval',
		async (args) => {
			const plan = await planNode(
				{port: 31962, fallback: FALLBACK},
				deps({env: {...ANVIL, ANVIL_ARGS: args}}),
			);
			expect(plan.argv).toEqual([
				'anvil',
				'--port',
				'31962',
				'--state',
				STATE_FILE,
				...args.split(' '),
			]);
		},
	);

	it.each([
		'--port 9',
		'-p 9',
		'-p9',
		'--port=9',
		'--chain-id 5',
		'--chain-id=5',
		'--state x',
		'--load-state x',
		'--dump-state x',
	])('refuses %s in ANVIL_ARGS', async (args) => {
		await expect(
			planNode(
				{port: 1, fallback: FALLBACK},
				deps({env: {...ANVIL, ANVIL_ARGS: args}}),
			),
		).rejects.toThrow(/ANVIL_ARGS/);
	});

	it('refuses without STATE_DIR', async () => {
		await expect(
			planNode({port: 1, fallback: FALLBACK}, deps({env: {DEV_NODE: 'anvil'}})),
		).rejects.toThrow(/STATE_DIR/);
	});

	it('refuses DEV_CHAIN_ID=fresh', async () => {
		await expect(
			planNode(
				{port: 1, fallback: FALLBACK},
				deps({env: {...ANVIL, DEV_CHAIN_ID: 'fresh'}}),
			),
		).rejects.toThrow(/DEV_CHAIN_ID=fresh/);
	});

	it.each(['1', '10', '313369999999999', 'abc', '-5', '3.5'])(
		'refuses DEV_CHAIN_ID=%s',
		async (id) => {
			await expect(
				planNode(
					{port: 1, fallback: FALLBACK},
					deps({env: {...ANVIL, DEV_CHAIN_ID: id}}),
				),
			).rejects.toThrow(/DEV_CHAIN_ID/);
		},
	);

	it('refuses when anvil is not found, naming foundryup', async () => {
		await expect(
			planNode(
				{port: 1, fallback: FALLBACK},
				deps({env: ANVIL, anvilVersion: () => undefined}),
			),
		).rejects.toThrow(/no `anvil`.*foundryup/s);
	});

	it.each([
		'anvil Version: 1.7.1-dev\n',
		'anvil 1.9.9-stable (abc 2026-08-01)\n',
		'anvil 0.3.0 (abc)\n',
	])('refuses %j (below 1.10)', async (version) => {
		await expect(
			planNode(
				{port: 1, fallback: FALLBACK},
				deps({env: ANVIL, anvilVersion: () => version}),
			),
		).rejects.toThrow(/1\.10 or later.*foundryup/s);
	});

	it('refuses an anvil version it cannot read', async () => {
		await expect(
			planNode(
				{port: 1, fallback: FALLBACK},
				deps({env: ANVIL, anvilVersion: () => 'something\n'}),
			),
		).rejects.toThrow(/cannot read/);
	});

	it('refuses when a JSON-RPC node already answers on the port', async () => {
		await expect(
			planNode(
				{port: 31962, fallback: FALLBACK},
				deps({env: ANVIL, rpcAnswers: async () => '0x7a69'}),
			),
		).rejects.toThrow(/already answers.*31962.*0x7a69/s);
	});

	it('names the state file it will load, with the reset remedy, when it exists', async () => {
		const fresh = await planNode(
			{port: 1, fallback: FALLBACK},
			deps({env: ANVIL}),
		);
		expect(fresh.warnings).toEqual([]);
		expect(fresh.notes.join('\n')).toMatch(/new chain/);
		const reuse = await planNode(
			{port: 1, fallback: FALLBACK},
			deps({env: ANVIL, exists: (p) => p === STATE_FILE}),
		);
		expect(reuse.notes.join('\n')).toMatch(/localup reset/);
	});
});

describe('anvil --version', () => {
	it.each([
		['anvil Version: 1.10.1\nCommit SHA: 7c15a1d\n', [1, 10, 1]],
		['anvil 1.10.0-stable (abc 2026-11-01)\n', [1, 10, 0]],
		['anvil Version: 1.7.1-dev\n', [1, 7, 1]],
		['anvil 2.0.0-nightly\n', [2, 0, 0]],
		['nothing here', undefined],
	])('reads %j', (text, version) => {
		expect(parseAnvilVersion(text)).toEqual(version);
	});
});
