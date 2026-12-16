import type { IncomingMessage, ServerResponse } from 'http';
import { Readable } from 'stream';
import type { ReadableStream as NodeReadableStream } from 'stream/web';
import { isAllowedTelegramCdnUrl } from '../_lib/telegramMedia.js';

async function fetchTelegramMediaWithRedirects(
  initialUrl: string,
  rangeHeader: string | undefined,
  signal: AbortSignal
): Promise<Response | null> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 6; hop++) {
    const allowed = isAllowedTelegramCdnUrl(currentUrl);
    if (!allowed) return null;

    const upstreamHeaders: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    };
    if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
      upstreamHeaders.Range = rangeHeader;
    }

    const upstream = await fetch(allowed.toString(), {
      method: 'GET',
      headers: upstreamHeaders,
      redirect: 'manual',
      signal,
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      const location = upstream.headers.get('location');
      if (!location) return null;
      currentUrl = new URL(location, allowed.toString()).toString();
      continue;
    }

    return upstream;
  }
  return null;
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }

  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const rawUrl = parsedUrl.searchParams.get('url') || '';
  const allowedUrl = isAllowedTelegramCdnUrl(rawUrl);
  if (!allowedUrl) {
    res.statusCode = 400;
    res.end('Invalid media source');
    return;
  }

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const upstream = await fetchTelegramMediaWithRedirects(
      allowedUrl.toString(),
      rangeHeader,
      controller.signal
    );

    if (!upstream) {
      res.statusCode = 502;
      res.end('Invalid Telegram media redirect');
      return;
    }

    if (!upstream.ok && upstream.status !== 206) {
      res.statusCode = upstream.status;
      res.end('Media unavailable');
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    const safeType = /^(video|audio|image|application\/pdf|application\/octet-stream|application\/ogg)/i.test(
      contentType
    )
      ? contentType
      : 'application/octet-stream';

    res.statusCode = upstream.status;
    res.setHeader('Content-Type', safeType);
    res.setHeader('Cache-Control', 'private, max-age=3600');
    res.setHeader('Accept-Ranges', upstream.headers.get('accept-ranges') || 'bytes');

    const contentLength = upstream.headers.get('content-length');
    if (contentLength) res.setHeader('Content-Length', contentLength);

    const contentRange = upstream.headers.get('content-range');
    if (contentRange) res.setHeader('Content-Range', contentRange);

    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeReadableStream);
    nodeStream.on('error', () => {
      if (!res.headersSent) res.statusCode = 502;
      res.end();
    });
    nodeStream.pipe(res);
  } catch {
    if (!res.headersSent) {
      res.statusCode = 502;
      res.end('Failed to stream media');
    }
  }
}
