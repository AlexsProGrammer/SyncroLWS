import type { ToolCapabilities } from '@/registry/capabilities';
import { createEntity } from '@/core/entityStore';
import { resolveToolInstance } from '@/core/toolInstances';
import { t } from '@/i18n';
import { normalizeUrl } from '@/lib/url';
import { domainOf, fillFromPage } from './pageInfo';

export const capabilities: ToolCapabilities = {
  quickCreate: {
    get label() { return t('Bookmark'); },
    aspectType: 'bookmark',
    // The text is the address; the title is its domain until the user changes it.
    create: async (text, ctx) => {
      const url = normalizeUrl(text);
      if (!url) throw new Error(t('Enter a web address (http or https).'));
      const tool_instance_id = await resolveToolInstance('bookmarks', ctx.toolInstanceId);
      const { core } = await createEntity({
        core: { title: domainOf(url), parent_id: ctx.projectId ?? null },
        aspects: [{ aspect_type: 'bookmark', data: { url }, tool_instance_id }],
      });
      void fillFromPage(core.id, url);
      return core.id;
    },
  },
};
