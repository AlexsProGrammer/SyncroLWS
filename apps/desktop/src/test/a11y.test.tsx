/** An automatic check (axe) of screens that need no data: no serious violations. */
import { cleanup, render } from '@testing-library/react';
import axe from 'axe-core';
import { afterEach, describe, expect, it } from 'vitest';
import { setLanguage } from '@/i18n';
import { Onboarding } from '@/ui/Onboarding';
import { PreferencesPanel } from '@/ui/PreferencesPanel';
import { TrashView } from '@/ui/TrashView';
import { EmptyState } from '@/ui/components/EmptyState';

async function serious(node: Element): Promise<string[]> {
  // jsdom draws nothing, so colours are checked in styles/contrast.test.ts.
  const result = await axe.run(node, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } });
  return result.violations
    .filter((v) => v.impact === 'serious' || v.impact === 'critical')
    .map((v) => `${v.id}: ${v.nodes.map((n) => n.html).join(' ')}`);
}

describe('accessibility', () => {
  afterEach(cleanup);

  it.each(['en', 'de'] as const)('has no serious violations in %s', async (language) => {
    await setLanguage(language);
    for (const screen of [
      <Onboarding key="a" onJoin={() => {}} />,
      <PreferencesPanel key="b" />,
      <TrashView key="c" />,
      <EmptyState key="d" text="Nothing here yet." action="Add" onAction={() => {}} />,
    ]) {
      const view = render(screen);
      expect(await serious(view.container)).toEqual([]);
      cleanup();
    }
    await setLanguage('en');
  });
});
