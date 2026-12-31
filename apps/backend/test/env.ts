// Runs before every test file, so the values are in place before `src/` is imported.
import { inject } from 'vitest';
import { testEnv } from './database';

Object.assign(process.env, testEnv(inject('databaseUrl')));
