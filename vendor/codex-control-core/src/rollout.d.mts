// Type declarations for rollout.mjs (Codex Control Core).
export declare function findRollout(threadId: string): Promise<string | null>;

export declare function textOf(content: unknown): string;

export interface RolloutSummary {
  found: boolean;
  path?: string;
  bytes?: number;
  compressed?: boolean;
  parsed?: boolean;
  note?: string;
  lines?: number;
  byType?: Record<string, number>;
  turnContexts?: number;
  messagesByRole?: Record<string, number>;
  userMessages?: number;
  assistantMessages?: number;
  firstUserText?: string | null;
  lastAssistantText?: string | null;
  sessionMeta?: { id: string | null; cwd: string | null; timestamp: string | null; originator: string | null } | null;
  firstTimestamp?: string | null;
  lastTimestamp?: string | null;
}

export declare function rolloutSummary(threadId: string): Promise<RolloutSummary>;
