import { spawn } from 'node:child_process';
import electron from 'electron';
import { existsSync } from 'node:fs';
if (!existsSync('dist-electron/main.cjs') || !existsSync('dist/index.html')) {
  console.error('请先执行 pnpm build，再执行 pnpm start。');
  process.exit(1);
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ['.', ...process.argv.slice(2)], {
  env,
  stdio: 'inherit',
  windowsHide: true,
});
child.on('exit', (code) => {
  process.exitCode = code ?? 1;
});
child.on('error', (error) => {
  console.error(error.message);
  process.exitCode = 1;
});
