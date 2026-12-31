/**
 * Every write to `workspace_tools` (boards, calendars, …). Rows are synced, so
 * they are never removed, only marked as deleted.
 */
import { executeWriteAtomic, getCurrentWorkspaceId, getWorkspaceDB, type WorkspaceHandle } from './db';
import { eventBus } from './events';
import { assertCanMutate } from './permissions';

export interface ToolInstanceRecord {
  id: string;
  tool_id: string;
  name: string;
  description: string;
  config: string;
  sort_order: number;
  created_at: string;
}

export async function listToolRows(
  tool_id?: string,
  ws?: WorkspaceHandle,
): Promise<ToolInstanceRecord[]> {
  return (ws?.db ?? getWorkspaceDB()).select<ToolInstanceRecord[]>(
    `SELECT id, tool_id, name, description, config, sort_order, created_at
       FROM workspace_tools
      WHERE deleted_at IS NULL ${tool_id ? 'AND tool_id = ?' : ''}
      ORDER BY sort_order ASC, created_at ASC`,
    tool_id ? [tool_id] : [],
  );
}

/** Returns the id of the new instance. It goes to the end unless told otherwise. */
export async function createToolInstance(input: {
  toolId: string;
  name: string;
  description?: string;
  sortOrder?: number;
  /** Ctrl+number; left out if another tool in the workspace has it. */
  shortcut?: string;
}, ws?: WorkspaceHandle): Promise<string> {
  assertCanMutate(ws?.workspaceId);
  const db = ws?.db ?? getWorkspaceDB();
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  await executeWriteAtomic(async () => {
    const [count] = await db.select<{ n: number }[]>(`SELECT COUNT(*) AS n FROM workspace_tools`);
    const taken = await db.select<{ config: string }[]>(
      `SELECT config FROM workspace_tools WHERE deleted_at IS NULL`,
    );
    const free =
      input.shortcut !== undefined &&
      !taken.some((r) => (JSON.parse(r.config || '{}') as { shortcut?: string }).shortcut === input.shortcut);
    await db.execute(
      `INSERT INTO workspace_tools
         (id, tool_id, name, description, config, sort_order, created_at, updated_at, dirty)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
      [
        id,
        input.toolId,
        input.name,
        input.description ?? '',
        JSON.stringify(free ? { shortcut: input.shortcut } : {}),
        input.sortOrder ?? count?.n ?? 0,
        now,
        now,
      ],
    );
  });
  eventBus.emit('sync:dirty', undefined);
  return id;
}

const DEFAULT_NAMES: Record<string, string> = {
  'time-tracker': 'Time Tracker',
  pomodoro: 'Focus Timer',
  calendar: 'Calendar',
  tasks: 'Tasks',
  habits: 'Habits',
};

/**
 * The instance an entry of this tool belongs to: `given`, or the first one, or a
 * new one. Without an instance an entry shows up in no list.
 */
export async function resolveToolInstance(
  toolId: string,
  given?: string | null,
  ws?: WorkspaceHandle,
): Promise<string> {
  const rows = await listToolRows(toolId, ws);
  if (given && rows.some((r) => r.id === given)) return given;
  if (rows[0]) return rows[0].id;
  const id = await createToolInstance({ toolId, name: DEFAULT_NAMES[toolId] ?? toolId }, ws);
  const workspaceId = ws?.workspaceId ?? getCurrentWorkspaceId() ?? '';
  eventBus.emit('workspace:tool-added', { workspaceId, toolInstanceId: id, toolId });
  return id;
}

/** The settings of one instance. */
export async function getToolConfig(id: string): Promise<Record<string, unknown>> {
  const [row] = await getWorkspaceDB().select<{ config: string }[]>(
    `SELECT config FROM workspace_tools WHERE id = ?`,
    [id],
  );
  return JSON.parse(row?.config || '{}') as Record<string, unknown>;
}

async function change(id: string, set: string, params: unknown[]): Promise<void> {
  await getWorkspaceDB().execute(
    `UPDATE workspace_tools SET ${set}, updated_at = ?, dirty = 1, edit_seq = edit_seq + 1
      WHERE id = ?`,
    [...params, new Date().toISOString(), id],
  );
}

/** Change single settings; the others stay. `undefined` removes a setting. */
export async function updateToolConfig(
  id: string,
  patch: Record<string, unknown>,
): Promise<void> {
  assertCanMutate();
  await executeWriteAtomic(async () => {
    const [row] = await getWorkspaceDB().select<{ config: string }[]>(
      `SELECT config FROM workspace_tools WHERE id = ?`,
      [id],
    );
    const config = JSON.parse(row?.config || '{}') as Record<string, unknown>;
    await change(id, 'config = ?', [JSON.stringify({ ...config, ...patch })]);
  });
  eventBus.emit('sync:dirty', undefined);
}

export async function renameToolInstance(id: string, name: string): Promise<void> {
  assertCanMutate();
  await executeWriteAtomic(() => change(id, 'name = ?', [name]));
  eventBus.emit('sync:dirty', undefined);
}

export async function removeToolInstance(id: string): Promise<void> {
  assertCanMutate();
  await executeWriteAtomic(() => change(id, 'deleted_at = ?', [new Date().toISOString()]));
  const workspaceId = getCurrentWorkspaceId() ?? '';
  eventBus.emit('workspace:tool-removed', { workspaceId, toolInstanceId: id });
  eventBus.emit('sync:dirty', undefined);
}
