import {chmodSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {describe, expect, it} from 'vitest';
import {resolveCommand, shimTarget, which} from '../src/exec.js';
import {tempDir} from './helpers.js';

describe('running commands without a shell', () => {
	it('passes argv through unchanged off Windows', () => {
		expect(
			resolveCommand(['hardhat', 'node'], {env: {}, platform: 'linux'}),
		).toEqual({
			file: 'hardhat',
			args: ['node'],
		});
	});

	const PNPM_SHIM = [
		'@SETLOCAL',
		'@IF EXIST "%~dp0\\node.exe" (',
		'  "%~dp0\\node.exe"  "%~dp0\\..\\localup-ethereum\\dist\\cli.js" %*',
		') ELSE (',
		'  node  "%~dp0\\..\\localup-ethereum\\dist\\cli.js" %*',
		')',
	].join('\r\n');

	it('reads the JavaScript entry of a pnpm .cmd shim', () => {
		expect(
			shimTarget(
				'C:\\repo\\node_modules\\.bin\\localup-ethereum.cmd',
				PNPM_SHIM,
			),
		).toBe('C:\\repo\\node_modules\\localup-ethereum\\dist\\cli.js');
	});

	it('reads the entry of an older npm shim (%dp0% form)', () => {
		const npmShim =
			'@ECHO off\r\nSET dp0=%~dp0\r\n"%_prog%"  "%dp0%\\node_modules\\pnpm\\bin\\pnpm.cjs" %*\r\n';
		expect(shimTarget('C:\\npm\\pnpm.cmd', npmShim)).toBe(
			'C:\\npm\\node_modules\\pnpm\\bin\\pnpm.cjs',
		);
	});

	it('on Windows runs a .cmd shim as node <entry>, never through a shell', () => {
		const resolved = resolveCommand(['localup-ethereum', 'chain-id'], {
			env: {},
			platform: 'win32',
			which: () => 'C:\\repo\\node_modules\\.bin\\localup-ethereum.CMD',
			readFile: () => PNPM_SHIM,
		});
		expect(resolved).toEqual({
			file: process.execPath,
			args: [
				'C:\\repo\\node_modules\\localup-ethereum\\dist\\cli.js',
				'chain-id',
			],
		});
	});

	it('on Windows refuses a batch file that is not a shim', () => {
		expect(() =>
			resolveCommand(['tool'], {
				env: {},
				platform: 'win32',
				which: () => 'C:\\tools\\tool.bat',
				readFile: () => '@echo hello',
			}),
		).toThrow(/not an npm\/pnpm shim/);
	});

	it('on Windows runs an .exe directly', () => {
		expect(
			resolveCommand(['anvil', '--version'], {
				env: {},
				platform: 'win32',
				which: () => 'C:\\foundry\\anvil.exe',
			}),
		).toEqual({file: 'C:\\foundry\\anvil.exe', args: ['--version']});
	});

	it.skipIf(process.platform === 'win32')(
		'looks past a file on PATH that is not executable',
		() => {
			const a = tempDir('le-path-');
			const b = tempDir('le-path-');
			writeFileSync(path.join(a, 'anvil'), 'not a program');
			writeFileSync(path.join(b, 'anvil'), '#!/bin/sh\n');
			chmodSync(path.join(b, 'anvil'), 0o755);
			expect(which('anvil', {PATH: [a, b].join(':')})).toBe(
				path.join(b, 'anvil'),
			);
			expect(which('anvil', {PATH: a})).toBeUndefined();
		},
	);
});
