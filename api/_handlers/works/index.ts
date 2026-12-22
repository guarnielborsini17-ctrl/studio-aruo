import type { VercelRequest, VercelResponse } from '@vercel/node';
import { mapWork, sql } from '../../_lib/db.js';
import { requireMethod, requireUser, sendJson, textValue } from '../../_lib/http.js';

const PUBLIC_BLOB_HOST_SUFFIX = '.public.blob.vercel-storage.com';
const BLOB_HOST_SUFFIX = '.blob.vercel-storage.com';
const INLINE_IMAGE_PREFIXES = ['data:image/png;base64,', 'data:image/jpeg;base64,', 'data:image/webp;base64,'] as const;

function queryText(value: string | string[] | undefined) {
  return textValue(Array.isArray(value) ? value[0] : value);
}

function isValidBlobImageUrl(value: string) {
  try {
    const url = new URL(value);
    const hostname = url.hostname.toLowerCase();

    return (
      url.protocol === 'https:' &&
      url.pathname !== '/' &&
      (hostname.endsWith(PUBLIC_BLOB_HOST_SUFFIX) ||
        hostname === 'blob.vercel-storage.com' ||
        hostname.endsWith(BLOB_HOST_SUFFIX))
    );
  } catch {
    return false;
  }
}

function isValidInlineImageUrl(value: string) {
  const lower = value.toLowerCase();
  return INLINE_IMAGE_PREFIXES.some((prefix) => lower.startsWith(prefix));
}

export function isAcceptedWorkImageInput(value: string) {
  return isValidBlobImageUrl(value) || isValidInlineImageUrl(value);
}

export const MAX_WORKS_PER_BETA_USER = 10;

export function getBetaWorkLimit(value: string | undefined = process.env.BETA_WORK_LIMIT) {
  if (!value || !/^\d+$/.test(value)) {
    return MAX_WORKS_PER_BETA_USER;
  }
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : MAX_WORKS_PER_BETA_USER;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (!requireMethod(req, res, ['GET', 'POST'])) {
    return;
  }

  if (req.method === 'GET') {
    const userId = queryText(req.query.userId);
    const rows = userId
      ? await sql`SELECT * FROM works WHERE user_id = ${userId} ORDER BY created_at DESC`
      : await sql`SELECT * FROM works ORDER BY created_at DESC LIMIT 80`;

    sendJson(res, 200, { works: rows.map((row) => mapWork(row as Parameters<typeof mapWork>[0])) });
    return;
  }

  const user = await requireUser(req, res);
  if (!user) {
    return;
  }

  const title = textValue(req.body?.title);
  const description = textValue(req.body?.description);
  const imageUrl = textValue(req.body?.imageUrl);
  const imagePath = textValue(req.body?.imagePath);

  if (!title) {
    sendJson(res, 400, { error: 'invalid_work' });
    return;
  }

  if (!imageUrl || !isAcceptedWorkImageInput(imageUrl)) {
    sendJson(res, 400, { error: 'invalid_work_image' });
    return;
  }

  const betaWorkLimit = getBetaWorkLimit();
  const rows = await sql`
    WITH work_lock AS (
      SELECT pg_advisory_xact_lock(hashtextextended(${user.id}, 0))
    ),
    account AS (
      SELECT id, account_type
      FROM users
      CROSS JOIN work_lock
      WHERE id = ${user.id}
      LIMIT 1
    ),
    existing_count AS (
      SELECT COUNT(*)::int AS cnt
      FROM works
      CROSS JOIN work_lock
      WHERE user_id = ${user.id}
    ),
    inserted AS (
      INSERT INTO works (user_id, title, description, image_url, image_path)
      SELECT account.id, ${title}, ${description}, ${imageUrl}, ${imagePath}
      FROM account
      CROSS JOIN existing_count
      WHERE account.account_type = 'permanent' OR existing_count.cnt < ${betaWorkLimit}
      RETURNING *
    )
    SELECT
      (SELECT account_type FROM account) AS account_type,
      (SELECT cnt FROM existing_count) AS existing_count,
      inserted.*
    FROM (SELECT 1) AS _seed
    LEFT JOIN inserted ON true
  `;

  const row = rows[0] as (Parameters<typeof mapWork>[0] & {
    id?: string | null;
    account_type?: string | null;
    existing_count?: number | null;
  }) | undefined;

  if (!row?.account_type) {
    sendJson(res, 401, { error: 'unauthenticated' });
    return;
  }

  if (!row.id) {
    sendJson(res, 409, {
      error: 'work_limit_reached',
      limit: betaWorkLimit,
      current: Number(row.existing_count ?? betaWorkLimit),
    });
    return;
  }

  sendJson(res, 201, { work: mapWork(row) });
}
