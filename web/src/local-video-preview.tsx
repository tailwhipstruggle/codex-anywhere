import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { OpenVideoPreview } from './video-preview';
import { localFileName } from './file-utils';
import { t } from './i18n';

export function LocalVideoPreview({ path, children, openVideo, download }: {
  path: string;
  children: ReactNode;
  openVideo: (path: string) => Promise<OpenVideoPreview>;
  download: (path: string) => void;
}) {
  const [url, setUrl] = useState('');
  const [status, setStatus] = useState<'idle' | 'opening' | 'ready' | 'error'>('idle');
  const active = useRef<OpenVideoPreview | null>(null);
  const revision = useRef(0);
  const name = localFileName(path);

  useEffect(() => () => { revision.current++; active.current?.close(); }, []);

  const open = async () => {
    const attempt = ++revision.current;
    setStatus('opening');
    try {
      const preview = await openVideo(path);
      if (attempt !== revision.current) { preview.close(); return; }
      active.current = preview;
      setUrl(preview.url);
      setStatus('ready');
    } catch { if (attempt === revision.current) setStatus('error'); }
  };
  const hide = (failed = false) => {
    revision.current++;
    active.current?.close();
    active.current = null;
    setUrl('');
    setStatus(failed ? 'error' : 'idle');
  };

  return <span className="local-video-preview">
    <span>{children}</span>
    {status === 'ready' ? <button type="button" onClick={() => hide()}>{t('关闭预览', 'Close preview')}</button>
      : <button type="button" onClick={() => void open()} disabled={status === 'opening'}>
        {status === 'opening' ? t('正在准备视频…', 'Preparing video…') : t('预览视频', 'Preview video')}
      </button>}
    <button type="button" onClick={() => download(path)}>{t('下载', 'Download')}</button>
    {url && <video src={url} controls playsInline preload="metadata" aria-label={name} onError={() => hide(true)} />}
    {status === 'error' && <span className="local-video-error" role="status">{t('浏览器无法播放此文件。', 'This video could not be played in your browser.')}</span>}
  </span>;
}
