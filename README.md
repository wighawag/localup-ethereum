# localup-ethereum

The Ethereum preset of [localup](https://github.com/wighawag/localup): with it, every localup state generation of a checkout is its own dev chain, with its own chain id, and `localup start --persistent` runs a persistent [anvil](https://getfoundry.sh) that keeps the chain across restarts. It is configuration plus one bin, `localup-ethereum`, with two commands; it does not depend on localup, and localup knows nothing about Ethereum.

Without localup nothing changes: the launcher runs the node command it is given (hardhat in the templates), exactly as before.

## Use it in a repository

Add it as a devDependency of the ROOT `package.json` (localup runs the generation command with only `<checkout>/node_modules/.bin` on PATH, where pnpm links the root's bins), then configure localup in `dev/localup.json`:

```json
{
	"generation": {
		"command": ["localup-ethereum", "chain-id"],
		"reuseIfExists": "anvil-state.json"
	},
	"modes": {
		"persistent": {"env": {"DEV_NODE": "anvil"}}
	}
}
```

and run the dev node through the launcher, e.g. in `contracts/package.json` (with [ldenv](https://github.com/wighawag/ldenv) loading `dev/ports.env` and `.localup/env`):

```json
"node:local": "ldenv -d localhost localup-ethereum node --port @@PORT_NODE -- hardhat --network local node"
```

`ANVIL_ARGS` (e.g. `ANVIL_ARGS="--block-time 3"` in a `.env`) passes extra options to anvil.

## `localup-ethereum chain-id`

localup's generation command, run once when a generation is created, with `STATE_DIR` set to the new generation's directory (it refuses without it). It mints an id of the local dev chain id convention of [rocketh](https://github.com/wighawag/rocketh): `31337` followed by 10 digits of seconds since 2026-01-01 UTC (313370000000000 to 313379999999999), claims it in a per-user registry, and prints `DEV_CHAIN_ID=<id>`, which localup writes to `.localup/env`.

- **The registry**: `$XDG_STATE_HOME/localup/chain-ids/` (`~/.local/state/localup/chain-ids/` when `XDG_STATE_HOME` is unset or not absolute), `%LOCALAPPDATA%\localup\chain-ids\` on Windows. One file per id, created exclusively and holding the generation's directory, so two checkouts started in the same second never get the same id: a clash takes the next id (the next second).
- **Pruning**: each run first drops the entries of past seconds whose directory no longer exists (a generation removed by `localup reset` or `clean`, a deleted worktree), so no release step is needed. Since the clock only moves forward and an entry of the current second or later is kept, an id is never handed out twice.

## `localup-ethereum node --port <port> -- <fallback command...>`

The dev node launcher. `--port` is required (the last one wins).

- `DEV_NODE` unset, empty or `hardhat`: runs `<fallback command...> --port <port>`. It warns when `DEV_CHAIN_ID=fresh` while `STATE_DIR` is set: localup manages the id, and a `fresh` left in a `.env.local` (which ranks above `.localup/env`) would override it.
- `DEV_NODE=webevm`: runs `webevm-node --port <port> [--chain-id <DEV_CHAIN_ID>] [--mnemonic=<MNEMONIC>] <WEBEVM_NODE_ARGS...>`, the local node of [`@webevm/node`](https://github.com/wighawag/webevm/tree/main/packages/node#readme), which the repository adds as a devDependency of the package that runs the launcher. A new chain at each start, as hardhat, and `DEV_CHAIN_ID=fresh` gives it a new id. `WEBEVM_NODE_ARGS` (e.g. `WEBEVM_NODE_ARGS="--block-time 3"`) passes extra options, split on spaces, quotes included, so a value cannot hold one. It refuses a `DEV_CHAIN_ID` that is not 31337, 1337 or an id of the range, and a port, a chain id or a mnemonic in `WEBEVM_NODE_ARGS`.
- `DEV_NODE=anvil` (localup's persistent mode, or set by hand): runs `anvil --port <port> [--chain-id <DEV_CHAIN_ID>] --state <STATE_DIR>/anvil-state.json --state-interval 1 [--mnemonic=<MNEMONIC>] <ANVIL_ARGS...>`. It refuses, before starting anything:
  - without `STATE_DIR`;
  - `DEV_CHAIN_ID=fresh`, or a `DEV_CHAIN_ID` that is not 31337, 1337 or an id of the range;
  - `--port`, `-p`, `--chain-id`, `--state`, `--load-state`, `--dump-state`, `--mnemonic` or `-m` in `ANVIL_ARGS` (the launcher owns them); a `--state-interval` (or `-s`) there replaces the launcher's own;
  - no `anvil` on PATH, or an anvil older than 1.10 (older ones can reload a state with another genesis, and do not dump on SIGHUP);
  - a JSON-RPC node already answering on 127.0.0.1:`<port>`.

  When the state file exists it says so, with the remedy if anvil cannot load it (an anvil upgrade can change the format): `localup reset`.

`--state-interval 1` bounds what a crash loses to one second; anvil rewrites the whole file at each interval, so a long-lived, large state may want a longer interval in `ANVIL_ARGS`.

**Accounts of your own: `MNEMONIC`.** When it is set and not empty, webevm-node and anvil fund the accounts of that mnemonic instead of those of the usual test one, and the launcher says so without printing it. The fallback command gets nothing from the launcher: hardhat reads `MNEMONIC` if its configuration does.

- `SECRET` and `SECRET:<name>` are how `MNEMONIC_<network>` names a keystore entry in the templates. In `MNEMONIC` they are not a mnemonic, so webevm-node and anvil are not started on them.
- What signs on that chain has to use the same accounts: in the templates, `MNEMONIC_localhost` for the deployment and the key of the faucet, both of the test mnemonic by default.
- anvil's `--mnemonic-random` and `--mnemonic-seed-unsafe` still work in `ANVIL_ARGS`, but not together with `MNEMONIC`: the launcher refuses rather than choosing one.
- A persistent anvil accepts another mnemonic on a chain it already has. The chain is kept, the new accounts are funded, and the old ones keep their balance and nonce, but the node no longer signs for them. `localup reset` starts afresh.
- **Use a mnemonic for development only.** Neither node takes it any other way than as an argument, so while the node runs, other users of the machine may read it in the process list. anvil also prints it, with the private keys, when it starts (`--silent` in `ANVIL_ARGS` stops that). If `MNEMONIC` holds the one you deploy with, move it to `MNEMONIC_<network>`, which the launcher does not read.

**Install anvil 1.10 or later with [foundryup](https://getfoundry.sh)** (`curl -L https://foundry.paradigm.xyz | bash`, then `foundryup`). npm's `@foundry-rs/anvil` stopped at 1.7.1, and distribution packages may lag (nixpkgs had 1.7.1 in December 2026).

**Processes and signals.** On Linux and macOS (Node 22.15 or later) the launcher REPLACES itself with the node (`process.execve`): nothing of it stays in memory, and the node gets every signal directly; anvil 1.10 dumps its state on SIGHUP (a closed terminal or `zellij kill-session`), SIGINT and SIGTERM. On Windows (or an older Node) it runs the node as a child in the launcher's process group, waits out Ctrl-C and a hangup (which the terminal delivers to the node too), forwards SIGTERM, and exits as the node did. Commands are never run through a shell; an npm or pnpm `.cmd` shim is run as `node <entry>`.

## License

[AGPL-3.0-only](LICENSE)
