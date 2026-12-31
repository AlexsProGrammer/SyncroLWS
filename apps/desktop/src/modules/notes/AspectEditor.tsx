import { t } from '@/i18n';
import * as React from 'react';
import { RichTextEditor } from '@/ui/components/RichTextEditor';
import type { AspectEditorProps } from '@/registry/ToolRegistry';
import type { NoteAspectData } from '@syncrohws/shared-types';
import { Button } from '@/ui/components/button';
import { eventBus } from '@/core/events';
import { openByTitle } from '@/ui/components/openByTitle';
import type { Editor } from '@tiptap/core';
import { ai, getAISettings } from '@/core/ai';

/**
 * Notes aspect editor — thin wrapper around the shared `RichTextEditor` that
 * adds notes-specific concerns: wiki-link click resolution and the AI summary.
 */
export function AspectEditor({
  aspect,
  onChange,
  onRemove,
  onTagClick,
}: Omit<AspectEditorProps, 'onRemove' | 'core'> & {
  core?: AspectEditorProps['core'];
  /** Not given where the note cannot lose its text, as in the notes view. */
  onRemove?: () => void;
  onTagClick?: (tag: string) => void;
}): React.ReactElement {
  const data = aspect.data as Partial<NoteAspectData>;
  const editorRef = React.useRef<Editor | null>(null);
  const [aiBusy, setAiBusy] = React.useState(false);
  const [aiError, setAiError] = React.useState<string | null>(null);

  const onSummarize = async (): Promise<void> => {
    setAiBusy(true); setAiError(null);
    try {
      const settings = await getAISettings();
      if (!settings.enabled) {
        setAiError(t('Enable AI in Settings → AI first.'));
        return;
      }
      const md = editorRef.current?.getText({ blockSeparator: '\n\n' }).trim() ?? '';
      if (md.length < 30) {
        setAiError(t('Note is too short to summarize.'));
        return;
      }
      const summary = await ai.summarize(md, { sentences: 3 });
      // Into the editor, as one step that Ctrl+Z takes back. Autosave stores it.
      editorRef.current
        ?.chain()
        .insertContentAt(0, {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: t('AI summary: {{summary}}', { summary }) }] }],
        })
        .run();
    } catch (err) {
      setAiError(err instanceof Error ? err.message : String(err));
    } finally {
      setAiBusy(false);
    }
  };

  return (
    <div className="flex h-full flex-col">
      <RichTextEditor
        key={aspect.id}
        editorRef={editorRef}
        contentJson={data.content_json}
        contentMd={data.content_md}
        placeholder={t('Start writing…')}
        minHeight={240}
        autosaveMs={600}
        showToolbar
        features={{
          wikiLinks: true,
          tagHighlight: true,
          taskList: true,
          typography: true,
          highlight: true,
          link: true,
          codeBlock: true,
          slashMenu: true,
          table: true,
          image: true,
        }}
        onTagClick={onTagClick}
        // Wiki links are reconciled by the module, once for each save.
        onChange={({ content_md, content_json }) => onChange({ content_md, content_json })}
        onWikiLinkClick={(linkText) => {
          void openByTitle(linkText);
        }}
        className="note-editor-content flex-1 overflow-y-auto"
      />

      <div className="border-t border-border px-2 py-2 flex items-center gap-2">
        <Button variant="outline" size="sm" onClick={() => void onSummarize()} disabled={aiBusy}>
          {aiBusy ? t('Summarizing…') : t('AI summarize')}
        </Button>
        {aiError && <span className="text-xs text-red-700 dark:text-red-400">{aiError}</span>}
        <div className="flex-1" />
        {onRemove && (
          <Button variant="destructive" size="sm" onClick={onRemove}>
            {t('Remove note aspect')}
          </Button>
        )}
      </div>
    </div>
  );
}
