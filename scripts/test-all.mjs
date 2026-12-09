import { existsSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));
function run(executable, args) {
  const result = spawnSync(executable, args, { cwd: projectRoot, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
const python = ['python3', 'python'].find(executable => {
  const result = spawnSync(executable, ['-c', 'import sys;sys.exit(0 if sys.version_info.major == 3 else 1)'], { stdio: 'ignore' });
  return !result.error && result.status === 0;
});
if (!python) throw new Error('Python 3 is required for the SQL invariant tests. Install it and make python3 or python available on PATH.');
const isTermux = Boolean(
  process.env.TERMUX_VERSION ||
  process.env.ANDROID_ROOT ||
  process.env.PREFIX?.includes('/com.termux/'),
);
const forceWorkerRuntime = process.env.PARIMBANK_RUN_WORKER_RUNTIME === '1';
const skipNativeWorkerRuntime = isTermux && !forceWorkerRuntime;
const botRuntimeInstalled = existsSync(resolve(projectRoot, 'bot/node_modules/miniflare/package.json'));
const testFiles = readdirSync(resolve(projectRoot, 'tests'))
  .filter(file => /^test-.*\.mjs$/.test(file))
  .sort();

for (const file of testFiles) {
  if (file === 'test-telegram-worker-runtime.mjs' && skipNativeWorkerRuntime) {
    console.warn(
      'SKIP test-telegram-worker-runtime.mjs: native workerd/Miniflare is not supported reliably in Termux Android (tcmalloc aligned mmap failure). Run the dedicated bot runtime test on a compatible host.',
    );
    continue;
  }
  if (file === 'test-telegram-worker-runtime.mjs' && !botRuntimeInstalled) {
    console.warn(
      'SKIP test-telegram-worker-runtime.mjs: bot dependencies are not installed in the root workspace. The dedicated Telegram Mini App CI job runs npm ci and npm run test:runtime from bot/. For a local runtime test, run npm ci --prefix bot first.',
    );
    continue;
  }
  run(process.execPath, [resolve(projectRoot, 'tests', file)]);
}
for (const file of readdirSync(resolve(projectRoot, 'tests')).filter(file => /^test_.*\.py$/.test(file)).sort()) run(python, [resolve(projectRoot, 'tests', file)]);
