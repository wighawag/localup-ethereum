import {
	existsSync,
	mkdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from 'node:fs';
import path from 'node:path';
import * as rocketh from 'rocketh';
import {describe, expect, it} from 'vitest';
import {
	chainIdCommand,
	claimChainId,
	freshLocalDevChainId,
	isLocalDevChainId,
	LOCAL_DEV_CHAIN_ID_EPOCH_MS,
	LOCAL_DEV_CHAIN_ID_RANGE_END,
	LOCAL_DEV_CHAIN_ID_RANGE_START,
	pruneRegistry,
	registryDir,
} from '../src/chain-id.js';
import {tempDir} from './helpers.js';

const NOW = Date.UTC(2026, 11, 3, 15, 30, 7, 400);

describe('the id rule, pinned to rocketh', () => {
	it('has rocketh range constants', () => {
		expect(LOCAL_DEV_CHAIN_ID_RANGE_START).toBe(
			rocketh.LOCAL_DEV_CHAIN_ID_RANGE_START,
		);
		expect(LOCAL_DEV_CHAIN_ID_RANGE_END).toBe(
			rocketh.LOCAL_DEV_CHAIN_ID_RANGE_END,
		);
		expect(LOCAL_DEV_CHAIN_ID_EPOCH_MS).toBe(
			rocketh.LOCAL_DEV_CHAIN_ID_EPOCH_MS,
		);
	});

	it.each([
		LOCAL_DEV_CHAIN_ID_EPOCH_MS,
		LOCAL_DEV_CHAIN_ID_EPOCH_MS + 999,
		NOW,
		Date.UTC(2030, 5, 1),
		Date.UTC(2300, 0, 1),
	])('gives rocketh freshLocalDevChainId(%i)', (ms) => {
		expect(freshLocalDevChainId(ms)).toBe(rocketh.freshLocalDevChainId(ms));
	});

	it('accepts the ids rocketh accepts', () => {
		for (const id of [
			31337, 1337, 313370000000000, 313379999999999, 1, 10, 313369999999999,
			313380000000000,
		])
			expect(isLocalDevChainId(id)).toBe(rocketh.isLocalDevChainId(id));
	});

	it('refuses a clock before the range or past its end', () => {
		expect(() =>
			freshLocalDevChainId(LOCAL_DEV_CHAIN_ID_EPOCH_MS - 1000),
		).toThrow(/before 2026-01-01/);
		expect(() =>
			freshLocalDevChainId(LOCAL_DEV_CHAIN_ID_EPOCH_MS + 1e13),
		).toThrow(/past the end/);
	});
});

describe('the registry location', () => {
	it('uses an absolute XDG_STATE_HOME', () => {
		expect(registryDir({XDG_STATE_HOME: '/x/state'}, 'linux', '/home/u')).toBe(
			'/x/state/localup/chain-ids',
		);
	});
	it('ignores a relative XDG_STATE_HOME and falls back to ~/.local/state', () => {
		expect(registryDir({XDG_STATE_HOME: 'rel'}, 'darwin', '/home/u')).toBe(
			'/home/u/.local/state/localup/chain-ids',
		);
		expect(registryDir({}, 'linux', '/home/u')).toBe(
			'/home/u/.local/state/localup/chain-ids',
		);
	});
	it('uses %LOCALAPPDATA% on Windows', () => {
		expect(
			registryDir(
				{LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local'},
				'win32',
				'C:\\Users\\u',
			),
		).toBe('C:\\Users\\u\\AppData\\Local\\localup\\chain-ids');
		expect(registryDir({}, 'win32', 'C:\\Users\\u')).toBe(
			'C:\\Users\\u\\AppData\\Local\\localup\\chain-ids',
		);
	});
});

describe('claiming an id', () => {
	it('claims the id of the current second and records STATE_DIR in its entry', () => {
		const dir = path.join(tempDir('le-reg-'), 'chain-ids');
		const stateDir = tempDir('le-gen-');
		const id = claimChainId({dir, stateDir, nowMs: NOW});
		expect(id).toBe(freshLocalDevChainId(NOW));
		expect(readFileSync(path.join(dir, String(id)), 'utf8')).toBe(
			stateDir + '\n',
		);
	});

	it('takes the next id on a clash, so two claims in one second never share an id', () => {
		const dir = tempDir('le-reg-');
		const a = claimChainId({dir, stateDir: tempDir('le-gen-'), nowMs: NOW});
		const b = claimChainId({dir, stateDir: tempDir('le-gen-'), nowMs: NOW});
		const c = claimChainId({
			dir,
			stateDir: tempDir('le-gen-'),
			nowMs: NOW + 1000,
		});
		expect(b).toBe(a + 1);
		expect(c).toBe(a + 2);
	});

	it('refuses when every id up to the end of the range is claimed', () => {
		const dir = tempDir('le-reg-');
		const last =
			LOCAL_DEV_CHAIN_ID_EPOCH_MS +
			(LOCAL_DEV_CHAIN_ID_RANGE_END - LOCAL_DEV_CHAIN_ID_RANGE_START) * 1000;
		writeFileSync(path.join(dir, String(LOCAL_DEV_CHAIN_ID_RANGE_END)), '/x\n');
		expect(() => claimChainId({dir, stateDir: '/y', nowMs: last})).toThrow(
			/every id/,
		);
	});
});

describe('pruning', () => {
	it('drops entries whose directory is gone and keeps the others', () => {
		const dir = tempDir('le-reg-');
		const live = tempDir('le-gen-');
		const gone = tempDir('le-gen-');
		rmSync(gone, {recursive: true});
		writeFileSync(path.join(dir, '313370000000001'), live + '\n');
		writeFileSync(path.join(dir, '313370000000002'), gone + '\n');
		writeFileSync(path.join(dir, '313370000000003'), ''); // being written
		writeFileSync(path.join(dir, 'notes.txt'), gone + '\n'); // not an entry
		expect(pruneRegistry(dir, 313370000000010)).toEqual([313370000000002]);
		expect(existsSync(path.join(dir, '313370000000001'))).toBe(true);
		expect(existsSync(path.join(dir, '313370000000002'))).toBe(false);
		expect(existsSync(path.join(dir, '313370000000003'))).toBe(true);
		expect(existsSync(path.join(dir, 'notes.txt'))).toBe(true);
	});

	it('is a no-op when the registry does not exist yet', () => {
		expect(
			pruneRegistry(path.join(tempDir('le-reg-'), 'missing'), 313370000000010),
		).toEqual([]);
	});
});

describe('the chain-id command', () => {
	it('prints DEV_CHAIN_ID=<id> and claims it for STATE_DIR', () => {
		const home = tempDir('le-home-');
		const stateDir = path.join(tempDir('le-co-'), 'state', '20261203T153007Z');
		mkdirSync(stateDir, {recursive: true});
		const line = chainIdCommand({
			env: {STATE_DIR: stateDir},
			platform: 'linux',
			homedir: home,
			nowMs: NOW,
		});
		expect(line).toBe(`DEV_CHAIN_ID=${freshLocalDevChainId(NOW)}`);
		const entry = path.join(
			home,
			'.local',
			'state',
			'localup',
			'chain-ids',
			String(freshLocalDevChainId(NOW)),
		);
		expect(readFileSync(entry, 'utf8')).toBe(stateDir + '\n');
	});

	it('never hands out an id again, even once its generation is gone in the same second', () => {
		const home = tempDir('le-home-');
		const first = tempDir('le-gen-');
		const a = chainIdCommand({
			env: {STATE_DIR: first},
			platform: 'linux',
			homedir: home,
			nowMs: NOW,
		});
		rmSync(first, {recursive: true});
		const b = chainIdCommand({
			env: {STATE_DIR: tempDir('le-gen-')},
			platform: 'linux',
			homedir: home,
			nowMs: NOW,
		});
		expect(Number(b.split('=')[1])).toBe(Number(a.split('=')[1]) + 1);
	});

	it('prunes the entries of past seconds whose generation is gone, before claiming', () => {
		const home = tempDir('le-home-');
		const dir = registryDir({}, 'linux', home);
		const gone = tempDir('le-gen-');
		const a = chainIdCommand({
			env: {STATE_DIR: gone},
			platform: 'linux',
			homedir: home,
			nowMs: NOW,
		});
		rmSync(gone, {recursive: true});
		chainIdCommand({
			env: {STATE_DIR: tempDir('le-gen-')},
			platform: 'linux',
			homedir: home,
			nowMs: NOW + 5000,
		});
		expect(existsSync(path.join(dir, a.split('=')[1]))).toBe(false);
	});

	it('keeps an entry of a later second, pushed ahead by a clash, even when its generation is gone', () => {
		const home = tempDir('le-home-');
		const dir = registryDir({}, 'linux', home);
		const ahead = tempDir('le-gen-');
		mkdirSync(dir, {recursive: true});
		const next = freshLocalDevChainId(NOW) + 1;
		writeFileSync(path.join(dir, String(next)), ahead + '\n');
		rmSync(ahead, {recursive: true});
		chainIdCommand({
			env: {STATE_DIR: tempDir('le-gen-')},
			platform: 'linux',
			homedir: home,
			nowMs: NOW,
		});
		expect(existsSync(path.join(dir, String(next)))).toBe(true);
		const c = chainIdCommand({
			env: {STATE_DIR: tempDir('le-gen-')},
			platform: 'linux',
			homedir: home,
			nowMs: NOW,
		});
		expect(Number(c.split('=')[1])).toBe(next + 1);
	});

	it('refuses without STATE_DIR', () => {
		expect(() =>
			chainIdCommand({
				env: {},
				platform: 'linux',
				homedir: tempDir('le-home-'),
				nowMs: NOW,
			}),
		).toThrow(/STATE_DIR is not set/);
		expect(() =>
			chainIdCommand({
				env: {STATE_DIR: ''},
				platform: 'linux',
				homedir: tempDir('le-home-'),
				nowMs: NOW,
			}),
		).toThrow(/STATE_DIR is not set/);
	});
});
