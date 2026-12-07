export type UsageWindow = { usedPercent: number; minutes: number | null; resetsAt: number | null };
export type UsageLimit = { id: string; name: string; windows: UsageWindow[] };

export type AccountUsage = {
  account: { type: 'chatgpt' | 'apiKey' | 'other'; plan?: string } | null;
  limits: UsageLimit[];
  credits?: { unlimited: boolean; balance?: string };
  capturedAt: number;
};

export type ChatTokenUsage = {
  total: number;
  input?: number;
  cachedInput?: number;
  output?: number;
  reasoningOutput?: number;
  context?: number;
  contextWindow?: number;
};

export type ApiSpend =
  | { status: 'not-configured' | 'unavailable' }
  | { status: 'ready'; scope: 'organization' | 'project'; capturedAt: number; amounts: {
    currency: string; today: number; sevenDays: number; monthToDate: number;
  }[] };

export type UsageOverview = { account: AccountUsage | null; chat: ChatTokenUsage | null; apiSpend: ApiSpend };
