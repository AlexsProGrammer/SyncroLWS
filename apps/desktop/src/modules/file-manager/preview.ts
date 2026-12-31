export type PreviewKind = 'image' | 'pdf' | 'text' | 'audio' | 'video';

const TEXT_NAMES = /\.(txt|md|markdown|csv|tsv|json|xml|yaml|yml|log|ini|toml|ics|vcf|js|ts|css|html|sh|py|rs|sql)$/i;

/** How a file can be shown, or null. Text is shown as text, never run. */
export function previewKind(mime: string, name: string): PreviewKind | null {
  if (mime.startsWith('image/')) return 'image';
  if (mime === 'application/pdf' || /\.pdf$/i.test(name)) return 'pdf';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('text/') || mime === 'application/json' || mime === 'application/xml' || TEXT_NAMES.test(name)) return 'text';
  return null;
}
