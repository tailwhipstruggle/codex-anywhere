import type { BridgeRequest } from './bridge-request-manager';
import { decodeBase64Chunk } from './file-utils';

const workerPath = '/video-preview-worker.js';
type VideoInfo = { downloadId: string; downloadToken: string; size: number; mimeType: string };
export type OpenVideoPreview = { url: string; close(): void };
const previews = new Map<string, { info: VideoInfo; chunk(offset: number, length: number): Promise<Uint8Array> }>();
let ready: Promise<void> | undefined;

function prepareWorker() {
  if (!('serviceWorker' in navigator)) return Promise.reject(new Error('video_preview_unavailable'));
  if (!ready) ready = registerWorker().catch(error => { ready = undefined; throw error; });
  return ready;
}

async function registerWorker() {
  const serviceWorker = navigator.serviceWorker;
  serviceWorker.addEventListener('message', receiveVideoRequest);
  await serviceWorker.register(workerPath);
  if (serviceWorker.controller?.scriptURL === new URL(workerPath, location.origin).href) return;
  await new Promise<void>((resolve, reject) => {
    const check = () => {
      if (serviceWorker.controller?.scriptURL !== new URL(workerPath, location.origin).href) return;
      clearTimeout(timer);
      serviceWorker.removeEventListener('controllerchange', check);
      resolve();
    };
    const timer = setTimeout(() => {
      serviceWorker.removeEventListener('controllerchange', check);
      reject(new Error('video_preview_unavailable'));
    }, 10_000);
    serviceWorker.addEventListener('controllerchange', check);
    check();
  });
}

async function receiveVideoRequest(event: MessageEvent) {
  if (event.source !== navigator.serviceWorker.controller || event.data?.type !== 'codex-video-preview') return;
  const port = event.ports[0];
  if (!port) return;
  const id = event.data.id;
  let active = true;
  port.onmessage = async ({ data }) => {
    if (data?.type === 'close') { active = false; port.close(); return; }
    const preview = previews.get(id);
    try {
      if (!preview) { port.postMessage(null); return; }
      if (data.type === 'info') { port.postMessage({ size: preview.info.size, mimeType: preview.info.mimeType }); return; }
      if (data.type === 'chunk') {
        const chunk = await preview.chunk(data.offset, data.length);
        if (active) port.postMessage(chunk, [chunk.buffer]);
      }
    } catch { if (active) port.postMessage(null); }
  };
}

export async function openVideoPreview(request: BridgeRequest, path: string): Promise<OpenVideoPreview> {
  await prepareWorker();
  const info = await request<VideoInfo>('file.video.open', { path, confirmed: true });
  const { downloadId, downloadToken } = info;
  const closeOnHost = () => request('file.download.close', { downloadId, downloadToken }).catch(() => {});
  if (!/^[0-9a-f-]{36}$/.test(downloadId) || !downloadToken || !Number.isSafeInteger(info.size) || info.size <= 0
    || !['video/mp4', 'video/webm'].includes(info.mimeType)) {
    await closeOnHost();
    throw new Error('video_preview_type_invalid');
  }
  let pending = Promise.resolve();
  const chunk = (offset: number, length: number) => {
    const reading = pending.then(async () => {
      if (!previews.has(downloadId) || !Number.isSafeInteger(offset) || offset < 0 || offset >= info.size
        || !Number.isSafeInteger(length) || length < 1 || length > 384 * 1024) throw new Error('video_range_invalid');
      const response = await request<{ offset: number; data: string }>('file.video.chunk', {
        downloadId, downloadToken, offset, length,
      }, { timeoutMs: 30_000 });
      const bytes = decodeBase64Chunk(response.data);
      if (response.offset !== offset || bytes.length > length) throw new Error('video_range_invalid');
      return bytes;
    });
    pending = reading.then(() => {}, () => {});
    return reading;
  };
  previews.set(downloadId, { info, chunk });
  return { url: `/_codex_video/${downloadId}`, close: () => {
    if (previews.delete(downloadId)) void pending.then(closeOnHost);
  } };
}
