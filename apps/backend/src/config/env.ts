import 'dotenv/config';
import { z } from 'zod';

/**
 * Strict environment variable validation.
 * The backend MUST crash immediately on startup if any required variable
 * is missing or malformed — fail-fast principle.
 */
const envSchema = z.object({
  // ── Required ────────────────────────────────────────────────────────────────
  DATABASE_URL: z
    .string()
    .url('DATABASE_URL must be a valid PostgreSQL connection string')
    .startsWith('postgresql://', 'DATABASE_URL must use the postgresql:// scheme'),

  MINIO_URL: z
    .string()
    .url('MINIO_URL must be a valid URL (e.g. http://localhost:9000)'),

  JWT_SECRET: z
    .string()
    .min(32, 'JWT_SECRET must be at least 32 characters for adequate security'),

  // ── Optional with defaults ──────────────────────────────────────────────────
  PORT: z.coerce.number().int().positive().default(3000),

  POWERSYNC_URL: z
    .string()
    .url('POWERSYNC_URL must be a valid URL')
    .optional()
    .default('http://localhost:8080'),

  MINIO_BUCKET: z.string().default('syncrohws-files'),
  MINIO_ACCESS_KEY: z.string().default('syncrohws'),
  MINIO_SECRET_KEY: z.string().default('syncrohws_secret'),

  // ── Operation ───────────────────────────────────────────────────────────────
  NODE_ENV: z.string().default('development'),
  /** Comma-separated browser origins allowed in addition to the desktop app. */
  CORS_ORIGINS: z
    .string()
    .default('')
    .transform((v) => v.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean)),
  /** Express `trust proxy`: number of reverse proxies, or an address list. */
  TRUST_PROXY: z
    .string()
    .optional()
    .transform((v) => (v && /^\d+$/.test(v) ? Number(v) : v || false)),
  /** Largest file that can be uploaded. */
  MAX_FILE_BYTES: z.coerce.number().int().positive().default(1024 * 1024 * 1024),
  /** Sum of all files of one workspace. */
  MAX_WORKSPACE_BYTES: z.coerce.number().int().positive().default(20 * 1024 * 1024 * 1024),
  /** Where unfinished uploads are kept. */
  UPLOAD_DIR: z.string().default('/tmp/syncro_staging'),
  AUDIT_RETENTION_DAYS: z.coerce.number().int().positive().default(180),

  // ── Owner bootstrap (used only if `owner` table empty on startup) ───────────
  OWNER_BOOTSTRAP_EMAIL: z.string().email().optional(),
  OWNER_BOOTSTRAP_PASSWORD: z.string().min(1).optional(),

  // ── Token lifetimes (seconds) ──────────────────────────────────────────────
  OWNER_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60),         // 1h (legacy/backcompat)
  USER_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 8),      // 8h (Phase P)
  PW_CHANGE_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 5),      // 5min scoped pw-change token
  DEVICE_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24 * 90), // 90d, renewed while in use
});

export type Env = z.infer<typeof envSchema>;

/** Values published in this repository or common defaults. */
const EXAMPLE_VALUES = [
  'change-me',
  'syncrohws',
  'syncrohws_secret',
  'minioadmin',
  'postgres',
  'password',
  'test-only-secret',
];

const isExample = (value: string): boolean =>
  EXAMPLE_VALUES.includes(value) || /^(change-me|test-only-secret)/.test(value);

/** Secrets that must not reach a production server. */
export function exampleSecrets(config: Env): string[] {
  const secrets: [string, string][] = [
    ['JWT_SECRET', config.JWT_SECRET],
    ['DATABASE_URL (password)', decodeURIComponent(new URL(config.DATABASE_URL).password)],
    ['MINIO_SECRET_KEY', config.MINIO_SECRET_KEY],
  ];
  return secrets.filter(([, value]) => isExample(value)).map(([name]) => name);
}

function validateEnv(): Env {
  const result = envSchema.safeParse(process.env);

  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `  ✗ ${issue.path.join('.')}: ${issue.message}`)
      .join('\n');

    console.error(
      '\n╔══════════════════════════════════════════════════════════╗\n' +
      '║        ENVIRONMENT VALIDATION FAILED — ABORTING         ║\n' +
      '╚══════════════════════════════════════════════════════════╝\n\n' +
      `${formatted}\n\n` +
      'Ensure all required variables are set in your .env file.\n',
    );

    process.exit(1);
  }

  if (result.data.NODE_ENV === 'production') {
    const weak = exampleSecrets(result.data);
    if (weak.length > 0) {
      console.error(
        `[backend] Refusing to start in production with example values: ${weak.join(', ')}. ` +
          'Set your own secrets (docs/server.md).',
      );
      process.exit(1);
    }
  }

  return result.data;
}

export const env = validateEnv();
