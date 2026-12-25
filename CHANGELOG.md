# localup-ethereum

## 0.3.0

### Minor Changes

- 6fba791: `MNEMONIC`, when set and not empty, chooses the funded accounts of the local node with `DEV_NODE=webevm` and `DEV_NODE=anvil`, as it does for hardhat in the templates. The launcher passes it as one argument, which `WEBEVM_NODE_ARGS` and `ANVIL_ARGS` cannot do, and does not print it.

  **If you already set `MNEMONIC`, for deploying say, webevm-node and anvil now fund other accounts than before**, so what signs on the local chain has to use them too (`MNEMONIC_localhost` and the faucet's key in the templates), and the mnemonic is visible in the machine's process list while they run (anvil prints it too). Keep a mnemonic that holds anything real in `MNEMONIC_<network>` instead, which the launcher does not read. A persistent anvil keeps its chain when the mnemonic changes. With one of these two nodes, the launcher now refuses `MNEMONIC=SECRET` and `MNEMONIC=SECRET:<name>` (not a mnemonic: only `MNEMONIC_<network>` can name a keystore entry that way), a mnemonic in `WEBEVM_NODE_ARGS` or `ANVIL_ARGS` (it never worked there), and `MNEMONIC` beside `--mnemonic-random` or `--mnemonic-seed-unsafe` in `ANVIL_ARGS`. Hardhat, or any other fallback command, runs as before.

## 0.2.0

### Minor Changes

- 6597873: `DEV_NODE=webevm` runs the dev node on `webevm-node` (npm's `@webevm/node`), a local node that needs neither Hardhat nor Foundry. Its extra options are `WEBEVM_NODE_ARGS`.

## 0.1.0

### Minor Changes

- f1f4d22: First release: `localup-ethereum chain-id`, localup's generation command (a local dev chain id per generation, `31337` followed by the seconds since 2026-01-01 UTC, claimed in a per-user registry that prunes its own stale entries), and `localup-ethereum node --port <port> -- <fallback...>`, the dev node launcher (the fallback command, or with `DEV_NODE=anvil` a persistent anvil 1.10 or later with its state in `STATE_DIR`, refusing what would take it off its port, id or generation). On Linux and macOS the launcher replaces itself with the node.
