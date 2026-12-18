import { useId, useLayoutEffect, useRef, useState } from 'react';
import type { Account, BrowserProfile, LoginMethod, Site, SiteInput } from '../core/types';
import { defaultCheckin } from '../core/checkin-method';
import { isChatflowsSite } from '../core/chatflows';
import { CheckinSettings } from './CheckinSettings';

type Field = 'name' | 'url' | 'identityId' | 'siteId' | 'newProfileName';
type FormError = { message: string; field?: Field };

export function AddConnection({
  mode,
  site,
  sites = [],
  profiles = [],
  accounts = [],
  profileId,
  done,
  cancel,
}: {
  mode: 'site' | 'account' | 'profile';
  site?: Site;
  sites?: Site[];
  profiles?: BrowserProfile[];
  accounts?: Account[];
  profileId?: string;
  done: (id: string) => Promise<void>;
  cancel: () => void;
}) {
  const [name, setName] = useState('');
  const [identityId, setIdentityId] = useState(profileId ?? '');
  const [newProfileName, setNewProfileName] = useState('');
  const [siteId, setSiteId] = useState(site?.id ?? '');
  const target = site ?? sites.find((s) => s.id === siteId);
  const profile = profiles.find((p) => p.id === profileId);
  const nameLabel = { site: '站点名称', profile: '身份名称', account: '账号备注' }[mode];
  const [url, setUrl] = useState('');
  const [kind, setKind] = useState<SiteInput['kind']>('new-api');
  const [timezone, setTimezone] = useState('Asia/Shanghai');
  const [login, setLogin] = useState<LoginMethod>('manual');
  const [checkin, setCheckin] = useState({ ...defaultCheckin });
  const [manualOnly, setManualOnly] = useState(false);
  const [error, setError] = useState<FormError | null>(null);
  const [busy, setBusy] = useState(false);
  const errorRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const errorId = useId();
  useLayoutEffect(() => {
    const form = formRef.current!;
    const opener = document.activeElement;
    form.querySelector<HTMLElement>('input, select')?.focus();
    return () => {
      if (
        opener instanceof HTMLElement &&
        opener.isConnected &&
        (form.contains(document.activeElement) || document.activeElement === document.body)
      )
        opener.focus();
    };
  }, []);
  useLayoutEffect(() => {
    if (!error) return;
    const target = error.field
      ? formRef.current?.elements.namedItem(error.field)
      : errorRef.current;
    if (target instanceof HTMLElement) target.focus();
  }, [error]);
  function fieldProps(field: Field) {
    const invalid = error?.field === field;
    return {
      name: field,
      'aria-invalid': invalid || undefined,
      'aria-describedby': invalid ? errorId : undefined,
    };
  }
  function fieldError(field: Field) {
    if (error?.field === field)
      return (
        <span id={errorId} className="field-error" role="alert">
          {error.message}
        </span>
      );
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    const invalid = formRef.current?.querySelector<HTMLInputElement | HTMLSelectElement>(
      'input:invalid, select:invalid',
    );
    if (invalid) {
      const field = invalid.name as Field;
      const requiredPrompt = {
        name: `请填写${nameLabel}。`,
        url: '请填写网站地址。',
        identityId: '请选择浏览器身份。',
        siteId: '请选择要关联的站点。',
        newProfileName: '请填写新身份名称。',
      };
      setError({
        field,
        message: invalid.validity.valueMissing
          ? requiredPrompt[field]
          : field === 'url'
            ? '请输入完整网址，例如 https://example.com/console。'
            : invalid.validationMessage,
      });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const id =
        mode === 'site'
          ? await window.hub.addSite({ name, url, kind, timezone })
          : mode === 'profile'
            ? await window.hub.addProfile(name)
            : await window.hub.addAccount({
                siteId,
                name,
                loginMethod: login,
                checkin,
                manualOnly,
                ...(identityId === 'new' ? { newProfileName } : { identityId }),
              });
      await done(id);
    } catch (e) {
      const message =
        e instanceof Error
          ? e.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
          : String(e);
      let field: Field | undefined;
      if (/同名浏览器身份|身份名称/.test(message))
        field = mode === 'account' ? 'newProfileName' : 'name';
      else if (/站点名称|账号名称/.test(message)) field = 'name';
      else if (mode === 'site' && /网站地址|镜像已经存在/.test(message)) field = 'url';
      else if (
        mode === 'account' &&
        /请选择有效的浏览器身份|已关联该站点|已有归档账号/.test(message)
      )
        field = site ? 'identityId' : 'siteId';
      setError({ field, message });
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="connection-form"
      ref={formRef}
      noValidate
      onSubmit={submit}
      onChange={(e) => {
        const changed = e.target.getAttribute('name');
        if (
          error &&
          (!error.field ||
            changed === error.field ||
            (error.field === 'newProfileName' && changed === 'identityId'))
        )
          setError(null);
      }}
    >
      <div>
        <h2>
          {mode === 'site'
            ? '添加站点'
            : mode === 'profile'
              ? '新建浏览器身份'
              : site
                ? `为 ${site.name} 添加账号`
                : `为「${profile?.name}」关联站点`}
        </h2>
        <p>
          {mode === 'site'
            ? '填写网站的登录或控制台地址，保存后即可关联浏览器身份。'
            : mode === 'profile'
              ? '这个身份可以关联多个站点，单独保存浏览器登录状态。'
              : '每个身份在同一站点可关联一个账号。使用同站的另一个账号时，请选择另一个身份。'}
        </p>
      </div>
      {error && !error.field && (
        <div role="alert" tabIndex={-1} ref={errorRef} className="message error">
          {error.message}
        </div>
      )}
      <div className="connection-fields">
        {mode === 'account' &&
          (site ? (
            <label>
              浏览器身份
              <select
                {...fieldProps('identityId')}
                aria-label="浏览器身份"
                value={identityId}
                required
                onChange={(e) => setIdentityId(e.target.value)}
              >
                <option value="" disabled>
                  选择登录使用的身份
                </option>
                {profiles.map((p) => {
                  const linked = accounts.find((a) => a.siteId === siteId && a.identityId === p.id);
                  return (
                    <option key={p.id} value={p.id} disabled={Boolean(linked)}>
                      {p.name}
                      {linked ? (linked.archivedAt ? '（账号已归档）' : '（已关联）') : ''}
                    </option>
                  );
                })}
                <option value="new">新建浏览器身份…</option>
              </select>
              {fieldError('identityId')}
            </label>
          ) : (
            <label>
              关联站点
              <select
                {...fieldProps('siteId')}
                aria-label="关联站点"
                value={siteId}
                required
                onChange={(e) => {
                  setSiteId(e.target.value);
                  setCheckin({ ...defaultCheckin });
                }}
              >
                <option value="" disabled>
                  选择站点
                </option>
                {sites
                  .filter((s) => s.kind !== 'demo')
                  .map((s) => {
                    const linked = accounts.find(
                      (a) => a.siteId === s.id && a.identityId === profileId,
                    );
                    return (
                      <option key={s.id} value={s.id} disabled={Boolean(linked)}>
                        {s.name}
                        {linked ? (linked.archivedAt ? '（账号已归档）' : '（已关联）') : ''}
                      </option>
                    );
                  })}
              </select>
              {fieldError('siteId')}
            </label>
          ))}
        {mode === 'account' && identityId === 'new' && (
          <label>
            新身份名称
            <input
              {...fieldProps('newProfileName')}
              aria-label="新身份名称"
              required
              maxLength={60}
              value={newProfileName}
              onChange={(e) => setNewProfileName(e.target.value)}
              placeholder="例如：个人开发"
            />
            {fieldError('newProfileName')}
          </label>
        )}
        <label>
          {nameLabel}
          <input
            {...fieldProps('name')}
            aria-label={nameLabel}
            value={name}
            onChange={(e) => setName(e.target.value)}
            required
            maxLength={60}
            placeholder={
              mode === 'site'
                ? '例如：我的 New API'
                : mode === 'profile'
                  ? '例如：个人开发'
                  : '用于识别此站点的账号'
            }
          />
          {fieldError('name')}
        </label>
        {mode === 'site' ? (
          <>
            <label>
              网站地址
              <input
                {...fieldProps('url')}
                aria-label="网站地址"
                type="url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                required
                placeholder="https://example.com/console"
              />
              {fieldError('url')}
            </label>
            <label>
              站点类型
              <select value={kind} onChange={(e) => setKind(e.target.value as SiteInput['kind'])}>
                <option value="new-api">标准 New API</option>
                <option value="manual">仅管理独立浏览器环境</option>
              </select>
            </label>
            <label>
              站点日期时区
              <select value={timezone} onChange={(e) => setTimezone(e.target.value)}>
                <option value="Asia/Shanghai">北京时间 UTC+8</option>
                <option value="UTC">UTC</option>
                <option value="America/New_York">America/New_York</option>
              </select>
            </label>
          </>
        ) : (
          mode === 'account' && (
            <label>
              登录方式
              <select
                aria-label="登录方式"
                value={login}
                onChange={(e) => setLogin(e.target.value as LoginMethod)}
              >
                <option value="manual">账号密码 / 手动登录</option>
                <option value="linuxdo">Linux DO</option>
                <option value="github">GitHub</option>
              </select>
            </label>
          )
        )}
        {mode === 'account' && target && (
          <CheckinSettings
            site={target}
            login={login}
            value={checkin}
            manualOnly={manualOnly}
            change={setCheckin}
            changeManualOnly={setManualOnly}
            disabled={busy}
          />
        )}
      </div>
      {mode === 'account' && !isChatflowsSite(target) && (
        <p className="helper">
          密码只在原站页面输入。
          {checkin.method === 'refresh'
            ? '关闭窗口时从站点入口开始，已打开的本站窗口可刷新当前页。'
            : '登录并核验绑定后，关闭身份窗口即可参与自动签到。'}
        </p>
      )}
      <div className="form-buttons">
        <button className="button primary" disabled={busy} type="submit">
          {busy
            ? '正在保存…'
            : mode === 'site'
              ? '保存站点'
              : mode === 'profile'
                ? '创建身份'
                : '关联账号'}
        </button>
        <button className="button secondary" disabled={busy} onClick={cancel} type="button">
          取消
        </button>
      </div>
    </form>
  );
}
