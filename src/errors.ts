export type Env = Record<string, string | undefined>;

/** An error meant for the user: the CLI prints its message without a stack. */
export class LocalupEthereumError extends Error {
	override name = 'LocalupEthereumError';
}
