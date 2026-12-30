// Fork only: builds the library once, then runs every check on the build in parallel.
// One command, so that the shared verifier queues it once.
import { spawn } from 'node:child_process';

import { LIBRARY_BUILD, LIBRARY_CHECKS } from '../verify.config.mjs';

function run(name, command) {
	const startedAt = performance.now();
	return new Promise(resolve => {
		const output = [];
		const child = spawn(command, { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
		child.stdout.on('data', chunk => output.push(chunk));
		child.stderr.on('data', chunk => output.push(chunk));
		child.on('error', error => output.push(Buffer.from(`${error}\n`)));
		child.on('close', code => {
			const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
			console.log(`${code === 0 ? 'passed' : 'FAILED'} ${name} (${seconds}s)`);
			resolve({ name, ok: code === 0, output: Buffer.concat(output).toString() });
		});
	});
}

async function main() {
	const build = await run('build', LIBRARY_BUILD);
	const results = build.ok ? await Promise.all(Object.entries(LIBRARY_CHECKS).map(([name, command]) => run(name, command))) : [build];
	for (const { name, output } of results.filter(({ ok }) => !ok)) {
		console.log(`\nFAIL ${name}\n${output}`);
		process.exitCode = 1;
	}
}

main();
