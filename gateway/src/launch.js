import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, unlink, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const lockFile = '.local/install.lock';
const marker = 'node_modules/.singula-install';

async function installDependencies() {
  const manifest = await readFile('package.json', 'utf8');
  const lock = await readFile('package-lock.json');
  const fingerprint = createHash('sha256').update(manifest).update(lock).digest('hex');
  const dependencies = Object.keys(JSON.parse(manifest).dependencies);
  const installed = await readFile(marker, 'utf8').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
    return '';
  });
  if (installed === fingerprint && dependencies.every((name) => existsSync(`node_modules/${name}/package.json`))) return;

  await mkdir('.local', { recursive: true });
  const installLock = await open(lockFile, 'wx').catch((error) => {
    if (error.code !== 'EEXIST') throw error;
    throw new Error(`Another dependency installation is in progress. If it was forcibly stopped, remove ${lockFile} and retry.`);
  });
  try {
    await installLock.writeFile(String(process.pid));
    console.log('Installing Singula Gateway dependencies...');
    const command = process.platform === 'win32'
      ? [process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm.cmd ci --no-audit --no-fund']]
      : ['npm', ['ci', '--no-audit', '--no-fund']];
    const child = spawn(...command, { stdio: 'inherit' });
    let interrupted = false;
    const interrupt = () => {
      interrupted = true;
      child.kill();
    };
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    let status;
    try {
      status = await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('close', resolve);
      });
    } finally {
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
    if (interrupted || status !== 0) {
      throw new Error('Dependency installation did not complete. Run the launcher again to retry.');
    }
    await writeFile(marker, fingerprint);
  } finally {
    await installLock.close();
    await unlink(lockFile);
  }
}

try {
  if (Number(process.versions.node.split('.')[0]) < 24) {
    throw new Error(`Node.js 24 or newer is required (found ${process.version}): https://nodejs.org/`);
  }
  process.chdir(fileURLToPath(new URL('../', import.meta.url)));
  await installDependencies();
  await import('./setup.js');
} catch (error) {
  console.error('Singula Gateway launcher:', error.message);
  process.exitCode = 1;
}
