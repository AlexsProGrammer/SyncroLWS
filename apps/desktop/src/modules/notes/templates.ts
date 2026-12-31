import { t } from '@/i18n';
import { formatDate } from '@/i18n/format';

export interface NoteTemplate {
  id: string;
  name: string;
  getTitle: () => string;
  getContent: () => object;
}

export const NOTE_TEMPLATES: NoteTemplate[] = [
  {
    id: 'meeting',
    get name() { return t('Meeting Notes'); },
    getTitle: () => t('Meeting Notes'),
    getContent: () => ({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: t('Meeting Notes') }],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', marks: [{ type: 'bold' }], text: t('Date: ') },
            { type: 'text', text: formatDate(new Date()) },
          ],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', marks: [{ type: 'bold' }], text: t('Attendees: ') },
          ],
        },
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: t('Agenda') }],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: t('Topic 1') }] },
              ],
            },
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: t('Topic 2') }] },
              ],
            },
          ],
        },
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: t('Discussion Notes') }],
        },
        { type: 'paragraph' },
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: t('Action Items') }],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: t('Action item') }] },
              ],
            },
          ],
        },
      ],
    }),
  },
  {
    id: 'daily',
    get name() { return t('Daily Log'); },
    getTitle: () => `${t('Daily Log')} — ${formatDate(new Date())}`,
    getContent: () => ({
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [
            { type: 'text', text: t('Daily Log — {{value}}', { value: formatDate(new Date()) }) },
          ],
        },
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: t('Goals for Today') }],
        },
        {
          type: 'taskList',
          content: [
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: t('Goal 1') }] },
              ],
            },
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: t('Goal 2') }] },
              ],
            },
            {
              type: 'taskItem',
              attrs: { checked: false },
              content: [
                { type: 'paragraph', content: [{ type: 'text', text: t('Goal 3') }] },
              ],
            },
          ],
        },
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: t('Work Log') }],
        },
        { type: 'paragraph' },
        {
          type: 'heading',
          attrs: { level: 3 },
          content: [{ type: 'text', text: t('Reflection') }],
        },
        { type: 'paragraph' },
      ],
    }),
  },
];
