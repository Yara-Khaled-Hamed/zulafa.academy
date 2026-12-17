import type { IncomingMessage, ServerResponse } from 'http';
import {
  authorizeDispatchRequest,
  classifyNotificationError,
  dispatchDueNotifications,
  dispatchFreeMultiChannelNotification,
  getOrCreateVapidKeys,
  type TelegramTargetInput,
  type WebPushTargetInput,
} from '../_lib/notifications.js';

type VercelLikeReq = IncomingMessage & { body?: unknown };

const MAX_DISPATCH_BODY_BYTES = 4 * 1024 * 1024;

async function readJsonBody(
  req: VercelLikeReq
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; status: number; error: string }> {
  if (req.body && typeof req.body === 'object') {
    return { ok: true, data: req.body as Record<string, unknown> };
  }
  if (typeof req.body === 'string') {
    if (Buffer.byteLength(req.body, 'utf8') > MAX_DISPATCH_BODY_BYTES) {
      return { ok: false, status: 413, error: 'حجم دفعة الإشعارات كبير جداً.' };
    }
    try {
      return { ok: true, data: JSON.parse(req.body) as Record<string, unknown> };
    } catch {
      return { ok: false, status: 400, error: 'تنسيق بيانات الطلب غير صالح.' };
    }
  }
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer);
    totalBytes += buf.length;
    if (totalBytes > MAX_DISPATCH_BODY_BYTES) {
      return { ok: false, status: 413, error: 'حجم دفعة الإشعارات كبير جداً.' };
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return { ok: true, data: {} };
  try {
    return { ok: true, data: JSON.parse(raw) as Record<string, unknown> };
  } catch {
    return { ok: false, status: 400, error: 'تعذر قراءة بيانات طلب الإرسال.' };
  }
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export default async function handler(req: VercelLikeReq, res: ServerResponse) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  try {
    const authCheck = await authorizeDispatchRequest(req.headers.authorization);
    if (authCheck.ok === false) {
      sendJson(res, authCheck.status, { error: authCheck.error });
      return;
    }

    if (req.method === 'GET') {
      if (authCheck.mode !== 'cron') {
        sendJson(res, 405, { error: 'GET is reserved for scheduled cron jobs.' });
        return;
      }
      const summary = await dispatchDueNotifications();
      sendJson(res, 200, { ok: true, mode: 'auto', ...summary });
      return;
    }

    const parsedBody = await readJsonBody(req);
    if (parsedBody.ok === false) {
      sendJson(res, parsedBody.status, { error: parsedBody.error });
      return;
    }

    const body = parsedBody.data;
    const action =
      body.action === 'broadcast'
        ? 'broadcast'
        : body.action === 'get-vapid-pair'
        ? 'get-vapid-pair'
        : 'auto';

    if (action === 'get-vapid-pair') {
      if (authCheck.mode !== 'admin') {
        sendJson(res, 403, { error: 'هذه الصلاحية للمشرفين فقط.' });
        return;
      }
      const bundle = getOrCreateVapidKeys();
      sendJson(res, 200, {
        ok: true,
        publicKey: bundle.publicKey,
        privateKey: bundle.privateKey,
        persistent: bundle.persistent,
      });
      return;
    }

    if (action === 'broadcast') {
      if (authCheck.mode !== 'admin') {
        sendJson(res, 403, { error: 'الإرسال المباشر متاح للمشرفين فقط.' });
        return;
      }
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const messageBody = typeof body.body === 'string' ? body.body.trim() : '';
      const url = typeof body.url === 'string' ? body.url.trim() : '/#/';
      const appOrigin = typeof body.appOrigin === 'string' ? body.appOrigin.trim() : undefined;
      const tag = typeof body.tag === 'string' ? body.tag.trim() : undefined;

      if (title.length < 2 || messageBody.length < 2) {
        sendJson(res, 400, { error: 'يرجى إدخال عنوان ونص الإشعار قبل الإرسال.' });
        return;
      }

      const delayMsRaw = typeof body.delayMs === 'number' ? body.delayMs : 0;
      const delayMs = Math.min(6000, Math.max(0, Math.floor(delayMsRaw)));
      if (delayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, delayMs));
      }

      const result = await dispatchFreeMultiChannelNotification({
        title,
        body: messageBody,
        url,
        appOrigin,
        tag,
        webPushTargets: Array.isArray(body.webPushTargets)
          ? (body.webPushTargets as WebPushTargetInput[])
          : [],
        ntfyTopics: Array.isArray(body.ntfyTopics) ? (body.ntfyTopics as string[]) : [],
        telegramTargets: Array.isArray(body.telegramTargets)
          ? (body.telegramTargets as TelegramTargetInput[])
          : [],
      });

      sendJson(res, 200, { ok: true, mode: 'broadcast', ...result });
      return;
    }

    const summary = await dispatchDueNotifications();
    sendJson(res, 200, { ok: true, mode: 'auto', ...summary });
  } catch (err: unknown) {
    console.error('[api/notifications/dispatch]', err);
    const classified = classifyNotificationError(err);
    sendJson(res, classified.status, { error: classified.error });
  }
}
