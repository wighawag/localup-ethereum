#!/usr/bin/env node
import {existsSync} from 'node:fs';
import {homedir} from 'node:os';
import {chainIdCommand} from './chain-id.js';
import {LocalupEthereumError} from './errors.js';
import {anvilVersion, handOver, rpcAnswers, which} from './exec.js';
import {NODE_USAGE, parseNodeArgs, planNode} from './launcher.js';

const USAGE = `usage: localup-ethereum <command>

  chain-id                                the generation command of localup (dev/localup.json):
                                          claims a new local dev chain id for STATE_DIR in the
                                          per-user registry and prints DEV_CHAIN_ID=<id>
  node --port <port> -- <fallback...>     the dev node launcher: runs <fallback...> --port <port>
                                          (hardhat), with DEV_NODE=webevm webevm-node (npm's
                                          @webevm/node), or with DEV_NODE=anvil a persistent anvil
                                          (1.10 or later) with its state in STATE_DIR`;

async function main(argv: string[]): Promise<number> {
	const [command, ...rest] = argv;
	switch (command) {
		case 'chain-id': {
			if (rest.length > 0)
				throw new LocalupEthereumError(
					`chain-id takes no arguments\n\n${USAGE}`,
				);
			const line = chainIdCommand({
				env: process.env,
				platform: process.platform,
				homedir: homedir(),
				nowMs: Date.now(),
			});
			process.stdout.write(line + '\n');
			return 0;
		}
		case 'node': {
			if (rest[0] === '--help' || rest[0] === '-h') {
				process.stdout.write(NODE_USAGE + '\n');
				return 0;
			}
			const args = parseNodeArgs(rest);
			const env = process.env;
			const plan = await planNode(args, {
				env,
				anvilVersion: () => anvilVersion(env),
				rpcAnswers,
				exists: existsSync,
				nowMs: Date.now,
			});
			for (const w of plan.warnings)
				process.stderr.write(`localup-ethereum: warning: ${w}\n`);
			for (const n of plan.notes)
				process.stderr.write(`localup-ethereum: ${n}\n`);
			if (plan.installHint && !which(plan.argv[0], env))
				throw new LocalupEthereumError(
					`command not found: ${plan.argv[0]}. ${plan.installHint}`,
				);
			return handOver(plan.argv, env);
		}
		case '--help':
		case '-h':
		case 'help':
			process.stdout.write(USAGE + '\n');
			return 0;
		case undefined:
			process.stderr.write(USAGE + '\n');
			return 1;
		default:
			throw new LocalupEthereumError(`unknown command ${command}\n\n${USAGE}`);
	}
}

main(process.argv.slice(2)).then(
	(code) => {
		process.exitCode = code;
	},
	(e) => {
		if (e instanceof LocalupEthereumError) {
			process.stderr.write(`localup-ethereum: ${e.message}\n`);
		} else {
			process.stderr.write(`localup-ethereum: ${(e as Error).stack ?? e}\n`);
		}
		process.exitCode = 1;
	},
);
