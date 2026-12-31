/** The settings, in four groups, with the words they can be found by. */
import { t } from '@/i18n';

export const GROUPS = [
  { id: 'general', title: () => t('General') },
  { id: 'account', title: () => t('Account and sync') },
  { id: 'workspace', title: () => t('Workspace') },
  { id: 'advanced', title: () => t('Advanced') },
] as const;

export interface Section {
  id: string;
  group: (typeof GROUPS)[number]['id'];
  title: () => string;
  /** Extra words for the search. */
  words: () => string;
  adminOnly?: boolean;
}

export const SECTIONS: Section[] = [
  { id: 'general', group: 'general', title: () => t('Appearance and language'), words: () => t('theme dark light language week clock currency about version') },
  { id: 'profiles', group: 'general', title: () => t('Profiles'), words: () => t('name color add delete profile') },
  { id: 'security', group: 'general', title: () => t('Security'), words: () => t('app lock password PIN') },
  { id: 'account', group: 'account', title: () => t('Account'), words: () => t('sign in sign out email enterprise personal') },
  { id: 'sync', group: 'account', title: () => t('Sync'), words: () => t('server URL connect device pairing conflicts encryption') },
  { id: 'sharing', group: 'account', title: () => t('Share links'), words: () => t('public link portal share') },
  { id: 'tools', group: 'workspace', title: () => t('Tools'), words: () => t('enable disable notes tasks calendar') },
  { id: 'backup', group: 'workspace', title: () => t('Backup and export'), words: () => t('restore import export schedule') },
  { id: 'ai', group: 'advanced', title: () => t('Local AI'), words: () => t('model ollama') },
  { id: 'admin', group: 'advanced', title: () => t('Administration'), words: () => t('users audit log'), adminOnly: true },
  { id: 'danger', group: 'advanced', title: () => t('Delete data'), words: () => t('clear all data danger zone') },
];

export function findSections(query: string, admin: boolean): Section[] {
  const q = query.trim().toLocaleLowerCase();
  return SECTIONS.filter(
    (s) => (admin || !s.adminOnly) && (!q || `${s.title()} ${s.words()}`.toLocaleLowerCase().includes(q)),
  );
}
