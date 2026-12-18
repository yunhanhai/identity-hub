import { useState } from 'react';
import { ArrowUpRight, Link2, Plus, UserRound } from 'lucide-react';
import { AddConnection } from './AddConnection';
import { isChatflowsSite } from '../core/chatflows';
import type { AccountView, LoginProvider, Snapshot } from '../core/types';

const loginProviders: { id: LoginProvider; name: string }[] = [
  { id: 'linuxdo', name: 'Linux DO' },
  { id: 'github', name: 'GitHub' },
];

export function Profiles({
  snapshot,
  busy,
  reload,
  open,
  openProvider,
  details,
}: {
  snapshot: Snapshot;
  busy: boolean;
  reload: () => Promise<Snapshot>;
  open: (account: AccountView) => void;
  openProvider: (identityId: string, provider: LoginProvider) => void;
  details: (account: AccountView) => void;
}) {
  const [chosen, setChosen] = useState(snapshot.profiles[0]?.id);
  const [form, setForm] = useState<'profile' | 'account' | null>(null);
  const profile = snapshot.profiles.find((p) => p.id === chosen);
  const linked = snapshot.accounts.filter((a) => a.identityId === chosen);
  const hasAvailableSite = snapshot.sites.some(
    (s) => s.kind !== 'demo' && !linked.some((a) => a.siteId === s.id),
  );
  return (
    <>
      <div className="page-heading profile-heading">
        <div>
          <h1>浏览器身份</h1>
          <p>同一身份可以在多个站点复用第三方登录。不同身份可同时打开。</p>
        </div>
        <button className="button secondary" disabled={busy} onClick={() => setForm('profile')}>
          <Plus size={16} />
          新建身份
        </button>
      </div>
      {form === 'profile' && (
        <AddConnection
          mode="profile"
          cancel={() => setForm(null)}
          done={async (id) => {
            await reload();
            setChosen(id);
            setForm(null);
          }}
        />
      )}
      <div className="profile-layout">
        <div className="profile-list" role="group" aria-label="选择浏览器身份">
          {snapshot.profiles.map((p) => (
            <button
              key={p.id}
              className="profile-choice"
              aria-pressed={p.id === chosen}
              onClick={() => {
                setChosen(p.id);
                setForm(null);
              }}
            >
              <UserRound size={17} />
              <span>{p.name}</span>
              <small>{snapshot.accounts.filter((a) => a.identityId === p.id).length} 个站点</small>
            </button>
          ))}
        </div>
        {profile && (
          <section
            className="work-panel profile-sites"
            aria-label={`${profile.name}的登录与关联站点`}
          >
            <div className="profile-section-head">
              <div>
                <h2>{profile.name}</h2>
                <p>关联站点 · {linked.length}</p>
              </div>
              <button
                className="button primary"
                disabled={busy || !hasAvailableSite}
                title={hasAvailableSite ? undefined : '已关联所有站点，可从侧栏添加新站点'}
                onClick={() => setForm('account')}
              >
                <Link2 size={16} />
                关联站点
              </button>
            </div>
            <section className="profile-login" aria-label="第三方登录">
              <div>
                <h3>第三方登录</h3>
                <p>同一身份可同时保留两种登录。</p>
              </div>
              <div className="profile-login-actions">
                {loginProviders.map(({ id, name }) => (
                  <button
                    key={id}
                    type="button"
                    className="button small"
                    disabled={busy}
                    onClick={() => openProvider(profile.id, id)}
                  >
                    {name} 登录
                    <ArrowUpRight size={14} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>
            {form === 'account' && (
              <AddConnection
                key={profile.id}
                mode="account"
                profileId={profile.id}
                profiles={snapshot.profiles}
                sites={snapshot.sites}
                accounts={snapshot.accounts}
                cancel={() => setForm(null)}
                done={async (id) => {
                  const updated = await reload();
                  setForm(null);
                  details(updated.accounts.find((a) => a.id === id)!);
                }}
              />
            )}
            {linked.length ? (
              <ul className="linked-sites">
                {linked.map((a) => {
                  const site = snapshot.sites.find((s) => s.id === a.siteId)!;
                  const isOpen = snapshot.openAccountIds.includes(a.id);
                  const sitePage = isChatflowsSite(site);
                  return (
                    <li key={a.id}>
                      <div>
                        <h3>{site.name}</h3>
                        <p>
                          {a.name} ·{' '}
                          {a.archivedAt
                            ? '已归档'
                            : sitePage
                              ? '原站签到'
                              : a.remoteUserId && !a.needsBinding
                                ? `用户 ${a.remoteUserId}`
                                : '待核验'}
                        </p>
                      </div>
                      <div className="linked-actions">
                        <button
                          className="text-button"
                          data-detail-id={a.id}
                          onClick={() => details(a)}
                        >
                          账号详情
                        </button>
                        <button
                          className="button small"
                          disabled={busy || Boolean(a.archivedAt)}
                          aria-label={`${isOpen ? '返回' : '打开'} ${site.name}`}
                          onClick={() => open(a)}
                        >
                          {isOpen ? '返回网站' : sitePage ? '打开签到页' : '打开网站'}
                          <ArrowUpRight size={14} />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            ) : (
              !form && (
                <div className="profile-empty">
                  <Link2 size={24} />
                  <h3>此身份还没有站点</h3>
                  <p>关联第一个站点后，就可以用「{profile.name}」打开它。</p>
                </div>
              )
            )}
          </section>
        )}
      </div>
    </>
  );
}
