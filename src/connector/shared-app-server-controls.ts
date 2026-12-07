import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { WebSocket } from 'ws';
import { AccountUsageReader } from './account-usage.js';

type Frame = Record<string, any>;
export type SharedAppServerConfig = { url: string; tokenFile: string; managedThreadId?: string };
type Approval = {
  approvalId: string; threadId: string; turnId: string; kind: string; source: 'desktop';
  actionable: boolean; summary: string; request: Frame;
};

const requestTimeout = 12_000;
const watchedThreadLimit = 8;
const watchIdleMs = 60_000;
// How long the managed thread may sit untouched (no watch/message/
// approval activity) before the keeper checks it back in — archive +
// unarchive on the shared server — so another interface (e.g. Codex
// Desktop) can resume it. Re-checkout is automatic on the next watch.
const managedReleaseIdleMs = 5 * 60_000;
const approvalKinds: Record<string, string> = {
  'item/commandExecution/requestApproval': 'command',
  'item/fileChange/requestApproval': 'file-change',
  'item/permissions/requestApproval': 'permission',
};

export class SharedAppServerControls {
  private socket: WebSocket | null = null;
  private connection: Promise<void> | null = null;
  private nextId = 0;
  private pending = new Map<number, { resolve(value: Frame): void; reject(error: Error): void }>();
  private subscriptions = new Map<string, { ready: Promise<Frame>; touched: number }>();
  private approvals = new Map<string, Approval>();
  private handling = new Set<string>();
  private compacting = new Set<string>();
  private observers = new Set<(frame: Frame) => void>();
  private idleSweep: NodeJS.Timeout | undefined;
  private managedRefresh: NodeJS.Timeout | undefined;
  private refreshingManaged = false;
  private managedReleased = false;
  private managedRelease: Promise<void> | null = null;
  private managedUnarchivePending = false;
  private accountUsage = new AccountUsageReader(async (method, params) => {
    await this.connect();
    return this.call(method, params);
  });

  constructor(private readonly config: SharedAppServerConfig) {}

  manages(threadId: string) { return this.config.managedThreadId === threadId; }

  readAccountUsage() { return this.accountUsage.read(); }

  startManaging() {
    const threadId = this.config.managedThreadId;
    if (!threadId || this.managedRefresh) return;
    const refresh = async () => {
      if (this.refreshingManaged || this.managedRelease
        || (!this.managedUnarchivePending && (this.managedReleased || this.subscriptions.has(threadId)))) return;
      this.refreshingManaged = true;
      try {
        if (this.managedUnarchivePending) await this.finishManagedRelease(threadId);
        else await this.watch(threadId);
      }
      catch { /* Retry after the prior writer releases or the server reconnects. */ }
      finally { this.refreshingManaged = false; }
    };
    this.managedRefresh = setInterval(() => { void refresh(); }, 8_000);
    this.managedRefresh.unref();
    void refresh();
  }

  private finishManagedRelease(threadId: string) {
    return this.managedRelease ?? this.runManagedRelease(async () => {
      await this.connect();
      await this.unarchiveManaged(threadId);
    });
  }

  private async unarchiveManaged(threadId: string) {
    await this.call('thread/unarchive', { threadId });
    this.managedUnarchivePending = false;
  }

  private runManagedRelease(release: () => Promise<void>) {
    this.managedRelease = release().finally(() => { this.managedRelease = null; });
    return this.managedRelease;
  }

  private releaseManaged(threadId: string, subscription: { ready: Promise<Frame>; touched: number }) {
    return this.runManagedRelease(async () => {
      await subscription.ready;
      const { thread } = await this.call('thread/read', { threadId });
      if (thread?.id !== threadId || thread.status?.type !== 'idle'
        || this.subscriptions.get(threadId) !== subscription
        || this.compacting.has(threadId) || this.hasApproval(threadId)) return;
      this.managedReleased = true;
      this.managedUnarchivePending = true;
      try {
        try {
          await this.call('thread/archive', { threadId });
        } catch (error) {
          // A server rejection is definite. A lost acknowledgement needs cleanup.
          if (error instanceof Error && ['shared_app_server_request_rejected', 'shared_app_server_existing_writer'].includes(error.message)) {
            this.managedReleased = false;
            this.managedUnarchivePending = false;
          }
          throw error;
        }
        const loaded = await this.call('thread/loaded/list');
        if (!Array.isArray(loaded.data) || loaded.data.includes(threadId)) {
          throw new Error('shared_app_server_release_unconfirmed');
        }
      } finally {
        if (this.managedUnarchivePending) {
          this.subscriptions.delete(threadId);
          await this.unarchiveManaged(threadId);
        }
      }
    });
  }

