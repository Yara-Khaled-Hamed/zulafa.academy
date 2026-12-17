import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const TMP_VAPID_FILE = '/tmp/zulfi-vapid-keys.json';
const LOCAL_ENV_VAPID_FILE = path.resolve(process.cwd(), '.env.vapid.local');

export interface VapidKeyBundle {
  publicKey: string;
  privateKey: string;
  subject: string;
  persistent: boolean;
}

let cachedVapidBundle: VapidKeyBundle | null = null;

function cleanEnvSecret(value: string | undefined): string {
  return (value || '').trim().replace(/^["']+|["']+$/g, '').trim();
}

function isValidVapidKeyPair(publicKey: string, privateKey: string): boolean {
  try {
    const pubBuf = Buffer.from(publicKey, 'base64url');
    const privBuf = Buffer.from(privateKey, 'base64url');
    return pubBuf.length === 65 && privBuf.length === 32;
  } catch {
    return false;
  }
}

function generateP256VapidKeys(): { publicKey: string; privateKey: string } {
  const curve = crypto.createECDH('prime256v1');
  curve.generateKeys();
  let publicKeyBuffer = curve.getPublicKey();
  let privateKeyBuffer = curve.getPrivateKey();

  if (privateKeyBuffer.length < 32) {
    privateKeyBuffer = Buffer.concat([
      Buffer.alloc(32 - privateKeyBuffer.length, 0),
      privateKeyBuffer,
    ]);
  }
  if (publicKeyBuffer.length < 65) {
    publicKeyBuffer = Buffer.concat([
      Buffer.alloc(65 - publicKeyBuffer.length, 0),
      publicKeyBuffer,
    ]);
  }

  return {
    publicKey: publicKeyBuffer.toString('base64url'),
    privateKey: privateKeyBuffer.toString('base64url'),
  };
}

function readLocalEnvVapidFile(): { publicKey: string; privateKey: string } | null {
  try {
    if (!fs.existsSync(LOCAL_ENV_VAPID_FILE)) return null;
    const raw = fs.readFileSync(LOCAL_ENV_VAPID_FILE, 'utf8');
    let publicKey = '';
    let privateKey = '';
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      if (trimmed.startsWith('VAPID_PUBLIC_KEY=')) {
        publicKey = cleanEnvSecret(trimmed.slice('VAPID_PUBLIC_KEY='.length));
      } else if (trimmed.startsWith('VAPID_PRIVATE_KEY=')) {
        privateKey = cleanEnvSecret(trimmed.slice('VAPID_PRIVATE_KEY='.length));
      }
    }
    if (publicKey && privateKey && isValidVapidKeyPair(publicKey, privateKey)) {
      return { publicKey, privateKey };
    }
  } catch {
    // Ignore file read errors
  }
  return null;
}

function writeLocalEnvVapidFile(pair: { publicKey: string; privateKey: string }): boolean {
  try {
    fs.writeFileSync(
      LOCAL_ENV_VAPID_FILE,
      `VAPID_PUBLIC_KEY=${pair.publicKey}\nVAPID_PRIVATE_KEY=${pair.privateKey}\n`,
      { encoding: 'utf8', mode: 0o600 }
    );
    return true;
  } catch {
    return false;
  }
}

export function getOrCreateVapidKeys(): VapidKeyBundle {
  const envPublic = cleanEnvSecret(process.env.VAPID_PUBLIC_KEY);
  const envPrivate = cleanEnvSecret(process.env.VAPID_PRIVATE_KEY);
  const subject = cleanEnvSecret(process.env.VAPID_SUBJECT) || 'mailto:admin@zulfa.academy';

  if (envPublic && envPrivate && isValidVapidKeyPair(envPublic, envPrivate)) {
    cachedVapidBundle = {
      publicKey: envPublic,
      privateKey: envPrivate,
      subject,
      persistent: true,
    };
    return cachedVapidBundle;
  }

  if (cachedVapidBundle) {
    return cachedVapidBundle;
  }

  const isVercel = Boolean(process.env.VERCEL);

  const localEnvPair = readLocalEnvVapidFile();
  if (localEnvPair) {
    cachedVapidBundle = {
      publicKey: localEnvPair.publicKey,
      privateKey: localEnvPair.privateKey,
      subject,
      persistent: !isVercel,
    };
    return cachedVapidBundle;
  }

  try {
    if (fs.existsSync(TMP_VAPID_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(TMP_VAPID_FILE, 'utf8')) as {
        publicKey?: string;
        privateKey?: string;
      };
      if (
        parsed.publicKey &&
        parsed.privateKey &&
        isValidVapidKeyPair(parsed.publicKey, parsed.privateKey)
      ) {
        const savedLocally = writeLocalEnvVapidFile({
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
        });
        cachedVapidBundle = {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject,
          persistent: !isVercel && savedLocally,
        };
        return cachedVapidBundle;
      }
    }
  } catch {
    // Regenerate cleanly below
  }

  const generated = generateP256VapidKeys();
  const savedLocally = writeLocalEnvVapidFile(generated);
  try {
    fs.writeFileSync(
      TMP_VAPID_FILE,
      JSON.stringify({ publicKey: generated.publicKey, privateKey: generated.privateKey }),
      'utf8'
    );
  } catch {
    // Ignore read-only filesystem errors
  }

  cachedVapidBundle = {
    publicKey: generated.publicKey,
    privateKey: generated.privateKey,
    subject,
    persistent: !isVercel && savedLocally,
  };
  return cachedVapidBundle;
}
