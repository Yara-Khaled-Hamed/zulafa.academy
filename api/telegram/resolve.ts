import type { IncomingMessage, ServerResponse } from 'http';
import { resolveTelegramPost } from '../_lib/telegramMedia.js';

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }

  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const rawUrl = parsedUrl.searchParams.get('url') || '';
  if (!rawUrl || rawUrl.length > 500) {
    res.statusCode = 400;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ resolved: false, isPublicPost: false, openUrl: '' }));
    return;
  }

  const result = await resolveTelegramPost(rawUrl);
  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, s-maxage=600, stale-while-revalidate=300');
  res.end(JSON.stringify(result));
}
