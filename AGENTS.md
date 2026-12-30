# Working in the Cujuju fork

This file exists only in [Cujuju/lightweight-charts](https://github.com/Cujuju/lightweight-charts). Push and open pull requests there, against `master`, never on the upstream repository.

## Verify before you commit

Run only the checks your change can affect:

```shell
node ~/.claude/skills/cujuju/verify/cli.mjs --base origin/master
```

- `--explain` lists the selected checks without running them. `--last` and `--failure 1` show saved results.
- `--full` runs everything, as does `pnpm verify`. Run one of them before a release or publish. No fork CI does it for you.
- The runner is a private tool on the maintainer's machine. Without it, use `pnpm verify`.
- On Windows, run either from PowerShell. Under Git Bash, `tar` cannot open `D:` paths and the plugin tests fail.

The selection lives in `verify.config.mjs` and is tested by `scripts/verify.test.mjs`. Changes it does not recognise run the full `pnpm verify`. If an upstream sync edits a script it mirrors, every change runs in full until the config is updated.

Neither command runs the browser tests in `tests/e2e`. See [tests/README.md](./tests/README.md).
