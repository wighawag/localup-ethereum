# localup-ethereum: notes for agents

`localup-ethereum` is the Ethereum preset of [localup](https://github.com/wighawag/localup): one bin with two commands, `chain-id` (localup's generation command: a dev chain id per generation, claimed in a per-user registry) and `node` (the dev node launcher: the fallback command, hardhat in the templates, `webevm-node` with `DEV_NODE=webevm`, or a persistent anvil with `DEV_NODE=anvil`). Its specification is "The Ethereum preset: `localup-ethereum`" in Part 2 of jolly-roger's `work/specs/proposed/local-dev-environment.md` (branch `work`), decisions 2, 12, 15 to 17, and the decisions of step LD11 in jolly-roger's `docs/plans/local-dev.md` (same branch).

## Rules

- **No runtime dependencies**, and no dependency on localup. Node built-ins only. The chain id rule is copied from rocketh and pinned to it by `test/chain-id.test.ts` (rocketh is a devDependency for that test only).
- **Windows-safe.** Never spawn through a shell; never use POSIX-only calls outside a platform check. Commands go through `src/exec.ts` (`resolveCommand`, copied from localup), which turns an npm/pnpm `.cmd` shim into `node <entry>`. Build paths with `node:path`.
- **The launcher leaves nothing behind.** On Linux and macOS it replaces itself with the node (`handOver`, `process.execve`); elsewhere it runs it as a child with the signal rules of `runAsChild`. Keep it that way: no work after the node starts.
- **`MNEMONIC` is never printed**: not in a note, a warning or an error, whole or in part.
- **Tests never bind ports outside 8680 to 8689.** The real-anvil test (`test/anvil.test.ts`) runs only when `LOCALUP_ETHEREUM_ANVIL` names an anvil 1.10 or later, and the real webevm-node test (`test/webevm.test.ts`) only when `LOCALUP_ETHEREUM_WEBEVM_NODE` names a `webevm-node`.

## Checks

```
pnpm install
pnpm format:check
pnpm typecheck
pnpm test        # builds dist/ first: the CLI tests run dist/cli.js
LOCALUP_ETHEREUM_ANVIL=/path/to/anvil pnpm test   # plus the real anvil
LOCALUP_ETHEREUM_WEBEVM_NODE=/path/to/node_modules/.bin/webevm-node pnpm test   # plus the real webevm-node
```

## Releases

Changesets: add a `.changeset/*.md` with the change; `release.yml` opens the Version PR on `main` and publishes on its merge (npm trusted publishing). Publishing and pushing need the maintainer's explicit go.
