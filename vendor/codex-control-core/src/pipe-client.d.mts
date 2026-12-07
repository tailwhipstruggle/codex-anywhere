// Type declarations for pipe-client.mjs (Codex Control Core).
export declare const MAX_FRAME_BYTES: number;

export declare function encodeFrame(obj: Record<string, unknown>): Buffer;

export declare class FrameReader {
  constructor(maxBytes?: number);
  clear(): void;
  push(chunk: Buffer, consume: (body: Buffer) => boolean): void;
}

export declare class PipeClient {
  constructor(path: string);
  readonly path: string;
  tools: Map<string, Record<string, any>>;
  connect(timeoutMs: number): Promise<void>;
  request(method: string, params: Record<string, any>, timeoutMs?: number): Promise<any>;
  probe(timeoutMs?: number): Promise<boolean>;
  callTool(tool: string, args: Record<string, any>, callerThreadId: string, timeoutMs?: number): Promise<any>;
  close(): void;
}

export declare function parsePayload(result: any): Record<string, any> | null;

export declare function discoverAppToolsPipe(): Promise<{ client: PipeClient; pipeName: string }>;

export declare function callToolRaw(
  client: PipeClient,
  tool: string,
  args: Record<string, any>,
  callerThreadId: string,
  timeoutMs?: number,
): Promise<{ success: boolean | null; resultKeys: string[]; payload: Record<string, any> | null; raw: string }>;
