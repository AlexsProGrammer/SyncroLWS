import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import {
  countProjectEntries,
  createProject,
  deleteProject,
  getProjectOf,
  listProjectEntries,
  setProject,
  unlinkedProjectNames,
} from '@/core/projects';
import { getTrackedTime, trackedLogs } from '@/core/tracking';
import { useTimerStore } from '@/store/timerStore';
import { useSyncStore } from '@/store/syncStore';
import { migrateLogProjects } from '@/ui/components/ProjectDialogs';
import { ProjectPicker, SHARED_TEXT } from '@/ui/components/ProjectPicker';
import { loadProject, summarise } from '@/modules/projects/useProjectData';

const make = async (title: string, aspect_type: 'task' | 'note' | 'time_log', data: Record<string, unknown> = {}, parent_id: string | null = null) =>
  (await store.createEntity({ core: { title, parent_id }, aspects: [{ aspect_type, data }] })).core.id;
const parentOf = async (id: string) => (await store.getEntity(id))!.core.parent_id;
const logData = async (id: string) =>
  (await store.getEntity(id))!.aspects.find((a) => a.aspect_type === 'time_log')!.data;
const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * 60_000);

beforeEach(async () => {
  vi.useFakeTimers({ now: new Date('2026-07-06T10:00:00'), toFake: ['Date'] });
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
});
afterEach(async () => {
  cleanup();
  await useTimerStore.getState().discard();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useSyncStore.setState({ syncUrl: '', deviceToken: undefined });
});

describe('projects', () => {
  it('finds the project up the chain and survives a circle', async () => {
    const project = await createProject('P');
    const task = await make('task', 'task');
    const sub = await make('sub', 'task', {}, task);
    await setProject(task, project);
    expect(await getProjectOf(sub)).toBe(project);
    expect((await listProjectEntries(project)).map((e) => e.core.title).sort()).toEqual(['sub', 'task']);
    expect(await listProjectEntries(project, 'note')).toEqual([]);

    await expect(setProject(project, project)).rejects.toThrow('inside itself');
    const a = await make('a', 'task');
    const b = await make('b', 'task', {}, a);
    await store.updateCore(a, { parent_id: b });
    expect(await getProjectOf(a)).toBeNull();
    expect((await listProjectEntries(a)).map((e) => e.core.id)).toEqual([b]);
  });

  it('asks what happens to the entries of a deleted project', async () => {
    for (const withEntries of [false, true]) {
      const project = await createProject('P');
      const task = await make('task', 'task', {}, project);
      const sub = await make('sub', 'task', {}, task);
      expect(await countProjectEntries(project)).toBe(2);
      await deleteProject(project, withEntries);
      if (withEntries) {
        expect(await store.getEntity(task)).toBeNull();
        expect(await store.getEntity(sub)).toBeNull();
      } else {
        expect(await parentOf(task)).toBeNull();
        expect(await parentOf(sub)).toBe(task);
      }
      expect(await store.getEntity(project)).toBeNull();
    }
  });

  it('links a timer to the project named in [brackets], ignoring case', async () => {
    const project = await createProject('Website');
    await useTimerStore.getState().start({ title: '[website] header' });
    const { entityId } = useTimerStore.getState().running!;
    expect(await parentOf(entityId)).toBe(project);
    expect(await logData(entityId)).toMatchObject({ project: 'Website' });
  });

  it('moves tracked time along with its task', async () => {
    const [one, two] = [await createProject('one'), await createProject('two')];
    const task = await make('task', 'task', {}, one);
    await useTimerStore.getState().start({ sourceId: task });
    const { entityId } = useTimerStore.getState().running!;
    later(10);
    await useTimerStore.getState().stop();
    expect(await parentOf(entityId)).toBe(one);

    await setProject(task, two);
    expect(await parentOf(entityId)).toBe(two);
    expect(await logData(entityId)).toMatchObject({ project: 'two' });
    expect(await getTrackedTime(one)).toBe(0);
    expect(await getTrackedTime(two)).toBe(600);
  });

  it('shows everything of a project, with matching hours', async () => {
    const project = await createProject('P');
    const task = await make('task', 'task', {}, project);
    await make('note', 'note', {}, project);
    await store.createEntity({
      core: { title: 'file', parent_id: project },
      aspects: [{ aspect_type: 'file_attachment', data: { hash: 'h' } }],
    });
    await store.createEntity({
      core: { title: 'meeting', parent_id: project },
      aspects: [{ aspect_type: 'calendar_event', data: { start: '2026-07-07T12:00:00.000Z', end: '2026-07-07T13:00:00.000Z' } }],
    });
    await useTimerStore.getState().start({ sourceId: task });
    later(90);
    await useTimerStore.getState().stop();

    const data = (await loadProject(project))!;
    expect(data.entries.map((e) => e.core.title).sort()).toEqual(['file', 'meeting', 'note', 'task', 'task']);
    expect(data.calendar.map((i) => i.title)).toEqual(['meeting']);
    expect(summarise(data)).toMatchObject({ tasks: 1, done: 0, open: 1, seconds: 5400 });
    expect((await trackedLogs([task])).get(task)).toHaveLength(1);
  });
});

describe('time logs with a project in text only', () => {
  const log = (name: string) =>
    make(name, 'time_log', { start: '2026-07-01T08:00:00.000Z', end: '2026-07-01T09:00:00.000Z', project: name });

  it('links the matching ones and asks about the rest, keeping the text', async () => {
    const project = await createProject('Website');
    const matching = await log('WEBSITE');
    const unknown = await log('Other');
    const open = await migrateLogProjects();
    expect(await parentOf(matching)).toBe(project);
    expect(await logData(matching)).toMatchObject({ project: 'Website' });
    expect(open.map((o) => o.name)).toEqual(['Other']);
    expect(await parentOf(unknown)).toBeNull();
    expect((await unlinkedProjectNames()).map((o) => o.name)).toEqual(['Other']);
  });
});

describe('a project with a share link', () => {
  function share(projectId: string) {
    useSyncStore.setState({ syncUrl: 'https://example.test', deviceToken: 'token' });
    vi.stubGlobal('fetch', async () =>
      Response.json({
        links: [{ parent_entity_id: projectId, workspace_id: db.getCurrentWorkspaceId(), revoked_at: null, expires_at: null }],
      }),
    );
  }

  it('says so when it is chosen', async () => {
    const shared = await createProject('Client');
    await createProject('Private');
    const task = await make('task', 'task');
    share(shared);
    const view = render(<ProjectPicker entityId={task} />);
    await waitFor(() => expect(view.getByText('Client')).toBeTruthy());
    expect(view.queryByText(SHARED_TEXT)).toBeNull();

    await act(async () => void fireEvent.change(view.getByLabelText('Project'), { target: { value: shared } }));
    await waitFor(() => expect(view.getByText(SHARED_TEXT)).toBeTruthy());
    expect(await parentOf(task)).toBe(shared);
  });

  it('is not linked to old time logs without asking', async () => {
    const project = await createProject('Client');
    share(project);
    const id = await make('x', 'time_log', { start: '2026-07-01T08:00:00.000Z', project: 'client' });
    expect((await migrateLogProjects()).map((o) => o.match?.id)).toEqual([project]);
    expect(await parentOf(id)).toBeNull();
  });
});