  private hasApproval(threadId: string) {
    return [...this.approvals.values()].some(approval => approval.threadId === threadId);
  }

  private connect() {
    if (this.connection) return this.connection;
    if (this.socket?.readyState === WebSocket.OPEN) return Promise.resolve();
    this.connection = this.open().finally(() => { this.connection = null; });
    return this.connection;
  }

  private async open() {
    const token = (await readFile(this.config.tokenFile, 'utf8')).trim();
    if (!/^[A-Za-z0-9._~-]{32,4096}$/.test(token)) throw new Error('shared_app_server_auth_invalid');
    const socket = new WebSocket(this.config.url, {
      headers: { Authorization: `Bearer ${token}` }, handshakeTimeout: 5_000, maxPayload: 16 * 1024 * 1024,
    });
    this.socket = socket;
    socket.on('message', raw => this.receive(socket, raw.toString()));
    socket.on('error', () => socket.terminate());
    socket.on('close', () => {
      if (this.socket !== socket) return;
      this.socket = null;
      clearInterval(this.idleSweep);
      this.subscriptions.clear();
      this.approvals.clear();
      for (const request of this.pending.values()) request.reject(new Error('shared_app_server_disconnected'));
      this.pending.clear();
      for (const observer of this.observers) observer({ method: 'disconnected' });
    });
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('open', resolve);
        socket.once('close', () => reject(new Error('shared_app_server_unavailable')));
      });
      await this.call('initialize', {
        clientInfo: { name: 'codex-anywhere-shared-controls', version: '0.4.5' },
        capabilities: { experimentalApi: true, requiredHumanApproval: true },
      });
      this.send({ method: 'initialized' });
      this.idleSweep = setInterval(() => { void this.prune(); }, 15_000);
      this.idleSweep.unref();
    } catch (error) {
      socket.terminate();
      throw error;
    }
  }

  private send(frame: Frame) {
    if (this.socket?.readyState !== WebSocket.OPEN) throw new Error('shared_app_server_disconnected');
    this.socket.send(JSON.stringify(frame));
  }

  private async call(method: string, params: Frame = {}) {
    const id = ++this.nextId;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await new Promise<Frame>((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('shared_app_server_timeout')), requestTimeout);
        this.pending.set(id, { resolve, reject });
        this.send({ id, method, params });
      });
    } finally {
      clearTimeout(timer);
      this.pending.delete(id);
    }
  }

  private receive(socket: WebSocket, raw: string) {
    if (this.socket !== socket) return;
    let frame: Frame;
    try { frame = JSON.parse(raw); } catch { return; }
    if (!frame || typeof frame !== 'object' || Array.isArray(frame)) return;
    const { id, method } = frame;
    const params = frame.params ?? {};
    if (!method && id != null) {
      const pending = this.pending.get(id);
      if (frame.error) {
        const hasWriter = /already has an active writer/i.test(String(frame.error.message || ''));
        pending?.reject(new Error(hasWriter ? 'shared_app_server_existing_writer' : 'shared_app_server_request_rejected'));
      }
      else pending?.resolve(frame.result || {});
      return;
    }
    const threadId = params.threadId;
    if (typeof threadId !== 'string' || !this.subscriptions.has(threadId)) return;
    if ((typeof id === 'number' || typeof id === 'string') && Object.hasOwn(approvalKinds, method) && typeof params.turnId === 'string') {
      const summary = JSON.stringify(params, null, 2);
      const approvalId = 'shared:' + createHash('sha256').update(JSON.stringify([id, method, params])).digest('hex');
      const decisions = params.availableDecisions;
      const supported = !Array.isArray(decisions) || decisions.includes('accept');
      this.approvals.set(approvalId, { approvalId, threadId, turnId: params.turnId,
        kind: approvalKinds[method], source: 'desktop', actionable: supported && summary.length <= 24_000,
        summary: summary.slice(0, 24_000), request: frame });
    } else if (method === 'serverRequest/resolved' || method === 'turn/completed' || method === 'thread/closed') {
      for (const [key, approval] of this.approvals) {
        if (approval.threadId === threadId && (method === 'thread/closed'
          || (method === 'serverRequest/resolved' && approval.request.id === params.requestId)
          || (method === 'turn/completed' && approval.turnId === params.turn?.id))) this.approvals.delete(key);
      }
      if (method === 'thread/closed') this.subscriptions.delete(threadId);
    }
    for (const observer of this.observers) observer(frame);
  }

  private async watch(threadId: string) {
    if (this.config.managedThreadId && !this.manages(threadId)) return null;
    if (this.manages(threadId)) {
      await this.managedRelease?.catch(() => {});
      if (this.managedUnarchivePending) await this.finishManagedRelease(threadId);
    }
    await this.connect();
    const existing = this.subscriptions.get(threadId);
    if (existing) {
      existing.touched = Date.now();
      await existing.ready;
      return (await this.call('thread/read', { threadId })).thread;
    }
    const list = await this.call('thread/loaded/list');
    if (!Array.isArray(list.data)) throw new Error('shared_app_server_request_rejected');
    if (!list.data.includes(threadId)) {
      if (!this.manages(threadId)) return null;
      const { thread } = await this.call('thread/read', { threadId });
      if (thread?.id !== threadId || thread.ephemeral || thread.canAcceptDirectInput === false) {
        throw new Error('shared_app_server_thread_unavailable');
      }
    }
    const joiningElsewhere = this.subscriptions.get(threadId);
    if (joiningElsewhere) return (await joiningElsewhere.ready).thread;
    if (this.subscriptions.size >= watchedThreadLimit) throw new Error('shared_app_server_subscription_limit');
    const joining = this.call('thread/resume', { threadId, excludeTurns: true });
    this.subscriptions.set(threadId, { ready: joining, touched: Date.now() });
    try { const joined = await joining; if (this.manages(threadId)) this.managedReleased = false; return joined.thread; }
    catch (error) {
      if (this.subscriptions.get(threadId)?.ready === joining) this.subscriptions.delete(threadId);
      throw error;
    }
  }

  private async prune() {
    // Managed-thread idle check-in: untouched past the release window
    // with no pending approval and no compaction running, the managed
    // thread is handed back so other interfaces can resume it. The
    // keeper leaves it alone until the next watch() checks it out.
    const managedId = this.config.managedThreadId;
    if (managedId && !this.managedReleased && !this.managedRelease && !this.compacting.has(managedId)) {
      const managedSub = this.subscriptions.get(managedId);
      if (managedSub && managedSub.touched < Date.now() - managedReleaseIdleMs
        && !this.hasApproval(managedId)) {
        await this.releaseManaged(managedId, managedSub).catch(() => {});
      }
    }
    const expired = Date.now() - watchIdleMs;
    for (const [threadId, subscription] of this.subscriptions) {
      if (this.manages(threadId) || subscription.touched >= expired || this.compacting.has(threadId)) continue;
      if ([...this.approvals.values()].some(approval => approval.threadId === threadId
        && this.handling.has(approval.approvalId))) continue;
      this.subscriptions.delete(threadId);
      for (const [id, approval] of this.approvals) if (approval.threadId === threadId) this.approvals.delete(id);
      await this.call('thread/unsubscribe', { threadId }).catch(() => {});
    }
  }

  async read(threadId: string) {
    const thread = await this.watch(threadId);
    if (!thread || thread.id !== threadId) return null;
    const approvals = [...this.approvals.values()].filter(approval => approval.threadId === threadId)
      .map(({ request: _request, ...approval }) => approval);
    const turnId = approvals[0]?.turnId ?? (this.manages(threadId) && thread.status?.type === 'active'
      ? await this.activeTurnId(threadId) : null);
    return { threadId, approvals, status: String(thread.status?.type || 'unknown'),
      waitingOnApproval: approvals.length > 0 || thread.status?.activeFlags?.includes('waitingOnApproval') === true,
      turnId, canStop: this.manages(threadId) && Boolean(turnId) };
  }

  private async activeTurnId(threadId: string) {
    const { data } = await this.call('thread/turns/list', { threadId, limit: 1, sortDirection: 'desc', itemsView: 'notLoaded' });
    return typeof data?.[0]?.id === 'string' && data[0].status === 'inProgress' ? data[0].id : null;
  }

  async sendMessage(threadId: string, text: unknown, imagePath?: string, expectedTurnId?: unknown) {
    if (!this.manages(threadId)) throw new Error('shared_app_server_thread_unavailable');
    const thread = await this.watch(threadId);
    if (thread?.id !== threadId || thread.canAcceptDirectInput === false) throw new Error('shared_app_server_thread_unavailable');
    const input: Frame[] = [{ type: 'text', text: String(text || ''), text_elements: [] }];
    if (imagePath) input.push({ type: 'localImage', path: imagePath });
    if (thread.status?.type === 'active') {
      const turnId = await this.activeTurnId(threadId);
      if (!turnId || (expectedTurnId && turnId !== expectedTurnId)) throw new Error('turn_id_mismatch');
      await this.call('turn/steer', { threadId, expectedTurnId: turnId, input });
    } else if (thread.status?.type === 'idle' && !expectedTurnId) {
      await this.call('turn/start', { threadId, input });
    } else {
      throw new Error('turn_not_active');
    }
    // Shared turns use the existing external-runtime history and approval polling.
    return { threadId, delivery: 'desktop' as const };
  }

  async stop(threadId: string, expectedTurnId: unknown) {
    if (!this.manages(threadId)) throw new Error('shared_app_server_thread_unavailable');
    const thread = await this.watch(threadId);
    if (thread?.id !== threadId || thread.status?.type !== 'active' || typeof expectedTurnId !== 'string') {
      throw new Error('turn_not_active');
    }
    if (await this.activeTurnId(threadId) !== expectedTurnId) throw new Error('turn_id_mismatch');
    await this.call('turn/interrupt', { threadId, turnId: expectedTurnId });
    return { stopped: true, turnId: expectedTurnId };
  }

  async respond(threadId: string, approvalId: string, approved: boolean) {
    const approval = this.approvals.get(approvalId);
    if (!approval || approval.threadId !== threadId || !approval.actionable || this.handling.has(approvalId)) {
      throw new Error('shared_approval_expired');
    }
    const { id, method, params } = approval.request;
    const decisions = params.availableDecisions;
    const decision = approved ? 'accept' : Array.isArray(decisions) && decisions.includes('cancel') ? 'cancel' : 'decline';
    if (Array.isArray(decisions) && !decisions.includes(decision)) throw new Error('shared_approval_unsupported');
    if (method === 'item/permissions/requestApproval' && approved && (!params.permissions || typeof params.permissions !== 'object')) {
      throw new Error('shared_approval_unsupported');
    }
    const result = method === 'item/permissions/requestApproval'
      ? { permissions: approved ? params.permissions : {}, scope: 'turn' } : { decision };
    this.handling.add(approvalId);
    try {
      await this.confirm(requestTimeout, 'shared_approval_unconfirmed', (frame, finish) => {
        if (frame.method === 'serverRequest/resolved' && frame.params.threadId === threadId && frame.params.requestId === id) finish();
      }, () => this.send({ id, result }));
      return { approvalId, resolved: true };
    } finally { this.handling.delete(approvalId); }
  }

  async compact(threadId: string) {
    if (this.compacting.has(threadId)) throw new Error('session_compact_busy');
    this.compacting.add(threadId);
    try {
      const thread = await this.watch(threadId);
      if (!thread) return null;
      if (thread.id !== threadId || thread.canAcceptDirectInput === false) throw new Error('session_compact_unavailable');
      if (thread.status?.type !== 'idle') throw new Error('session_compact_busy');
      let compactedTurn: string | undefined;
      await this.confirm(180_000, 'session_compact_unconfirmed', (frame, finish) => {
        if (frame.params.threadId !== threadId) return;
        if (frame.method === 'item/completed' && frame.params.item?.type === 'contextCompaction') compactedTurn = frame.params.turnId;
        if (frame.method === 'turn/completed' && compactedTurn && frame.params.turn?.id === compactedTurn) {
          finish(frame.params.turn.status === 'completed' ? undefined : new Error('session_compact_failed'));
        }
      }, () => this.call('thread/compact/start', { threadId }));
      return { threadId, compacted: true };
    } finally { this.compacting.delete(threadId); }
  }

  private async confirm(ms: number, errorCode: string,
    observe: (frame: Frame, finish: (error?: Error) => void) => void, dispatch: () => unknown) {
    let timer: NodeJS.Timeout | undefined;
    let observer: ((frame: Frame) => void) | undefined;
    const completed = new Promise<void>((resolve, reject) => {
      const finish = (error?: Error) => error ? reject(error) : resolve();
      timer = setTimeout(() => finish(new Error(errorCode)), ms);
      observer = frame => {
        if (frame.method === 'disconnected') finish(new Error(errorCode));
        else observe(frame, finish);
      };
      this.observers.add(observer);
    });
    try { await Promise.all([completed, Promise.resolve().then(dispatch)]); }
    finally {
      clearTimeout(timer);
      if (observer) this.observers.delete(observer);
    }
  }

  close() {
    clearInterval(this.managedRefresh);
    this.managedRefresh = undefined;
    this.socket?.terminate();
  }
}
