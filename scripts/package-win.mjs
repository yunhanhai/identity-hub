import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Arch, build, Platform } from 'electron-builder';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const project = dirname(repo);
const { version } = JSON.parse(await readFile(join(repo, 'package.json'), 'utf8'));
const electronDist = join(repo, 'node_modules', 'electron', 'dist');
const installedElectron =
  process.platform === 'win32' &&
  process.arch === 'x64' &&
  existsSync(join(electronDist, 'electron.exe'));

process.env.ELECTRON_BUILDER_CACHE ??= join(project, 'cache', 'electron-builder');

await build({
  projectDir: repo,
  targets: Platform.WINDOWS.createTarget('nsis', Arch.x64),
  publish: 'never',
  config: {
    appId: 'io.github.yunhanhai.identityhub',
    productName: 'Identity Hub',
    artifactName: '${name}-${version}-${arch}-setup.${ext}',
    asar: true,
    files: ['dist-electron/**', 'dist/**', 'package.json', 'LICENSE', 'THIRD-PARTY-NOTICES.md'],
    directories: { output: join(project, 'artifacts', 'release', version) },
    electronDist: installedElectron ? electronDist : undefined,
    win: { target: 'nsis' },
    nsis: {
      oneClick: false,
      perMachine: false,
      deleteAppDataOnUninstall: false,
    },
    publish: [{ provider: 'github', owner: 'yunhanhai', repo: 'identity-hub' }],
  },
});
