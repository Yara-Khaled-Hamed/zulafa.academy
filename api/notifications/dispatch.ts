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

async function readJsonBody(req: VercelLikeReq): Promise<Record<string, unknown>> {
  if (req.body && typeof req.body === 'object') {
    return req.body as Record<string, unknown>;
  }
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
    if (chunks.reduce((acc, b) => acc + b.length, 0) > 512 * 1024) break;
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown) {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

export default async function handler(req: VercelLikeReq, res: ServerResponse) {
  if (req.method !== 'POST') {
    sendJson(res, 405, { error: 'Method Not Allowed' });
    return;
  }

  const authCheck = await authorizeDispatchRequest(req.headers.authorization);
  if (authCheck.ok === false) {
    sendJson(res, authCheck.status, { error: authCheck.error });
    return;
  }

  const body = await readJsonBody(req);
  const action =
    body.action === 'broadcast'
      ? 'broadcast'
      : body.action === 'get-vapid-pair'
      ? 'get-vapid-pair'
      : 'auto';

  try {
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
    const classified = classifyNotificationError(err);
    sendJson(res, classified.status, { error: classified.error });
  }
}
