import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { seedState } from './seed.ts';
import type { Repository, State } from './types.ts';
import { migrateState } from './sites.ts';
import { dayKey } from './health.ts';
import { maxSiteGapSeconds } from './schedule-time.ts';

export class SqliteRepository implements Repository {
  db: DatabaseSync;
  state: State;
  constructor(path: string) {
    mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec(
      'PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS state (id INTEGER PRIMARY KEY CHECK(id=1), payload TEXT NOT NULL);',
    );
    const row = this.db.prepare('SELECT payload FROM state WHERE id=1').get() as
      { payload: string } | undefined;
    this.state = row ? JSON.parse(row.payload) : seedState();
    migrateState(this.state);
    const today = dayKey();
    for (const batch of this.state.batches) {
      if (batch.status !== 'running' && !(batch.status === 'interrupted' && batch.siteReadyAt))
        continue;
      const resumeToday = batch.siteReadyAt && dayKey(new Date(batch.createdAt)) === today;
      delete batch.nextStartAt;
      batch.status = 'interrupted';
      batch.finishedAt ??= new Date().toISOString();
      for (const item of batch.items) {
        if (item.status === 'running') {
          item.status = 'unknown';
          item.message = '应用中断，先核实签到状态';
          const account = this.state.accounts.find((a) => a.id === item.accountId);
          if (account) {
            account.block = 'uncertain';
            account.message = item.message;
            if (batch.siteReadyAt)
              batch.siteReadyAt[account.siteId] = Math.max(
                batch.siteReadyAt[account.siteId] ?? 0,
                Date.now() + maxSiteGapSeconds * 1000,
              );
          }
        } else if (item.status === 'queued') {
          if (!resumeToday) item.status = 'skipped';
          item.message = resumeToday
            ? this.state.scheduledPausedDay === today
              ? '今日计划已暂停，等待手动恢复'
              : '等待恢复今日计划'
            : '应用退出前尚未执行';
        }
      }
    }
    this.save();
  }
  save(): void {
    const batches = this.state.batches;
    if (batches.length > 40) {
      // Keep the daily plan available for same-day catch-up after manual runs.
      const today = dayKey();
      const daily = batches.findLast(
        (b) => b.mode === 'scheduled' && b.siteReadyAt && dayKey(new Date(b.createdAt)) === today,
      );
      const recent = batches.slice(-40);
      this.state.batches = daily && !recent.includes(daily) ? [daily, ...recent.slice(1)] : recent;
    }
    this.db
      .prepare(
        'INSERT INTO state(id,payload) VALUES(1,?) ON CONFLICT(id) DO UPDATE SET payload=excluded.payload',
      )
      .run(JSON.stringify(this.state));
  }
  close(): void {
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    this.db.close();
  }
}
