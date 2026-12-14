/**
 * Artifact publishing.
 *
 * The server writes an immutable file and hands the browser a URL on a
 * DIFFERENT origin (ADR 11). Rendering safety lives in the artifact service,
 * which sets a CSP `sandbox` header on every response.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { publishArtifactSchema, type ArtifactSummary } from '@koine/shared';
import { sql, type ArtifactRow } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError, requireUser } from '../lib/http.js';
import { env } from '../env.js';

function urlFor(id: string): string {
  return `${env.ARTIFACT_PUBLIC_BASE_URL.replace(/\/+$/, '')}/a/${id}`;
}

export async function artifactRoutes(app: FastifyInstance): Promise<void> {
  app.post('/artifacts', async (req) => {
    const user = await requireUser(req);
    const input = publishArtifactSchema.parse(req.body);
    // Schema counts UTF-16 code units; enforce the storage limit in bytes.
    if (Buffer.byteLength(input.html, 'utf8') > 2_000_000) {
      throw new HttpError(413, 'artifact html exceeds 2,000,000 bytes');
    }

    const id = randomUUID();
    const storageKey = `${id}.html`;
    await fs.mkdir(env.ARTIFACT_DIR, { recursive: true });
    await fs.writeFile(path.join(env.ARTIFACT_DIR, storageKey), input.html, { mode: 0o444 });

    const rows = await sql<ArtifactRow[]>`
      INSERT INTO artifacts(id, user_id, title, storage_key)
      VALUES (${id}, ${user.id}, ${input.title}, ${storageKey})
      RETURNING *
    `;
    const artifact = rows[0]!;
    await audit(user.id, 'artifact.publish', { artifactId: artifact.id, bytes: input.html.length });

    return {
      artifact: {
        id: artifact.id,
        title: artifact.title,
        ownerEmail: user.email,
        url: urlFor(artifact.id),
        createdAt: artifact.created_at.toISOString(),
      } satisfies ArtifactSummary,
    };
  });

  app.get('/artifacts', async (req) => {
    const user = await requireUser(req);
    // Listing is scoped to the caller. The unguessable URL still shares a
    // specific artifact with anyone the owner sends it to (ADR 11), but the
    // catalogue is not enumerable by every registered account.
    const rows = await sql<Array<ArtifactRow & { email: string }>>`
      SELECT a.*, u.email
      FROM artifacts a
      JOIN users u ON u.id = a.user_id
      WHERE a.user_id = ${user.id}
      ORDER BY a.created_at DESC
      LIMIT 100
    `;
    return {
      artifacts: rows.map((a) => ({
        id: a.id,
        title: a.title,
        ownerEmail: a.email,
        url: urlFor(a.id),
        createdAt: a.created_at.toISOString(),
      })) satisfies ArtifactSummary[],
    };
  });
}
