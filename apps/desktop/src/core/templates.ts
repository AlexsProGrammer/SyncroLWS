/** What a new workspace starts with. */
import { t } from '@/i18n';

export type TemplateId = 'work' | 'school' | 'private' | 'empty';

export const TEMPLATES: { id: TemplateId; name: () => string; tools: string[] }[] = [
  { id: 'work', name: () => t('Work'), tools: ['tasks', 'projects', 'time-tracker', 'calendar', 'file-manager'] },
  { id: 'school', name: () => t('School'), tools: ['notes', 'calendar', 'tasks', 'pomodoro'] },
  { id: 'private', name: () => t('Private'), tools: ['calendar', 'habits', 'bookmarks', 'notes'] },
  { id: 'empty', name: () => t('Empty (choose yourself)'), tools: [] },
];
