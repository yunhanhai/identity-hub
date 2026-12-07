import { readdir, lstat, statfs } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const project = resolve(repo, '..');
const seen = new Set();
let bytes = 0;
async function walk(path) {
  let stat;
  try {
    stat = await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  if (stat.isSymbolicLink()) return;
  if (stat.isDirectory()) {
    for (const entry of await readdir(path)) await walk(resolve(path, entry));
  } else {
    const key = `${stat.dev}:${stat.ino}`;
    if (!seen.has(key)) {
      seen.add(key);
      bytes += stat.size;
    }
  }
}
for (const dir of [
  'repo/node_modules',
  'repo/dist',
  'repo/dist-electron',
  'cache',
  'artifacts',
  'scratch',
])
  await walk(resolve(project, dir));
const disk = await statfs(project);
const gib = bytes / 1024 ** 3;
const free = (disk.bavail * disk.bsize) / 1024 ** 3;
console.log(`可再生项目数据：${gib.toFixed(2)} GiB；磁盘可用：${free.toFixed(1)} GiB。`);
console.log('按文件 ID 去重的逻辑大小；不含共享 pnpm store、Git 历史、Codex 快照和真实运行数据。');
if (gib >= 30 || free < 3) {
  console.error('已超过构建预算或剩余空间不足；停止新增大型产物。没有删除任何文件。');
  process.exitCode = 1;
} else if (gib >= 20) console.warn('项目数据已达到提醒线，请先检查占用。');
