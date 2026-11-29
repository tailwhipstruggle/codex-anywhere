export function localVideoMimeType(path: string) {
  if (/\.(mp4|m4v)$/i.test(path)) return 'video/mp4';
  if (/\.webm$/i.test(path)) return 'video/webm';
  return null;
}
