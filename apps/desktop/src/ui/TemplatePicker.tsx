/** Choose what a new workspace starts with: a template, or single tools. */
import * as React from 'react';
import { cn } from '@/lib/utils';
import { TEMPLATES, type TemplateId } from '@/core/templates';
import { toolDescription, toolName } from '@/i18n/labels';
import { getAllTools } from '@/registry/ToolRegistry';
import { t } from '@/i18n';

export function TemplatePicker({
  template,
  tools,
  onChange,
}: {
  template: TemplateId;
  tools: string[];
  onChange: (template: TemplateId, tools: string[]) => void;
}): React.ReactElement {
  const all = getAllTools();
  return (
    <fieldset className="space-y-2">
      <legend className="mb-1 text-xs font-medium text-muted-foreground">{t('Template')}</legend>
      <div className="grid grid-cols-2 gap-1.5">
        {TEMPLATES.map((entry) => (
          <button
            key={entry.id}
            type="button"
            aria-pressed={template === entry.id}
            onClick={() => onChange(entry.id, entry.tools)}
            className={cn(
              'rounded-md border p-2 text-left text-sm',
              template === entry.id ? 'border-primary bg-accent' : 'border-border hover:bg-accent',
            )}
          >
            <span className="block font-medium">{entry.name()}</span>
            <span className="block text-xs text-muted-foreground">
              {entry.tools
                .map((id) => toolName(id, all.find((tool) => tool.id === id)?.name ?? id))
                .join(', ')}
            </span>
          </button>
        ))}
      </div>
      {template === 'empty' && (
        <div className="max-h-48 space-y-1 overflow-auto">
          {all.map((tool) => (
            <label key={tool.id} className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={tools.includes(tool.id)}
                onChange={(e) =>
                  onChange('empty', e.target.checked ? [...tools, tool.id] : tools.filter((id) => id !== tool.id))
                }
              />
              <span>
                {toolName(tool.id, tool.name)}
                <span className="block text-xs text-muted-foreground">
                  {toolDescription(tool.id, tool.manifest?.description ?? '')}
                </span>
              </span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}
