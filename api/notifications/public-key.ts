import type { IncomingMessage, ServerResponse } from 'http';
import { getOrCreateVapidKeys } from '../_lib/vapid.js';

export default function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== 'GET') {
    res.statusCode = 405;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(JSON.stringify({ error: 'Method Not Allowed' }));
    return;
  }

  try {
    const bundle = getOrCreateVapidKeys();
    res.statusCode = 200;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate');
    res.end(
      JSON.stringify({
        publicKey: bundle.publicKey,
        persistent: bundle.persistent,
        hasEnvTelegramToken: Boolean(process.env.TELEGRAM_BOT_TOKEN?.trim()),
      })
    );
  } catch (err: unknown) {
    console.error('[api/notifications/public-key]', err);
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.end(
      JSON.stringify({
        error: 'تعذر تهيئة مفتاح الإشعارات على الخادم.',
      })
    );
  }
}
