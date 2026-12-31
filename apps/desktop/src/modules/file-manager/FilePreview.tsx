/** Shows images, PDF, text, audio and video from the local copy of a file. */
import * as React from 'react';
import { convertFileSrc } from '@tauri-apps/api/core';
import { open as openFile, readFile } from '@tauri-apps/plugin-fs';
import { t } from '@/i18n';
import { Button } from '@/ui/components/button';
import { previewKind } from './preview';

const TEXT_BYTES = 200_000;
const PDF_BYTES = 100 * 1024 * 1024;

export function FilePreview({ path, name, mime, size }: { path: string; name: string; mime: string; size: number }): React.ReactElement {
  const kind = previewKind(mime, name);
  if (kind === 'image') return <img src={convertFileSrc(path)} alt={name} className="max-h-[55vh] w-full rounded-lg object-contain" />;
  if (kind === 'audio') return <audio src={convertFileSrc(path)} controls className="w-full" />;
  if (kind === 'video') return <video src={convertFileSrc(path)} controls className="max-h-[55vh] w-full rounded-lg" />;
  if (kind === 'text') return <TextPreview path={path} />;
  if (kind === 'pdf' && size <= PDF_BYTES) return <PdfPreview path={path} />;
  return <p className="py-8 text-center text-sm text-muted-foreground">{t('There is no preview for this file.')}</p>;
}

function TextPreview({ path }: { path: string }): React.ReactElement {
  const [text, setText] = React.useState<string | null>(null);
  React.useEffect(() => {
    let stale = false;
    void (async () => {
      // Only the beginning is read, however large the file is.
      const file = await openFile(path, { read: true });
      try {
        const buffer = new Uint8Array(TEXT_BYTES);
        const read = (await file.read(buffer)) ?? 0;
        if (!stale) setText(new TextDecoder().decode(buffer.subarray(0, read)));
      } finally {
        await file.close();
      }
    })().catch(() => !stale && setText(t('The file could not be read.')));
    return () => {
      stale = true;
    };
  }, [path]);
  return <pre className="max-h-[55vh] overflow-auto rounded-lg bg-muted p-4 text-xs text-foreground">{text ?? t('Loading…')}</pre>;
}

/** One page at a time, drawn with pdf.js, which is loaded only when needed. */
function PdfPreview({ path }: { path: string }): React.ReactElement {
  const canvas = React.useRef<HTMLCanvasElement>(null);
  const [doc, setDoc] = React.useState<import('pdfjs-dist').PDFDocumentProxy | null>(null);
  const [page, setPage] = React.useState(1);
  const [failed, setFailed] = React.useState(false);

  React.useEffect(() => {
    let stale = false;
    let task: import('pdfjs-dist').PDFDocumentLoadingTask | null = null;
    setDoc(null);
    setPage(1);
    setFailed(false);
    void (async () => {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const worker = await import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url');
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      const data = await readFile(path);
      if (stale) return;
      // The file may come from someone else: nothing in it is run.
      task = pdfjs.getDocument({ data, isEvalSupported: false });
      const loaded = await task.promise;
      if (!stale) setDoc(loaded);
    })().catch((err) => {
      console.warn('[files] pdf:', err);
      if (!stale) setFailed(true);
    });
    return () => {
      stale = true;
      void task?.destroy();
    };
  }, [path]);

  React.useEffect(() => {
    if (!doc) return;
    let stale = false;
    let render: { cancel(): void } | null = null;
    void (async () => {
      const shown = await doc.getPage(page);
      const target = canvas.current;
      if (stale || !target) return;
      const viewport = shown.getViewport({ scale: 1.5 });
      target.width = viewport.width;
      target.height = viewport.height;
      const task = shown.render({ canvasContext: target.getContext('2d')!, viewport });
      render = task;
      await task.promise;
    })().catch((err) => console.warn('[files] pdf page:', err));
    return () => {
      stale = true;
      render?.cancel();
    };
  }, [doc, page]);

  if (failed) return <p className="py-8 text-center text-sm text-muted-foreground">{t('The file could not be read.')}</p>;
  return (
    <div className="flex flex-col items-center gap-2">
      {!doc && <p className="py-4 text-sm text-muted-foreground">{t('Loading…')}</p>}
      <canvas ref={canvas} className="max-h-[50vh] max-w-full rounded border border-border bg-white" />
      {doc && (
        <div className="flex items-center gap-2 text-xs">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            {t('Previous page')}
          </Button>
          <span>{t('Page {{page}} of {{total}}', { page, total: doc.numPages })}</span>
          <Button size="sm" variant="outline" disabled={page >= doc.numPages} onClick={() => setPage(page + 1)}>
            {t('Next page')}
          </Button>
        </div>
      )}
    </div>
  );
}
