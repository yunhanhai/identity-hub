import type { Session } from 'electron';

export async function flushSessionStorage(browserSession: Session): Promise<void> {
  browserSession.flushStorageData();
  await browserSession.cookies.flushStore();
}
