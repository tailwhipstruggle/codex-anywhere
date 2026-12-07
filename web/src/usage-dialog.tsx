import { useCallback, useEffect, useRef, useState } from 'react';
import type { ApiSpend, UsageOverview } from '../../src/shared/usage';
import type { BridgeRequest } from './bridge-request-manager';
import { t } from './i18n';

function windowName(minutes: number | null) {
  if (!minutes) return t('用量周期', 'Quota window');
  if (minutes % 1440 === 0) return t(`${minutes / 1440} 天`, `${minutes / 1440}-day window`);
  if (minutes % 60 === 0) return t(`${minutes / 60} 小时`, `${minutes / 60}-hour window`);
  return t(`${minutes} 分钟`, `${minutes}-minute window`);
}

function accountName(account: NonNullable<UsageOverview['account']>['account']) {
  if (!account) return '';
  if (account.type === 'apiKey') return 'API key';
  if (account.type !== 'chatgpt') return '';
  if (!account.plan) return 'ChatGPT';
  const plan = account.plan === 'prolite' ? 'Pro Lite' : account.plan.replace(/[_-]/g, ' ')
    .replace(/\b[a-z]/g, letter => letter.toUpperCase());
  return `ChatGPT ${plan}`;
}

function ApiSpendSection({ spend }: { spend: ApiSpend }) {
  if (spend.status === 'not-configured') return <p>{t('需要为此连接器配置 OpenAI API 账单访问。', 'Connect OpenAI API billing on this connector to see billed spend.')}</p>;
  if (spend.status !== 'ready') return <p>{t('暂时无法读取 API 账单。', 'API billing data is temporarily unavailable.')}</p>;
  if (!spend.amounts.length) return <p>{t('该时间段未报告费用。', 'No charges reported for this period.')}</p>;
  const values = [
    { key: 'today', label: t('今天', 'Today') },
    { key: 'sevenDays', label: t('过去 7 天', 'Last 7 days') },
    { key: 'monthToDate', label: t('本月至今', 'Month to date') },
  ] as const;
  return <>
    <p>{spend.scope === 'project' ? t('OpenAI API 项目 · UTC', 'OpenAI API project · UTC') : t('OpenAI API 组织 · UTC', 'OpenAI API organization · UTC')}</p>
    <dl className="usage-metrics">
      {values.map(({ key, label }) => <div key={key}><dt>{label}</dt><dd>{spend.amounts.map(amount =>
        new Intl.NumberFormat(undefined, { style: 'currency', currency: amount.currency, maximumFractionDigits: 4 }).format(amount[key]),
      ).join(' · ')}</dd></div>)}
    </dl>
  </>;
}

export function UsageDialog({ threadId, online, request, close }: {
  threadId: string | null; online: boolean; request: BridgeRequest; close(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [usage, setUsage] = useState<UsageOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const loadingRequest = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    loadingRequest.current?.abort();
    const controller = new AbortController();
    loadingRequest.current = controller;
    setLoading(true);
    setFailed(false);
    try {
      const data = await request<UsageOverview>('usage.read', { threadId }, { signal: controller.signal, timeoutMs: 36_000 });
      if (!controller.signal.aborted) setUsage(data);
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [request, threadId]);

  useEffect(() => {
    const current = dialog.current;
    current?.showModal();
    return () => { current?.close(); };
  }, []);

  useEffect(() => {
    if (online) void load();
    else setLoading(false);
    return () => { loadingRequest.current?.abort(); };
  }, [online, load]);

  const displayAccount = accountName(usage?.account?.account ?? null);
  const chat = usage?.chat;
  const chatMetrics = chat ? [
    [t('总计', 'Total'), chat.total], [t('输入', 'Input'), chat.input],
    [t('缓存输入', 'Cached input'), chat.cachedInput], [t('输出', 'Output'), chat.output],
    [t('推理输出', 'Reasoning output'), chat.reasoningOutput],
  ] as const : [];

  return <dialog ref={dialog} className="usage-dialog" aria-labelledby="usage-title" onCancel={event => { event.preventDefault(); close(); }}>
    <header className="usage-heading">
      <h2 id="usage-title">{t('用量', 'Usage')}</h2>
      <button type="button" className="sidebar-tool" onClick={close} aria-label={t('关闭用量', 'Close usage')} autoFocus>×</button>
    </header>
    <div className="usage-body" aria-busy={loading}>
      {!online && <p role="status">{t('执行环境离线', 'Execution environment offline.')}</p>}
      {loading && !usage && <p role="status">{t('正在读取用量…', 'Loading usage…')}</p>}
      {failed && <p role="status">{t('暂时无法读取用量，请刷新。', 'Usage couldn’t be loaded. Try Refresh.')}</p>}
      {usage && <>
        <section>
          <h3>{t('Codex 用量上限', 'Codex allowance')}</h3>
          {displayAccount && <p>{displayAccount}</p>}
          {usage.account?.limits.length ? usage.account.limits.map(limit => <div key={limit.id} className="usage-limit">
            {usage.account!.limits.length > 1 && <strong>{limit.name}</strong>}
            {limit.windows.map((window, index) => {
              const remaining = 100 - window.usedPercent;
              const name = windowName(window.minutes);
              return <div key={`${window.minutes}:${index}`} className="usage-window">
                <span>{name}</span><b>{remaining.toLocaleString(undefined, { maximumFractionDigits: 1 })}% {t('剩余', 'left')}</b>
                <progress value={remaining} max={100} aria-label={name} />
                {window.resetsAt && <small>{t('重置时间', 'Resets')} {new Date(window.resetsAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</small>}
              </div>;
            })}
          </div>) : <p>{t('此账户暂无可用的 Codex 限额数据。', 'Codex allowance is unavailable for this account.')}</p>}
          {usage.account?.credits && (usage.account.credits.unlimited || usage.account.credits.balance !== undefined) && <p>
            {t('Codex 积分', 'Codex credits')}&nbsp;{usage.account.credits.unlimited ? t('无限', 'Unlimited') : usage.account.credits.balance}
          </p>}
        </section>
        {threadId && <section>
          <h3>{t('当前会话的 Token', 'Tokens in this chat')}</h3>
          {chat ? <>
            <dl className="usage-metrics">
              {chatMetrics.map(([label, value]) => value !== undefined && <div key={label}><dt>{label}</dt><dd>{value.toLocaleString()}</dd></div>)}
            </dl>
            {chat.context !== undefined && chat.contextWindow && <p>{t('上下文', 'Context')} {chat.context.toLocaleString()} / {chat.contextWindow.toLocaleString()}</p>}
          </> : <p>{t('此会话尚无可用的 Token 数据。', 'Token totals are unavailable for this chat.')}</p>}
        </section>}
        <section>
          <h3>{t('API 费用', 'Billed API spend')}</h3>
          <ApiSpendSection spend={usage.apiSpend} />
        </section>
      </>}
    </div>
    <footer className="usage-footer">
      {usage?.account?.capturedAt && <small>{t('用量更新时间', 'Allowance checked')} {new Date(usage.account.capturedAt).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</small>}
      <button className="sidebar-tool usage-refresh" type="button" onClick={() => void load()} disabled={loading || !online}>{loading ? t('正在刷新…', 'Refreshing…') : t('刷新', 'Refresh')}</button>
    </footer>
  </dialog>;
}
