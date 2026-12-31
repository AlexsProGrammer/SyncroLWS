import { describe, expect, it } from 'vitest';
import { GROUPS, findSections } from './settingsSections';

const ids = (query: string, admin = false) => findSections(query, admin).map((s) => s.id);

describe('settings sections', () => {
  it('has four groups and keeps admin for admins', () => {
    expect(GROUPS.map((g) => g.id)).toEqual(['general', 'account', 'workspace', 'advanced']);
    expect(ids('')).not.toContain('admin');
    expect(ids('', true)).toContain('admin');
  });

  it('finds a section by its name or by what is in it', () => {
    expect(ids('language')).toEqual(['general']);
    expect(ids('PASSWORD')).toContain('security');
    expect(ids('nothing like this')).toEqual([]);
  });
});
