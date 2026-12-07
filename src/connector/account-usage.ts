import type { AccountUsage, UsageLimit, UsageWindow } from '../shared/usage.js';

type WireValue = Record<string, any>;
type Rpc = (method: string, params: Record<string, unknown>) => Promise<WireValue>;

function windowValue(raw: WireValue | null | undefined): UsageWindow | null {
  if (!raw || typeof raw.usedPercent !== 'number' || !Number.isFinite(raw.usedPercent)) return null;
  return {
    usedPercent: Math.max(0, Math.min(100, raw.usedPercent)),
    minutes: Number.isSafeInteger(raw.windowDurationMins) && raw.windowDurationMins > 0 ? raw.windowDurationMins : null,
    resetsAt: Number.isSafeInteger(raw.resetsAt) && raw.resetsAt > 0 && raw.resetsAt < 10 ** 11 ? raw.resetsAt * 1000 : null,
  };
}

function safeLabel(value: unknown) {
  return typeof value === 'string' && /^[a-zA-Z0-9 _.-]{1,60}$/.test(value) ? value.trim() : '';
}

export function normalizeAccountUsage(accountResult: WireValue, limitResult: WireValue, capturedAt: number): AccountUsage {
  const account = accountResult.account;
  const plan = safeLabel(account?.planType);
  const limitsById = Object.entries(limitResult.rateLimitsByLimitId ?? {}) as [string, WireValue][];
  const snapshots = limitsById.length ? limitsById : limitResult.rateLimits ? [['codex', limitResult.rateLimits] as const] : [];
  const limits = new Map<string, UsageLimit>();
  let credits: AccountUsage['credits'];
  for (const [id, snapshot] of snapshots.slice(0, 20)) {
    if (!snapshot) continue;
    const actualId = safeLabel(snapshot.limitId) || safeLabel(id) || 'codex';
    const name = safeLabel(snapshot.limitName) || (actualId === 'codex' ? 'Codex' : actualId.replace(/_/g, ' '));
    const windows = [windowValue(snapshot.primary), windowValue(snapshot.secondary)].filter(window => window !== null);
    if (windows.length) limits.set(actualId, { id: actualId, name, windows });
    const balance = snapshot.credits?.balance;
    if (!credits && (snapshot.credits?.hasCredits === true || snapshot.credits?.unlimited === true)) {
      credits = { unlimited: snapshot.credits.unlimited === true,
        ...(typeof balance === 'string' && /^\d{1,15}(?:\.\d{1,8})?$/.test(balance.trim()) ? { balance: balance.trim() } : {}) };
    }
  }
  return {
    account: account ? { type: account.type === 'chatgpt' || account.type === 'apiKey' ? account.type : 'other', ...(plan ? { plan } : {}) } : null,
    limits: [...limits.values()],
    ...(credits ? { credits } : {}),
    capturedAt,
  };
}

export class AccountUsageReader {
  private cached?: AccountUsage;
  private reading?: Promise<AccountUsage>;

  constructor(private readonly rpc: Rpc) {}

  read(): Promise<AccountUsage> {
    if (this.cached && Date.now() - this.cached.capturedAt < 30_000) return Promise.resolve(this.cached);
    if (!this.reading) {
      this.reading = this.load().then(value => { this.cached = value; return value; })
        .finally(() => { this.reading = undefined; });
    }
    return this.reading;
  }

  private async load() {
    const [account, limits] = await Promise.allSettled([
      this.rpc('account/read', { refreshToken: false }),
      this.rpc('account/rateLimits/read', {}),
    ]);
    if (account.status === 'rejected' && limits.status === 'rejected') throw new Error('usage_unavailable');
    return normalizeAccountUsage(account.status === 'fulfilled' ? account.value : {},
      limits.status === 'fulfilled' ? limits.value : {}, Date.now());
  }
}
