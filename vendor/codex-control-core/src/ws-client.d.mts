// Type declarations for ws-client.mjs (Codex Control Core).
export interface AppServerMessage {
  jsonrpc?: string;
  id?: number | string;
  method?: string;
  params?: any;
  result?: any;
  error?: { code?: number; message?: string };
}

export declare class WsClient {
  notifications: string[];
  events?: Array<{ method: string; threadId: string | null; turnId: string | null; turnStatus: string | null }>;
  onNotification: ((msg: AppServerMessage) => void) | null;
  onServerRequest: ((msg: AppServerMessage) => void) | null;
  connect(urlString: string, token: string, timeoutMs?: number): Promise<void>;
  sendJson(obj: Record<string, any>): void;
  call(method: string, params?: Record<string, any>, timeoutMs?: number): Promise<any>;
  respond(id: number | string, result: any): void;
  respondError(id: number | string, error: { code?: number; message: string }): void;
  close(): void;
}

export interface ConnectAppServerOptions {
  url: string;
  token: string;
  clientName?: string;
  clientVersion?: string;
  onNotification?: ((msg: AppServerMessage) => void) | null;
  onServerRequest?: ((msg: AppServerMessage) => void) | null;
}

export declare function connectAppServer(
  opts: ConnectAppServerOptions,
): Promise<{ ws: WsClient; init: any }>;
