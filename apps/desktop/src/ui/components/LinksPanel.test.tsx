import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import * as db from '@/core/db';
import * as store from '@/core/entityStore';
import { LinksPanel } from './LinksPanel';

beforeEach(async () => {
  await db.loadProfileDB(crypto.randomUUID());
  await db.loadWorkspaceDB(crypto.randomUUID());
});
afterEach(cleanup);

it('adds a link through the picker and removes it again', async () => {
  const make = async (title: string) =>
    (await store.createEntity({ core: { title }, aspects: [{ aspect_type: 'note' }] })).core.id;
  const a = await make('First');
  const b = await make('Second');
  const view = render(<LinksPanel entityId={a} />);
  fireEvent.click(view.getByRole('button', { name: '+ Link' }));
  await waitFor(() => view.getByText('Second'));
  fireEvent.click(view.getByText('Second'));
  await waitFor(() => view.getByTitle('Remove link'));
  expect((await store.listRelations(a)).map((r) => [r.to_entity_id, r.kind])).toEqual([[b, 'reference']]);
  fireEvent.click(view.getByTitle('Remove link'));
  await waitFor(() => expect(view.queryByTitle('Remove link')).toBeNull());
});
