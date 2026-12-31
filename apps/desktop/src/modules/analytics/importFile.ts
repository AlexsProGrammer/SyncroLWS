import { open } from '@tauri-apps/plugin-dialog';
import { invoke } from '@tauri-apps/api/core';
import { getCurrentProfileId, getCurrentWorkspaceId } from '@/core/db';
import { t } from '@/i18n';

/** The path the user picked, or `null`. */
export async function pickDataFile(): Promise<string | null> {
  const selected = await open({
    multiple: false,
    filters: [{ name: t('Tabular Data'), extensions: ['csv', 'tsv', 'tab', 'xlsx', 'xls', 'xlsm', 'ods'] }],
  });
  return typeof selected === 'string' ? selected : null;
}

/** Reads the file into the local tables off the UI thread and returns the row count. */
export async function importDataset(filePath: string, datasetId: string): Promise<number> {
  const profileUuid = getCurrentProfileId();
  const workspaceUuid = getCurrentWorkspaceId();
  if (!profileUuid || !workspaceUuid) throw new Error(t('No active workspace. Open a workspace first.'));
  return invoke<number>('stream_file_to_sqlite', { filePath, datasetId, profileUuid, workspaceUuid });
}
