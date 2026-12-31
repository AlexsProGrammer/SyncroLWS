import type { ToolCapabilities } from '@/registry/capabilities';
import { createEntity } from '@/core/entityStore';
import { resolveToolInstance } from '@/core/toolInstances';
import { t } from '@/i18n';

export const capabilities: ToolCapabilities = {
  quickCreate: {
    get label() { return t('Bookmark'); },
    aspectType: 'bookmark',
    // The text is the address; the title is its domain until the user changes it.
    create: async (text, ctx) => {
      const url = /^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`;
      const tool_instance_id = await resolveToolInstance('bookmarks', ctx.toolInstanceId);
      const { core } = await createEntity({
        core: { title: new URL(url).hostname.replace(/^www\./, ''), parent_id: ctx.projectId ?? null },
        aspects: [{ aspect_type: 'bookmark', data: { url }, tool_instance_id }],
      });
      return core.id;
    },
  },
};
