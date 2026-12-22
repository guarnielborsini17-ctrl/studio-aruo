import { handleUpload, type HandleUploadBody } from '@vercel/blob/client';
import type { VercelRequest } from '@vercel/node';
import type { IncomingMessage } from 'node:http';
import { sql } from './db.js';

const IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const;
const IMAGE_CONTENT_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
const MAXIMUM_SIZE_IN_BYTES = 8 * 1024 * 1024;
const DEFAULT_BETA_WORK_LIMIT = 10;

function getBetaWorkLimit() {
  const value = process.env.BETA_WORK_LIMIT;
  if (!value || !/^\d+$/.test(value)) return DEFAULT_BETA_WORK_LIMIT;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : DEFAULT_BETA_WORK_LIMIT;
}

function isAllowedImagePath(pathname: string) {
  const lower = pathname.toLowerCase();
  return IMAGE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export async function createBlobUploadResponse(
  body: HandleUploadBody,
  userId: string,
  request: VercelRequest | IncomingMessage
) {
  return handleUpload({
    body,
    request,
    onBeforeGenerateToken: async (pathname) => {
      if (!isAllowedImagePath(pathname)) {
        throw new Error('Only image uploads are allowed');
      }

      if (pathname.startsWith('works/')) {
        const rows = await sql`
          SELECT
            u.account_type,
            (SELECT COUNT(*)::int FROM works WHERE user_id = u.id) AS cnt
          FROM users u
          WHERE u.id = ${userId}
          LIMIT 1
        `;
        const accountType = rows[0]?.account_type;
        const count = Number(rows[0]?.cnt ?? 0);
        if (accountType && accountType !== 'permanent' && count >= getBetaWorkLimit()) {
          throw new Error('work_limit_reached');
        }
      }

      return {
        allowedContentTypes: [...IMAGE_CONTENT_TYPES],
        maximumSizeInBytes: MAXIMUM_SIZE_IN_BYTES,
        tokenPayload: JSON.stringify({ userId }),
      };
    },
    onUploadCompleted: async () => {},
  });
}
