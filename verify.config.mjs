// Fork only: picks the checks a change can affect. Anything unrecognised runs the full `pnpm verify`.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

// The library plan below splits these scripts into steps. If upstream edits one, every change runs the full verify.
const MIRRORED_SCRIPTS = {
	verify: 'npm-run-all clean -p build:prod check-markdown-links -p build:toolkit lint check-dts-docs check-bundle-host-names tsc-verify test size-limit -p type-tests',
	lint: 'npm-run-all -p lint:**',
	'lint:eslint': 'eslint --format=unix ./',
	'lint:md': 'markdownlint "**/*.md"',
	'tsc-verify': 'node website/scripts/generate-versions-dts.js && tsc -b tsconfig.composite.json',
	test: 'esno --import ./tests/unittests/setup.units.mjs --test "./tests/unittests/**/*.spec.ts" "./packages/*/tests/unit/**/*.spec.ts"',
	'type-tests': 'tsc -b ./src/tsconfig.composite.json && tsc -p ./tests/type-checks/tsconfig.composite.json --noEmit && pnpm build:prod && pnpm --filter @tradingview/lwc-toolkit --filter "@tradingview/lwc-plugin-*" build && node scripts/plugins/type-tests.mjs',
};

// First match wins.
const KINDS = [
	['library', /^(?:src\/.+\.ts|\.size-limit\.js)$/],
	['spec', /^tests\/unittests\/[^/]+\.spec\.ts$/],
	// Package tests may read files of their own package, so packages/ is left to the full verify.
	['docs', /^(?!packages\/).+\.mdx?$/],
	['script', /^(?:tests\/e2e\/[^/]+\/test-cases\/.+\.js|scripts\/githooks\/.+\.js|website\/sidebars\.js)$/],
	// `verify` ignores the example sources: ESLint skips them and no TypeScript project includes them.
	['unchecked', /^(?:plugin-examples|indicator-examples)\/src\/.+\.(?:ts|html|css)$/],
];
// A script file, or a module that augments, changes types in files that never import it.
const changesGlobalTypes = source => !/^import /m.test(source) || /declare\s+(?:global|module)\b/.test(source);
// No import shows what these read, so they always run.
const READS_FILES = /node:(?:fs|child_process)|import\.meta/;

// Leaves room for the executable and flags under Windows' 32,767-character command line.
const FILE_ARGS_BUDGET = 28000;

const kindOf = file => KINDS.find(([, pattern]) => pattern.test(file))?.[0];

function fullReason(root, changed, full) {
	if (full) {
		return '--full';
	}
	if (changed.length === 0) {
		return 'no changes';
	}
	const { scripts } = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));
	const mirrored = [...Object.keys(MIRRORED_SCRIPTS), ...Object.keys(scripts).filter(name => name.startsWith('lint:'))];
	const edited = mirrored.find(name => scripts[name] !== MIRRORED_SCRIPTS[name]);
	if (edited) {
		return `package.json script "${edited}" differs from verify.config.mjs`;
	}
	const removed = changed.find(file => !existsSync(path.join(root, file)));
	if (removed) {
		return `removed ${removed}`;
	}
	const untraced = changed.find(file => !kindOf(file));
	if (untraced) {
		return `untraced ${untraced}`;
	}
	const augmenting = changed.find(file => kindOf(file) === 'spec' && changesGlobalTypes(readFileSync(path.join(root, file), 'utf8')));
	if (augmenting) {
		return `global types in ${augmenting}`;
	}
	return changed.join(' ').length > FILE_ARGS_BUDGET ? `${changed.length} changed files` : null;
}

function fileReadingSpecs(root) {
	return execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'tests/unittests/*.spec.ts'], { encoding: 'utf8' })
		.split('\0')
		.filter(file => file && existsSync(path.join(root, file)) && READS_FILES.test(readFileSync(path.join(root, file), 'utf8')));
}

const node = (script, ...args) => [process.execPath, script, ...args];

function librarySteps() {
	const afterBuild = (name, resources, command) => ({ name, command, resources, needsBuild: true });
	return [
		{
			name: 'build',
			prerequisite: true,
			command: 'pnpm run clean && pnpm run build:prod && pnpm run build:toolkit && node website/scripts/generate-versions-dts.js',
		},
		afterBuild('eslint', 2, 'pnpm run lint:eslint'),
		afterBuild('typecheck', 2, 'pnpm exec tsc -b tsconfig.composite.json && pnpm exec tsc -p tests/type-checks/tsconfig.composite.json --noEmit'),
		afterBuild('plugin type tests', 4, 'pnpm --filter "@tradingview/lwc-plugin-*" build && node scripts/plugins/type-tests.mjs'),
		afterBuild('typings docs', 2, 'pnpm run check-dts-docs'),
		afterBuild('bundle host names', 1, 'pnpm run check-bundle-host-names'),
		afterBuild('size limits', 4, 'pnpm run size-limit'),
		// Package tests load the built library, so every unit test runs.
		afterBuild('unit tests', 'exclusive', 'pnpm run test'),
	];
}

// eslint-disable-next-line import/no-default-export
export default function forkChecks({ root, changed, full }) {
	const reason = fullReason(root, changed, full);
	if (reason) {
		return {
			summary: `full verify (${reason})`,
			steps: [
				{ name: 'selection tests', command: node('--test', 'scripts/verify.test.mjs'), resources: 1 },
				{ name: 'verify', command: 'pnpm run verify', resources: 'exclusive' },
			],
		};
	}

	const of = kind => changed.filter(file => kindOf(file) === kind);
	const library = of('library').length !== 0;
	const docs = of('docs');
	const steps = library ? librarySteps() : [];

	// The library's ESLint and unit test steps already cover every file.
	if (!library) {
		const lintable = [...of('spec'), ...of('script'), ...docs];
		if (lintable.length !== 0) {
			steps.push({ name: 'eslint', command: node('node_modules/eslint/bin/eslint.js', '--format=unix', ...lintable), resources: 2 });
		}
		if (of('spec').length !== 0) {
			steps.push({ name: 'typecheck', command: node('node_modules/typescript/bin/tsc', '-b', 'tests/unittests/tsconfig.composite.json'), resources: 1 });
		}
		const specs = [...new Set([...of('spec'), ...fileReadingSpecs(root)])].sort();
		steps.push({
			name: 'unit tests',
			command: node('node_modules/esno/esno.js', '--import', './tests/unittests/setup.units.mjs', '--test', ...specs),
			resources: 4,
		});
	}
	if (docs.some(file => file.endsWith('.md'))) {
		steps.push(
			{ name: 'markdown links', command: 'pnpm run check-markdown-links', resources: 1 },
			{ name: 'markdownlint', command: 'pnpm run lint:md', resources: 1 }
		);
	}
	return { steps, summary: library ? 'library build and every check on it' : 'affected checks' };
}
