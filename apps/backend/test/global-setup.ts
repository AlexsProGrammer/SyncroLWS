import type { TestProject } from 'vitest/node';
import { createTestDatabase } from './database';

export default async function setup({ provide }: TestProject): Promise<() => Promise<void>> {
  const database = await createTestDatabase();
  provide('databaseUrl', database.url);
  return database.drop;
}

declare module 'vitest' {
  interface ProvidedContext {
    databaseUrl: string;
  }
}
