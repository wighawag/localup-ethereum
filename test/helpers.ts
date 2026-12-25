import {mkdtempSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';

export function tempDir(prefix: string): string {
	return mkdtempSync(path.join(tmpdir(), prefix));
}

/** A public BIP-39 test vector, and its first account: not the default of any node. */
export const OWN_MNEMONIC =
	'legal winner thank year wave sausage worth useful legal winner thank yellow';
export const OWN_ACCOUNT = '0x58a57ed9d8d624cbd12e2c467d34787555bb1b25';

/** The first account of the test mnemonic, every node's default. */
export const TEST_ACCOUNT = '0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266';
