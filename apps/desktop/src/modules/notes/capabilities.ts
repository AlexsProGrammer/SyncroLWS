import { t } from '@/i18n';
import type { ToolCapabilities } from '@/registry/capabilities';
import { createEntity, listByAspect } from '@/core/entityStore';

const LATEST = 5;

export const capabilities: ToolCapabilities = {
  quickCreate: {
    get label() { return t('Note'); },
    aspectType: 'note',
    create: async (text, ctx) => {
      const { core } = await createEntity({
        core: { title: text, parent_id: ctx.projectId ?? null },
        aspects: [{ aspect_type: 'note', tool_instance_id: ctx.toolInstanceId ?? null }],
      });
      return core.id;
    },
  },

  todayItems: async () =>
    (await listByAspect('note', { orderBy: { field: 'created_at', direction: 'desc' } }))
      .sort((a, b) => b.aspect.updated_at.localeCompare(a.aspect.updated_at))
      .slice(0, LATEST)
      .map((row) => ({
        id: `note-${row.core.id}`,
        section: t('Latest notes'),
        order: 50,
        title: row.core.title || t('Untitled Note'),
        entityId: row.core.id,
        aspectType: 'note',
      })),
};
