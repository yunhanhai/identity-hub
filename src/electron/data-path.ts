import { resolve } from 'node:path';

interface DataRootOptions {
  appPath: string;
  appDataPath: string;
  isPackaged: boolean;
  override?: string;
}

export function resolveDataRoot(options: DataRootOptions): string {
  if (options.override !== undefined) return resolve(options.override);
  if (options.isPackaged) return resolve(options.appDataPath, 'Identity Hub', 'runtime');
  return resolve(options.appPath, '..', 'runtime');
}
