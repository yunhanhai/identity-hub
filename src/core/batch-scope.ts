import type { Site } from './types.ts';

export const allRealSites = 'all-real-sites';

export function inBatchScope(site: Site, scope?: string): boolean {
  if (scope === allRealSites) return site.kind !== 'demo';
  return scope === undefined || site.id === scope;
}
