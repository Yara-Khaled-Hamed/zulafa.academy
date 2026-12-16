import type { IncomingMessage, ServerResponse } from 'http';
import {
  authorizeDispatchRequest,
  dispatchDueNotifications,
  dispatchManualCohortNotification,
} from '../_lib/notifications';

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
    if (chunks.reduce((acc, b) => acc + b.length, 0) > 65536) break;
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
  const action = body.action === 'manual' ? 'manual' : 'auto';

  try {
    if (action === 'manual') {
      if (authCheck.mode !== 'admin') {
        sendJson(res, 403, { error: 'الإرسال اليدوي متاح للمشرفين فقط.' });
        return;
      }
      const title = typeof body.title === 'string' ? body.title.trim() : '';
      const messageBody = typeof body.body === 'string' ? body.body.trim() : '';
      const cohortId = typeof body.cohortId === 'string' ? body.cohortId.trim() : 'all';
      const url = typeof body.url === 'string' ? body.url.trim() : '/#/';

      if (title.length < 2 || messageBody.length < 2) {
        sendJson(res, 400, { error: 'يرجى إدخال عنوان ونص الإشعار قبل الإرسال.' });
        return;
      }

      const result = await dispatchManualCohortNotification({
        cohortId,
        title,
        body: messageBody,
        url,
      });
      sendJson(res, 200, { ok: true, mode: 'manual', ...result });
      return;
    }

    const summary = await dispatchDueNotifications();
    sendJson(res, 200, { ok: true, mode: 'auto', ...summary });
  } catch (err: unknown) {
    const rawMsg = err instanceof Error ? err.message : String(err);
    const lower = rawMsg.toLowerCase();
    const isPermErr = lower.includes('permission_denied') || lower.includes('permission-denied');
    sendJson(res, isPermErr ? 403 : 500, {
      error: isPermErr
        ? 'تعذر الوصول إلى Firestore أو خدمة الإشعارات من الخادم بسبب صلاحيات IAM.'
        : 'تعذر تنفيذ إرسال الإشعارات حالياً.',
    });
  }
}
