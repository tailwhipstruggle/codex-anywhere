import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { appendFile, mkdir, open, realpath, stat } from 'node:fs/promises';
import type { FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import {
  basename, dirname, isAbsolute, join, resolve, win32,
} from 'node:path';
import { secretMatches } from '../shared/protocol.js';
import { fileTypeFromBuffer } from 'file-type';
import { localVideoMimeType } from '../shared/local-video.js';
import { describeTextPreviewFile } from '../shared/text-preview.js';
import { isPathWithinRoot } from './path-policy.js';
import { decodePreviewText, fileSnapshot, readBoundedFile, sameFileSnapshot, type FileSnapshot } from './bounded-file.js';

export const DOWNLOAD_CHUNK_BYTES = 384 * 1024;
export const MAX_MARKDOWN_PREVIEW_BYTES = 2 * 1024 * 1024;
export const MAX_TEXT_PREVIEW_BYTES = MAX_MARKDOWN_PREVIEW_BYTES;
const DOWNLOAD_SESSION_TTL_MS = 30 * 60_000;
const DEFAULT_RATE_WINDOW_MS = 10_000;
const DEFAULT_MAX_CHUNKS_PER_WINDOW = 200;
const MAX_AUDIT_BYTES = 1024 * 1024;

type DownloadPayload = Record<string, any>;
type DownloadManagerOptions = {
  clock?: () => number;
  ttlMs?: number;
  rateWindowMs?: number;
  maxChunksPerWindow?: number;
  auditPath?: string | null;
  allowedRoots?: unknown[];
  allowAnyFileDownload?: boolean;
};
type DownloadChunk = {
  offset: number;
  nextOffset: number;
  done: boolean;
  data: string;
};
type DownloadSession = {
  kind: 'download' | 'video';
  id: string;
  token: string;
  clientId: string;
  path: string;
  handle: FileHandle | null;
  name: string;
  snapshot: FileSnapshot;
  nextOffset: number;
  expiresAt: number;
  busy: boolean;
  completed: boolean;
  lastChunk: DownloadChunk | null;
};
type ClientRate = { windowStartedAt: number; chunks: number };

export class DownloadManager {
  clock: () => number;
  ttlMs: number;
  rateWindowMs: number;
  maxChunksPerWindow: number;
  auditPath: string | null;
  allowedRoots: string[];
  allowAnyFileDownload: boolean;
  sessions: Map<string, DownloadSession>;
  clientRates: Map<string, ClientRate>;
  private readonly openingClients = new Set<string>();
  private closed = false;

  constructor(options: DownloadManagerOptions = {}) {
    this.clock = options.clock || (() => Date.now());
    this.ttlMs = positiveInteger(options.ttlMs, DOWNLOAD_SESSION_TTL_MS);
    this.rateWindowMs = positiveInteger(options.rateWindowMs, DEFAULT_RATE_WINDOW_MS);
    this.maxChunksPerWindow = positiveInteger(
      options.maxChunksPerWindow,
      DEFAULT_MAX_CHUNKS_PER_WINDOW,
    );
    this.auditPath = options.auditPath === undefined ? defaultAuditPath() : options.auditPath;
    this.allowedRoots = Array.isArray(options.allowedRoots)
      ? options.allowedRoots.map(resolveDownloadPath)
      : [];
    this.allowAnyFileDownload = options.allowAnyFileDownload === true;
    this.sessions = new Map();
    this.clientRates = new Map();
  }

  async open(payload: DownloadPayload, clientId: unknown, kind: DownloadSession['kind'] = 'download') {
    const owner = requireClientId(clientId);
    if (payload?.confirmed !== true) throw new Error('download_confirmation_required');
    if (this.closed) throw new Error('download_manager_closed');
    const opening = `${kind}:${owner}`;
    if (this.openingClients.has(opening)) throw new Error('download_in_progress');
    this.openingClients.add(opening);
    try { return await this.#open(payload, owner, kind); }
    finally { this.openingClients.delete(opening); }
  }

  async #open(payload: DownloadPayload, owner: string, kind: DownloadSession['kind']) {
    await this.#pruneExpired();
    if (kind === 'download') await this.#revokeClientSessions(owner, 'replaced');
    else if ([...this.sessions.values()].filter(session => session.clientId === owner && session.kind === 'video').length >= 4) {
      throw new Error('video_preview_limit');
    }

    const requestedPath = resolveDownloadPath(payload?.path);
    const path = await canonicalDownloadPath(requestedPath);
    const unrestrictedDownload = kind === 'download' && this.allowAnyFileDownload;
    if (!unrestrictedDownload && !await pathAllowedByRoots(path, this.allowedRoots)) {
      throw new Error(kind === 'video' ? 'video_preview_path_not_allowed' : 'download_path_not_allowed');
    }
    const handle = await open(path, 'r').catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('download_file_not_found');
      throw error;
    });
    let stats, mimeType: string | null = null;
    try {
      stats = await handle.stat();
      if (!stats.isFile()) throw new Error('download_not_a_file');
      if (kind === 'video') {
        mimeType = localVideoMimeType(fileName(path));
        if (!mimeType || localVideoMimeType(fileName(requestedPath)) !== mimeType) throw new Error('video_preview_type_invalid');
        const header = Buffer.alloc(Math.min(4100, stats.size));
        const { bytesRead } = await handle.read(header, 0, header.length, 0);
        const detected = await fileTypeFromBuffer(header.subarray(0, bytesRead)).catch(() => undefined);
        if (detected?.mime !== mimeType && !(mimeType === 'video/mp4' && detected?.mime === 'video/x-m4v')) {
          throw new Error('video_preview_type_invalid');
        }
        if (!sameFileSnapshot(fileSnapshot(stats), fileSnapshot(await handle.stat()))) throw new Error('download_file_changed');
      }
      if (this.closed) throw new Error('download_manager_closed');
    } catch (error) {
      await handle.close().catch(() => {});
      throw error;
    }

    const now = this.clock();
    const session = {
      id: randomUUID(),
      kind,
      token: randomBytes(32).toString('base64url'),
      clientId: owner,
      path,
      handle,
      name: fileName(path),
      snapshot: fileSnapshot(stats),
      nextOffset: 0,
      expiresAt: now + this.ttlMs,
      busy: false,
      completed: false,
      lastChunk: null,
    };
    this.sessions.set(session.id, session);
    await this.#audit('opened', session);
    if (this.closed) throw new Error('download_manager_closed');
    return {
      downloadId: session.id,
      downloadToken: session.token,
      name: session.name,
      size: session.snapshot.size,
      ...(mimeType ? { mimeType } : {}),
    };
  }

  async read(payload: DownloadPayload, clientId: unknown) {
    await this.#pruneExpired();
    const session = this.#authorize(payload, clientId, 'download');
    if (session.busy) throw new Error('download_in_progress');
    session.busy = true;
    try {
      return await this.#readSession(session, payload);
    } finally {
      session.busy = false;
    }
  }

  async readVideo(payload: DownloadPayload, clientId: unknown) {
    await this.#pruneExpired();
    const session = this.#authorize(payload, clientId, 'video');
    const { offset, length } = payload;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset >= session.snapshot.size
      || !Number.isSafeInteger(length) || length < 1 || length > DOWNLOAD_CHUNK_BYTES) throw new Error('video_range_invalid');
    if (session.busy || !session.handle) throw new Error('download_in_progress');
    session.busy = true;
    try {
      this.#consumeRateLimit(session);
      const bytes = await this.#readChunk(session, offset, Math.min(length, session.snapshot.size - offset));
      session.expiresAt = this.clock() + this.ttlMs;
      return { offset, data: bytes.toString('base64') };
    } finally { session.busy = false; }
  }

  async readMarkdown(payload: DownloadPayload) {
    const requestedPath = resolveDownloadPath(payload?.path);
    if (!/\.(?:md|markdown)$/i.test(fileName(requestedPath))) {
      throw new Error('markdown_preview_type_not_allowed');
    }
    const document = await this.#readTextFile(requestedPath, 'markdown_preview');
    if (!/\.(?:md|markdown)$/i.test(document.name)) {
      throw new Error('markdown_preview_type_not_allowed');
    }
    return document;
  }

  async readText(payload: DownloadPayload) {
    const requestedPath = resolveDownloadPath(payload?.path);
    if (!describeTextPreviewFile(fileName(requestedPath))) {
      throw new Error('text_preview_type_not_allowed');
    }
    const document = await this.#readTextFile(requestedPath, 'text_preview');
    const descriptor = describeTextPreviewFile(document.name);
    if (!descriptor) throw new Error('text_preview_type_not_allowed');
    return { ...document, ...descriptor };
  }

  async #readTextFile(requestedPath: string, errorPrefix: string) {
    const path = await canonicalDownloadPath(requestedPath).catch((error) => {
      if (error instanceof Error && error.message === 'download_file_not_found') {
        throw new Error(`${errorPrefix}_not_found`);
      }
      throw error;
    });
    if (!await pathAllowedByRoots(path, this.allowedRoots)) throw new Error(`${errorPrefix}_path_not_allowed`);
    const handle = await open(path, 'r').catch((error) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error(`${errorPrefix}_not_found`);
      throw error;
    });
    try {
      const bytes = await readBoundedFile(handle, MAX_TEXT_PREVIEW_BYTES, errorPrefix);
      const content = decodePreviewText(bytes, errorPrefix);
      return { name: fileName(path), size: bytes.length, content };
    } finally {
      await handle.close().catch(() => {});
    }
  }

  async #readSession(session: DownloadSession, payload: DownloadPayload) {
    const offset = Number(payload?.offset);
    if (!Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('download_offset_invalid');
    }
    this.#consumeRateLimit(session);
    if (session.lastChunk?.offset === offset) return session.lastChunk;
    if (session.completed || offset !== session.nextOffset || !session.handle) {
      throw new Error('download_offset_invalid');
    }

    const length = Math.min(DOWNLOAD_CHUNK_BYTES, session.snapshot.size - offset);
    if (length === 0) {
      await this.#checkSnapshot(session);
      const result = { offset, nextOffset: offset, done: true, data: '' };
      session.lastChunk = result;
      await this.#complete(session);
      return result;
    }

    const buffer = await this.#readChunk(session, offset, length);
    session.nextOffset = offset + buffer.length;
    session.expiresAt = this.clock() + this.ttlMs;
    const done = session.nextOffset >= session.snapshot.size;
    const result = {
      offset,
      nextOffset: session.nextOffset,
      done,
      data: buffer.toString('base64'),
    };
    session.lastChunk = result;
    if (done) await this.#complete(session);
    return result;
  }

  async #checkSnapshot(session: DownloadSession) {
    if (!session.handle || !sameFileSnapshot(session.snapshot, fileSnapshot(await session.handle.stat()))) {
      await this.#finish(session, 'file_changed');
      throw new Error('download_file_changed');
    }
  }

  async #readChunk(session: DownloadSession, offset: number, length: number) {
    await this.#checkSnapshot(session);
    const buffer = Buffer.allocUnsafe(length);
    const { bytesRead } = await session.handle!.read(buffer, 0, length, offset);
    await this.#checkSnapshot(session);
    if (bytesRead <= 0) {
      await this.#finish(session, 'read_failed');
      throw new Error('download_read_failed');
    }
    return buffer.subarray(0, bytesRead);
  }

  async close(payload: DownloadPayload, clientId: unknown) {
    await this.#pruneExpired();
    const session = this.#authorize(payload, clientId);
    if (session.busy) throw new Error('download_in_progress');
    await this.#finish(session, session.completed ? 'closed' : 'canceled');
    return { closed: true };
  }

  async closeAll() {
    this.closed = true;
    await Promise.all([...this.sessions.values()].map((session) => this.#finish(session, 'shutdown')));
    this.clientRates.clear();
  }

  #authorize(payload: DownloadPayload, clientId: unknown, kind?: DownloadSession['kind']) {
    const session = this.sessions.get(String(payload?.downloadId || ''));
    if (!session || (kind && session.kind !== kind)) throw new Error('download_capability_invalid');
    const owner = requireClientId(clientId);
    if (session.clientId !== owner || !secretMatches(payload?.downloadToken, session.token)) {
      throw new Error('download_capability_invalid');
    }
    return session;
  }

  #consumeRateLimit(session: DownloadSession) {
    const now = this.clock();
    let rate = this.clientRates.get(session.clientId);
    if (!rate || now - rate.windowStartedAt >= this.rateWindowMs) {
      rate = { windowStartedAt: now, chunks: 0 };
      this.clientRates.set(session.clientId, rate);
    }
    rate.chunks += 1;
    if (rate.chunks > this.maxChunksPerWindow) throw new Error('download_rate_limited');
  }

  async #pruneExpired() {
    const now = this.clock();
    const expired = [...this.sessions.values()].filter((session) => !session.busy && session.expiresAt <= now);
    await Promise.all(expired.map((session) => this.#finish(session, 'expired')));
    for (const [clientId, rate] of this.clientRates) {
      if (now - rate.windowStartedAt >= this.rateWindowMs) this.clientRates.delete(clientId);
    }
  }

  async #revokeClientSessions(clientId: string, reason: string) {
    const previous = [...this.sessions.values()].filter((session) => session.clientId === clientId && session.kind === 'download');
    if (previous.some((session) => session.busy)) throw new Error('download_in_progress');
    await Promise.all(previous.map((session) => this.#finish(session, reason)));
  }

  async #finish(session: DownloadSession, event: string) {
    if (this.sessions.get(session.id) !== session) return;
    this.sessions.delete(session.id);
    await session.handle?.close().catch(() => {});
    session.handle = null;
    await this.#audit(event, session);
  }

  async #complete(session: DownloadSession) {
    if (session.completed) return;
    session.completed = true;
    session.expiresAt = this.clock() + this.ttlMs;
    await session.handle?.close().catch(() => {});
    session.handle = null;
    await this.#audit('completed', session);
  }

  async #audit(event: string, session: DownloadSession) {
    if (!this.auditPath || session.kind === 'video') return;
    const record = {
      at: new Date(this.clock()).toISOString(),
      event,
      downloadId: session.id,
      clientHash: shortHash(session.clientId),
      pathHash: shortHash(session.path),
      size: session.snapshot.size,
      transferred: session.nextOffset,
    };
    try {
      await mkdir(dirname(this.auditPath), { recursive: true });
      const existing = await stat(this.auditPath).catch((error) => {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      if (existing && existing.size >= MAX_AUDIT_BYTES) return;
      await appendFile(this.auditPath, `${JSON.stringify(record)}\n`, { encoding: 'utf8', mode: 0o600 });
    } catch {
      // Audit availability must not block an otherwise authorized local download.
    }
  }
}

