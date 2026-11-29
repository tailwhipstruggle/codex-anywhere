const prefix = '/_codex_video/';
const chunkSize = 384 * 1024;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(prefix)) return;
  event.respondWith(video(event, url.pathname.slice(prefix.length)));
});

async function video(event, id) {
  const request = event.request;
  if (!/^[0-9a-f-]{36}$/.test(id) || !['GET', 'HEAD'].includes(request.method) || !event.clientId) {
    return new Response(null, { status: 404 });
  }
  const client = await self.clients.get(event.clientId);
  if (!client || client.type !== 'window') return new Response(null, { status: 404 });
  const { port1, port2 } = new MessageChannel();
  let pending;
  let closed = false;
  const exchange = (message) => new Promise((resolve, reject) => {
    if (closed) { reject(new Error('Video request closed')); return; }
    const timer = setTimeout(() => {
      pending = undefined;
      reject(new Error('Video request timed out'));
    }, 35_000);
    pending = (response) => { clearTimeout(timer); pending = undefined; resolve(response); };
    port1.postMessage(message);
  });
  port1.onmessage = event => pending?.(event.data);
  const close = () => {
    if (closed) return;
    closed = true;
    request.signal.removeEventListener('abort', close);
    pending?.(null);
    port1.postMessage({ type: 'close' });
    port1.close();
  };
  request.signal.addEventListener('abort', close, { once: true });
  client.postMessage({ type: 'codex-video-preview', id }, [port2]);

  try {
    const info = await exchange({ type: 'info' });
    if (!info || !Number.isSafeInteger(info.size) || info.size <= 0 || !['video/mp4', 'video/webm'].includes(info.mimeType)) {
      close(); return new Response(null, { status: 404 });
    }
    const range = request.headers.get('range');
    const bounds = videoRange(range, info.size);
    const headers = new Headers({ 'Accept-Ranges': 'bytes', 'Content-Type': info.mimeType,
      'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    if (!bounds) {
      close();
      headers.set('Content-Range', `bytes */${info.size}`);
      return new Response(null, { status: 416, headers });
    }
    let offset = bounds.start;
    headers.set('Content-Length', String(bounds.end - offset + 1));
    if (range) headers.set('Content-Range', `bytes ${offset}-${bounds.end}/${info.size}`);
    const status = range ? 206 : 200;
    if (request.method === 'HEAD') { close(); return new Response(null, { status, headers }); }
    const body = new ReadableStream({
      async pull(controller) {
        if (closed) { controller.close(); return; }
        const length = Math.min(chunkSize, bounds.end - offset + 1);
        try {
          const bytes = await exchange({ type: 'chunk', offset, length });
          if (closed) return;
          if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > length) throw new Error('Video chunk unavailable');
          controller.enqueue(bytes);
          offset += bytes.length;
          if (offset > bounds.end) { controller.close(); close(); }
        } catch (error) { controller.error(error); close(); }
      },
      cancel: close,
    });
    return new Response(body, { status, headers });
  } catch { close(); return new Response(null, { status: 502 }); }
}

function videoRange(value, size) {
  if (!value) return { start: 0, end: size - 1 };
  const match = /^bytes=(\d*)-(\d*)$/i.exec(value);
  if (!match || (!match[1] && !match[2])) return null;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
  return Number.isSafeInteger(start) && Number.isSafeInteger(end) && start <= end && end < size ? { start, end } : null;
}
