# localup-ethereum

## 0.2.0

### Minor Changes

- 6597873: `DEV_NODE=webevm` runs the dev node on `webevm-node` (npm's `@webevm/node`), a local node that needs neither Hardhat nor Foundry. Its extra options are `WEBEVM_NODE_ARGS`.

## 0.1.0

### Minor Changes

- f1f4d22: First release: `localup-ethereum chain-id`, localup's generation command (a local dev chain id per generation, `31337` followed by the seconds since 2026-01-01 UTC, claimed in a per-user registry that prunes its own stale entries), and `localup-ethereum node --port <port> -- <fallback...>`, the dev node launcher (the fallback command, or with `DEV_NODE=anvil` a persistent anvil 1.10 or later with its state in `STATE_DIR`, refusing what would take it off its port, id or generation). On Linux and macOS the launcher replaces itself with the node.
