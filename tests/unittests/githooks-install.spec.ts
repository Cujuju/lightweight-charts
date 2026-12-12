/* eslint-disable @typescript-eslint/no-floating-promises, @typescript-eslint/naming-convention */
import { expect } from 'chai';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const installerSource = fileURLToPath(new URL('../../scripts/githooks/install.js', import.meta.url));
const installerRelativePath = path.join('scripts', 'githooks', 'install.js');

describe('githooks installer', () => {
	let tempRoot: string;
	let repoDir: string;
	let sharedHooksDir: string;
	let env: NodeJS.ProcessEnv;

	const git = (cwd: string, ...args: string[]): string =>
		execFileSync('git', args, { cwd, env, encoding: 'utf-8' }).trim();

	function runInstaller(checkoutDir: string, extraEnv: NodeJS.ProcessEnv = {}): void {
		execFileSync(process.execPath, [path.join(checkoutDir, installerRelativePath)], { cwd: checkoutDir, env: { ...env, ...extraEnv }, stdio: 'ignore' });
	}

	function commitInstaller(): void {
		fs.mkdirSync(path.dirname(path.join(repoDir, installerRelativePath)), { recursive: true });
		fs.copyFileSync(installerSource, path.join(repoDir, installerRelativePath));
		git(repoDir, 'add', '.');
		git(repoDir, '-c', 'user.name=test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '--no-verify', '-m', 'init');
	}

	beforeEach(() => {
		tempRoot = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lwc-githooks-')));
		repoDir = path.join(tempRoot, 'repo');
		sharedHooksDir = path.join(tempRoot, 'shared-hooks');
		fs.mkdirSync(sharedHooksDir);
		fs.writeFileSync(path.join(sharedHooksDir, 'pre-commit'), 'shared');
		const globalConfig = path.join(tempRoot, 'gitconfig');
		fs.writeFileSync(globalConfig, '');
		// Drop repo-locating vars (e.g. GIT_INDEX_FILE when run from a git hook) so the fixture stays isolated.
		const localVars = new Set(execFileSync('git', ['rev-parse', '--local-env-vars'], { encoding: 'utf-8' }).split('\n').filter(Boolean));
		env = Object.fromEntries(Object.entries(process.env).filter(([name]: [string, string | undefined]) => !localVars.has(name.toUpperCase())));
		env.GIT_CONFIG_GLOBAL = globalConfig;
		env.GIT_CONFIG_NOSYSTEM = '1';
		fs.mkdirSync(repoDir);
		git(repoDir, 'init', '-q');
		commitInstaller();
	});

	afterEach(() => {
		fs.rmSync(tempRoot, { recursive: true, force: true });
	});

	it('installs into .git/hooks when no core.hooksPath is set', () => {
		runInstaller(repoDir);
		expect(fs.existsSync(path.join(repoDir, '.git', 'hooks', 'pre-commit'))).to.equal(true);
	});

	it('never writes into a global core.hooksPath outside the repository', () => {
		git(repoDir, 'config', '--global', 'core.hooksPath', sharedHooksDir);
		runInstaller(repoDir);
		expect(fs.readFileSync(path.join(sharedHooksDir, 'pre-commit'), 'utf-8')).to.equal('shared');
		expect(fs.readdirSync(sharedHooksDir)).to.deep.equal(['pre-commit']);
		expect(fs.existsSync(path.join(repoDir, '.git', 'hooks', 'pre-commit'))).to.equal(true);
	});

	it('installs a linked worktree into the common git dir, not a global core.hooksPath', () => {
		git(repoDir, 'config', '--global', 'core.hooksPath', sharedHooksDir);
		const worktreeDir = path.join(tempRoot, 'worktree');
		git(repoDir, 'worktree', 'add', '-q', worktreeDir);
		runInstaller(worktreeDir);
		expect(fs.readFileSync(path.join(sharedHooksDir, 'pre-commit'), 'utf-8')).to.equal('shared');
		expect(fs.existsSync(path.join(repoDir, '.git', 'hooks', 'pre-commit'))).to.equal(true);
	});

	it('skips installing when .git/hooks links to a global core.hooksPath', () => {
		git(repoDir, 'config', '--global', 'core.hooksPath', sharedHooksDir);
		const repoHooksDir = path.join(repoDir, '.git', 'hooks');
		fs.rmSync(repoHooksDir, { recursive: true, force: true });
		fs.symlinkSync(sharedHooksDir, repoHooksDir, 'junction');
		runInstaller(repoDir);
		expect(fs.readFileSync(path.join(sharedHooksDir, 'pre-commit'), 'utf-8')).to.equal('shared');
		expect(fs.readdirSync(sharedHooksDir)).to.deep.equal(['pre-commit']);
	});

	it('ignores an inherited GIT_DIR of another repository', () => {
		git(repoDir, 'config', '--global', 'core.hooksPath', sharedHooksDir);
		const otherRepoDir = path.join(tempRoot, 'other');
		fs.mkdirSync(otherRepoDir);
		git(otherRepoDir, 'init', '-q');
		runInstaller(repoDir, { GIT_DIR: path.join(otherRepoDir, '.git') });
		expect(fs.existsSync(path.join(otherRepoDir, '.git', 'hooks', 'pre-commit'))).to.equal(false);
		expect(fs.existsSync(path.join(repoDir, '.git', 'hooks', 'pre-commit'))).to.equal(true);
	});

	it('honours a core.hooksPath set through GIT_CONFIG_* env overrides', () => {
		runInstaller(repoDir, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'core.hooksPath', GIT_CONFIG_VALUE_0: '.git/custom-hooks' });
		expect(fs.existsSync(path.join(repoDir, '.git', 'custom-hooks', 'pre-commit'))).to.equal(true);
	});

	it('honours a core.hooksPath inside the git dir', () => {
		git(repoDir, 'config', 'core.hooksPath', '.git/custom-hooks');
		runInstaller(repoDir);
		expect(fs.existsSync(path.join(repoDir, '.git', 'custom-hooks', 'pre-commit'))).to.equal(true);
	});
});
