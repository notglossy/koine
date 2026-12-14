/**
 * Environment validation. Fails fast at boot rather than serving a
 * half-configured instance.
 */
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  PORT: z.coerce.number().default(3000),

  DATABASE_URL: z.string().min(1),

  /** Base64-encoded 32-byte key-encryption key. See .env.example. */
  KOINE_MASTER_KEY: z.string().min(1),

  /** Origin the browser uses. Enforced on state-changing requests. */
  APP_ORIGIN: z.string().default('http://localhost:3000'),
  /** A DIFFERENT origin from APP_ORIGIN. Artifacts must never share it. */
  ARTIFACT_PUBLIC_BASE_URL: z.string().default('http://localhost:8081'),
  ARTIFACT_DIR: z.string().default('/data/artifacts'),

  SANDBOX_RUNNER_URL: z.string().default('http://sandbox-runner:8090'),
  SANDBOX_RUNNER_TOKEN: z.string().default('dev-runner-token-change-me'),

  REGISTRATION_OPEN: z.enum(['true', 'false']).default('true'),

  /** Optional default provider. Overridden by the admin-configured one. */
  PROVIDER_BASE_URL: z.string().optional(),
  PROVIDER_API_KEY: z.string().optional(),
  PROVIDER_MODEL: z.string().optional(),
});

export const env = envSchema.parse(process.env);

/** The bundled demo provider, used when no provider is configured. */
export const DEMO_PROVIDER = {
  baseUrl: 'http://demo:4100/v1',
  model: 'demo-model',
} as const;
