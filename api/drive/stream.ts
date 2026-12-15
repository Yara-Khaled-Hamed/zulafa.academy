import type { IncomingMessage, ServerResponse } from 'http';
import { Readable } from 'stream';
import type { ReadableStream as NodeReadableStream } from 'stream/web';

const DRIVE_ID_RE = /^[a-zA-Z0-9_-]{10,120}$/;

function isAllowedDriveHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'drive.google.com' ||
    host === 'docs.google.com' ||
    host === 'drive.usercontent.google.com' ||
    host.endsWith('.googleusercontent.com')
  );
}

function extractDriveConfirmUrl(html: string, fallbackDriveId: string): string | null {
  const actionMatch = html.match(/action=["'](https:\/\/drive\.usercontent\.google\.com\/download[^"']*)["']/i);
  const confirmMatch = html.match(/name=["']confirm["']\s+value=["']([^"']+)["']/i);
  const uuidMatch = html.match(/name=["']uuid["']\s+value=["']([^"']+)["']/i);
  if (actionMatch?.[1]) {
    const base = actionMatch[1].replace(/&amp;/g, '&');
    const url = new URL(base);
    url.searchParams.set('id', fallbackDriveId);
    url.searchParams.set('export', 'download');
    url.searchParams.set('confirm', confirmMatch?.[1] || 't');
    if (uuidMatch?.[1]) url.searchParams.set('uuid', uuidMatch[1]);
    return url.toString();
  }
  const directMatch = html.match(/href=["'](https:\/\/[^"']*confirm=[^"']+)["']/i);
  if (directMatch?.[1]) {
    return directMatch[1].replace(/&amp;/g, '&');
  }
  return null;
}

async function fetchDriveWithRedirects(
  initialUrl: string,
  rangeHeader: string | undefined,
  signal: AbortSignal
): Promise<Response | null> {
  let currentUrl = initialUrl;
  for (let hop = 0; hop < 8; hop++) {
    const parsed = new URL(currentUrl);
    if (parsed.protocol !== 'https:' || !isAllowedDriveHost(parsed.hostname)) {
      return null;
    }

    const headers: Record<string, string> = {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36',
    };
    if (rangeHeader && /^bytes=\d*-\d*$/i.test(rangeHeader)) {
      headers.Range = rangeHeader;
    }

    const response = await fetch(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal,
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (!location) return null;
      currentUrl = new URL(location, currentUrl).toString();
      continue;
    }

    return response;
  }

  return null;
}

async function resolveDriveMediaResponse(
  driveId: string,
  rangeHeader: string | undefined,
  signal: AbortSignal
): Promise<Response | null> {
  const candidates = [
    `https://drive.usercontent.google.com/download?id=${encodeURIComponent(driveId)}&export=download&confirm=t`,
    `https://drive.google.com/uc?export=download&id=${encodeURIComponent(driveId)}&confirm=t`,
  ];

  for (const candidate of candidates) {
    const resp = await fetchDriveWithRedirects(candidate, rangeHeader, signal);
    if (!resp) continue;

    const ct = resp.headers.get('content-type') || '';
    if (resp.ok && /text\/html/i.test(ct)) {
      const html = await resp.text().catch(() => '');
      const confirmUrl = extractDriveConfirmUrl(html, driveId);
      if (confirmUrl) {
        const confirmed = await fetchDriveWithRedirects(confirmUrl, rangeHeader, signal);
        if (confirmed) return confirmed;
      }
      continue;
    }

    if (resp.ok || resp.status === 206) {
      return resp;
    }
  }

  return fetchDriveWithRedirects(candidates[0], rangeHeader, signal);
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method Not Allowed');
    return;
  }

  const parsedUrl = new URL(req.url || '/', 'http://localhost');
  const driveId = (parsedUrl.searchParams.get('id') || '').trim();
  if (!DRIVE_ID_RE.test(driveId)) {
    res.statusCode = 400;
    res.end('Invalid Google Drive file id');
    return;
  }

  const controller = new AbortController();
  req.on('close', () => controller.abort());

  try {
    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const upstream = await resolveDriveMediaResponse(driveId, rangeHeader, controller.signal);

    if (!upstream) {
      res.statusCode = 502;
      res.end('Invalid redirect from Google Drive');
      return;
    }

    if (!upstream.ok && upstream.status !== 206) {
      res.statusCode = upstream.status;
      res.end('Drive media unavailable');
      return;
    }

    const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
    if (/text\/html/i.test(contentType)) {
      res.statusCode = 403;
      res.end('Google Drive file is not publicly downloadable');
      return;
    }

    const safeType = /^(audio|video|application\/octet-stream|application\/ogg)/i.test(contentType)
      ? contentType
      : 'application/octet-stream';

    res.statusCode = upstream.status;
    res.setHeader('Content-Type', safeType);
    res.setHeader('Cache-Control', 'private, max-age=3600');

    const acceptRanges = upstream.headers.get('accept-ranges');
    res.setHeader('Accept-Ranges', acceptRanges || 'bytes');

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
      res.end('Failed to stream Google Drive media');
    }
  }
}
