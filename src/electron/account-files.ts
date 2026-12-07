import { randomUUID } from 'node:crypto';
import { open, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const maxAccountFileBytes = 32 * 1024 * 1024;

export async function readAccountFile(path: string): Promise<unknown> {
  const text = await readAccountText(path);
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch {
    throw new Error('JSON 内容无法读取，请从 Identity Hub 重新导出账号文件。');
  }
}

async function readAccountText(path: string): Promise<string> {
  const file = await open(path, 'r').catch(() => {
    throw new Error('无法打开账号文件，请确认文件可读取。');
  });
  try {
    const stat = await file.stat().catch(() => {
      throw new Error('无法读取账号文件，请检查文件权限。');
    });
    if (!stat.isFile()) throw new Error('请选择一个账号文件。');
    if (stat.size > maxAccountFileBytes) throw new Error('账号文件超过 32 MiB。');
    const stream = file.createReadStream({ end: maxAccountFileBytes, autoClose: false });
    const buffer = await stream
      .toArray()
      .then((chunks) => Buffer.concat(chunks))
      .catch(() => {
        throw new Error('无法读取账号文件，请检查文件权限。');
      });
    if (buffer.byteLength > maxAccountFileBytes) throw new Error('账号文件超过 32 MiB。');
    return buffer.toString('utf8');
  } finally {
    await file.close();
  }
}

export async function writeAccountFile(path: string, backup: unknown): Promise<void> {
  const contents = JSON.stringify(backup, null, 2) + '\n';
  if (Buffer.byteLength(contents) > maxAccountFileBytes) throw new Error('账号文件超过 32 MiB。');
  const temporary = join(dirname(path), `.identity-hub-${randomUUID()}.tmp`);
  const file = await open(temporary, 'wx').catch(() => {
    throw new Error('无法创建账号文件，请选择可写入的文件夹。');
  });
  try {
    try {
      await file.writeFile(contents, 'utf8');
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } catch {
    await unlink(temporary).catch(() => {});
    throw new Error('无法保存账号文件，请检查可用空间和文件权限。');
  }
}
