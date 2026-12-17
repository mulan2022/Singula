import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
const shared = fileURLToPath(new URL('../', import.meta.url))
const run = spawnSync(process.execPath, ['scripts/build-web.mjs'], {
  cwd: shared, stdio: 'inherit', env: { ...process.env, SINGULA_EDITION: 'code' },
})
if (run.error) throw run.error
process.exitCode = run.status ?? 1
