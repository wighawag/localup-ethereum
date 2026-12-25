---
'localup-ethereum': minor
---

`MNEMONIC`, when set and not empty, chooses the funded accounts of the local node with `DEV_NODE=webevm` and `DEV_NODE=anvil`, as it does for hardhat in the templates. The launcher passes it as one argument, which `WEBEVM_NODE_ARGS` and `ANVIL_ARGS` cannot do, and does not print it.

**If you already set `MNEMONIC`, for deploying say, webevm-node and anvil now fund other accounts than before**, so what signs on the local chain has to use them too (`MNEMONIC_localhost` and the faucet's key in the templates), and the mnemonic is visible in the machine's process list while they run (anvil prints it too). Keep a mnemonic that holds anything real in `MNEMONIC_<network>` instead, which the launcher does not read. A persistent anvil keeps its chain when the mnemonic changes. With one of these two nodes, the launcher now refuses `MNEMONIC=SECRET` and `MNEMONIC=SECRET:<name>` (not a mnemonic: only `MNEMONIC_<network>` can name a keystore entry that way), a mnemonic in `WEBEVM_NODE_ARGS` or `ANVIL_ARGS` (it never worked there), and `MNEMONIC` beside `--mnemonic-random` or `--mnemonic-seed-unsafe` in `ANVIL_ARGS`. Hardhat, or any other fallback command, runs as before.