function resolveDownloadPath(value: unknown) {
  let path = String(value || '').trim();
  if (/^\/[A-Za-z]:[\\/]/.test(path)) path = path.slice(1);
  if (isAbsolute(path)) return resolve(path);
  if (win32.isAbsolute(path)) return win32.normalize(path);
  throw new Error('download_path_must_be_absolute');
}

async function canonicalDownloadPath(path: string) {
  return realpath(path).catch((error) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('download_file_not_found');
    throw error;
  });
}

async function pathAllowedByRoots(path: string, roots: string[]) {
  for (const root of roots) {
    const canonicalRoot = await realpath(root).catch(() => root);
    if (isPathWithinRoot(path, canonicalRoot)) return true;
  }
  return false;
}

function fileName(path: string) {
  return (win32.isAbsolute(path) ? win32.basename(path) : basename(path)) || 'download';
}

function requireClientId(value: unknown) {
  const clientId = String(value || '').trim();
  if (!clientId) throw new Error('download_client_required');
  return clientId;
}

function positiveInteger(value: unknown, fallback: number) {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : fallback;
}

function shortHash(value: string) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 24);
}

function defaultAuditPath() {
  const base = process.env.LOCALAPPDATA || join(tmpdir(), 'personal-codex-bridge');
  return join(base, 'PersonalCodexBridge', 'download-audit.jsonl');
}
