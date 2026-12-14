/**
 * Shared types and validation schemas.
 *
 * The product name lives here and only here (`BRAND`). Nothing else in the
 * codebase hardcodes it; the web app reads it at build time and the server
 * reads it for user-agent strings. Renaming the project means editing one
 * constant plus the repo name.
 */
import { z } from 'zod';

/** Single source of truth for the product name. */
export const BRAND = {
  name: 'Koine',
  slug: 'koine',
  tagline:
    'Self-hosted AI chat where you bring your own MCP servers, run tools in per-user sandboxes, share artifacts, and chat with other people, not just models.',
} as const;

// ─── Auth ────────────────────────────────────────────────────────────────

export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const passwordSchema = z.string().min(8).max(200);

export const registerSchema = z.object({
  email: emailSchema,
  password: passwordSchema,
});

export const loginSchema = z.object({
  email: emailSchema,
  password: z.string().min(1).max(200),
});

export type UserRole = 'admin' | 'member';

export interface PublicUser {
  id: string;
  email: string;
  role: UserRole;
}

// ─── Chats ───────────────────────────────────────────────────────────────

export const createChatSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
});

export const sendMessageSchema = z.object({
  content: z.string().min(1).max(20000),
});

export interface ChatSummary {
  id: string;
  title: string;
  createdAt: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  createdAt: string;
}

// ─── MCP ─────────────────────────────────────────────────────────────────

export const mcpServerSchema = z.object({
  name: z.string().trim().min(1).max(60),
  url: z.string().url().max(2000),
  /** Optional bearer token / API key sent to this MCP server only. */
  authHeader: z.string().max(4000).optional(),
});

export interface McpToolSummary {
  name: string;
  description?: string;
}

export interface McpServerSummary {
  id: string;
  name: string;
  url: string;
  tools: McpToolSummary[];
  createdAt: string;
}

export type McpMode = 'open' | 'allowlist';

export interface McpPolicy {
  mode: McpMode;
  domains: string[];
  allowInternal: boolean;
}

// ─── Admin ───────────────────────────────────────────────────────────────

export const policySchema = z.object({
  mode: z.enum(['open', 'allowlist']),
  domains: z.array(z.string().trim().min(1).max(253)).max(200),
  allowInternal: z.boolean(),
});

export const providerSchema = z.object({
  baseUrl: z.string().url().max(2000),
  model: z.string().trim().min(1).max(200),
  /** Omit (or send empty) to keep the stored key unchanged. */
  apiKey: z.string().max(4000).optional(),
  /** Explicitly delete the stored key. Cannot be combined with apiKey. */
  clearApiKey: z.boolean().optional(),
});

// ─── Sandbox ─────────────────────────────────────────────────────────────

export const sandboxRunSchema = z.object({
  code: z.string().min(1).max(50000),
});

export interface SandboxResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  runtime: string;
}

// ─── Artifacts ───────────────────────────────────────────────────────────

export const publishArtifactSchema = z.object({
  title: z.string().trim().min(1).max(120),
  html: z.string().min(1).max(2_000_000),
});

export interface ArtifactSummary {
  id: string;
  title: string;
  ownerEmail: string;
  url: string;
  createdAt: string;
}
