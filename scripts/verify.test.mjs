// Fork only: tests for the check selection in verify.config.mjs.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import forkChecks, { LIBRARY_BUILD, LIBRARY_CHECKS } from '../verify.config.mjs';

// Git hooks may pass their own checkout and index to subprocesses.
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) {
	delete process.env[key];
}

const repoRoot = path.resolve(import.meta.dirname, '..');
const packageJson = readFileSync(path.join(repoRoot, 'package.json'), 'utf8');

const SRC = 'src/model/time-scale.ts';
const SPEC = 'tests/unittests/plain.spec.ts';
const READER = 'tests/unittests/reader.spec.ts';
const AUGMENTING = 'tests/unittests/augmenting.spec.ts';
const SCRIPT_SPEC = 'tests/unittests/script.spec.ts';
const DOC = 'website/docs/guide.md';
const E2E = 'tests/e2e/graphics/test-cases/panes/pane.js';
const HOOK = 'scripts/githooks/install.js';
const EXAMPLE = 'plugin-examples/src/plugins/a/a.ts';

const LIBRARY = ['library'];
const FULL = ['selection tests', 'verify'];

const UNTRACED = [
	'package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml', '.npmrc', '.eslintrc.cjs', '.eslintignore', '.markdownlint.json',
	'tsconfig.options.json', 'src/tsconfig.model.json', 'rollup.config.js', 'dts-config.json', 'verify.config.mjs', 'scripts/verify.test.mjs', 'scripts/verify-library.mjs',
	'tests/setup.mjs', 'tests/unittests/setup.units.mjs', 'tests/unittests/tsconfig.composite.json', 'tests/type-checks/series.ts',
	'tests/fixtures/plugins/valid-plugin/package.json', 'tests/e2e/graphics/runner.ts', 'scripts/plugins/utils.mjs',
	'packages/lwc-toolkit/src/time.ts', 'packages/lwc-toolkit/README.md', 'website/versions.json', 'plugin-examples/package.json',
];

const root = mkdtempSync(path.join(tmpdir(), 'lwc-verify-'));
after(() => rmSync(root, { recursive: true, force: true }));
execFileSync('git', ['-C', root, 'init', '-q']);
const files = {
	...Object.fromEntries([SRC, DOC, E2E, HOOK, EXAMPLE, ...UNTRACED].map(file => [file, ''])),
	'package.json': packageJson,
	[SPEC]: 'import { describe } from \'node:test\';',
	[AUGMENTING]: 'import { describe } from \'node:test\';\ndeclare global { interface Math {} }',
	[SCRIPT_SPEC]: 'interface Math {}',
	[READER]: 'import { readFileSync } from \'node:fs\';',
};
for (const [file, source] of Object.entries(files)) {
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), source);
}

function select(changed, { full = false, from = root } = {}) {
	const { steps, summary } = forkChecks({ root: from, changed, full });
	const names = steps.map(step => step.name);
	const command = name => [steps.find(step => step.name === name)?.command].flat().join(' ');
	return { steps, summary, names, command };
}

test('a library change builds once and runs every check on the build', () => {
	const { names, steps, command } = select([SRC, SPEC, E2E]);
	assert.deepEqual(names, LIBRARY);
	assert.equal(steps[0].resources, 'exclusive');
	assert.match(command('library'), /scripts\/verify-library\.mjs$/);
	assert.match(LIBRARY_BUILD, /build:prod && pnpm run build:toolkit/);
	assert.deepEqual(Object.keys(LIBRARY_CHECKS), ['eslint', 'typecheck', 'plugin type tests', 'typings docs', 'bundle host names', 'size limits', 'unit tests']);
	assert.equal(LIBRARY_CHECKS.eslint, 'pnpm run lint:eslint');
	assert.equal(LIBRARY_CHECKS['unit tests'], 'pnpm run test');
});

test('documentation adds the markdown checks to a library change', () => {
	assert.deepEqual(select([SRC, DOC]).names, [...LIBRARY, 'markdown links', 'markdownlint']);
});

test('a changed spec is linted, type-checked and run without a build', () => {
	const { names, command } = select([SPEC]);
	assert.deepEqual(names, ['eslint', 'typecheck', 'unit tests']);
	assert.ok(command('eslint').includes(SPEC));
	assert.ok(command('unit tests').includes(SPEC));
});

test('specs that read files run for every change', () => {
	for (const file of [SPEC, DOC, E2E, HOOK, EXAMPLE]) {
		assert.ok(select([file]).command('unit tests').includes(READER), file);
	}
});

test('documentation runs the markdown checks and lints its code blocks', () => {
	const { names, command } = select([DOC]);
	assert.deepEqual(names, ['eslint', 'unit tests', 'markdown links', 'markdownlint']);
	assert.ok(command('eslint').includes(DOC));
	assert.ok(!command('unit tests').includes(SPEC));
});

test('e2e cases and git hooks are linted', () => {
	for (const file of [E2E, HOOK]) {
		const { names, command } = select([file]);
		assert.deepEqual(names, ['eslint', 'unit tests'], file);
		assert.ok(command('eslint').includes(file));
	}
});

test('anything the selection cannot trace runs the full verify', () => {
	for (const file of UNTRACED) {
		const { names, summary } = select([SRC, file]);
		assert.deepEqual(names, FULL, file);
		assert.ok(summary.includes(file), summary);
	}
});

test('a spec that changes global types runs the full verify', () => {
	for (const file of [AUGMENTING, SCRIPT_SPEC]) {
		assert.deepEqual(select([file]).names, FULL, file);
	}
});

test('deleted files, --full, an empty change and oversized changes run the full verify', () => {
	assert.deepEqual(select([SRC, 'src/model/deleted.ts']).names, FULL);
	assert.deepEqual(select([SPEC], { full: true }).names, FULL);
	assert.deepEqual(select([]).names, FULL);
	assert.deepEqual(select(Array(2000).fill(DOC)).names, FULL);
});

test('an added or edited package script runs the full verify until the library steps are updated', () => {
	const edited = JSON.parse(packageJson);
	edited.scripts['lint:new'] = 'new-check';
	const manifest = path.join(root, 'package.json');
	writeFileSync(manifest, JSON.stringify(edited));
	try {
		assert.match(select([DOC]).summary, /script "lint:new" differs/);
	} finally {
		writeFileSync(manifest, packageJson);
	}
});

test('package.json scripts still match the ones the library steps mirror', () => {
	assert.deepEqual(select(['README.md'], { from: repoRoot }).names, ['eslint', 'unit tests', 'markdown links', 'markdownlint']);
});

// Package tests run only with library changes, so they may read only src/ outside their own package.
test('package tests read no repository files outside src', () => {
	const specs = execFileSync('git', ['-C', repoRoot, 'ls-files', '-z', '--', 'packages/*.spec.ts'], { encoding: 'utf8' }).split('\0').filter(Boolean);
	assert.ok(specs.length !== 0);
	for (const file of specs) {
		const source = readFileSync(path.join(repoRoot, file), 'utf8');
		assert.doesNotMatch(source, /process\.cwd|import\.meta\.dirname/, file);
		for (const [, target] of source.matchAll(/new URL\('([^']+)'/g)) {
			assert.match(path.posix.join(path.posix.dirname(file), target), /^src\//, file);
		}
	}
});
