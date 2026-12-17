import crypto from 'crypto';
import fs from 'fs';

const TMP_VAPID_FILE = '/tmp/zulfi-vapid-keys.json';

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
        cachedVapidBundle = {
          publicKey: parsed.publicKey,
          privateKey: parsed.privateKey,
          subject,
          persistent: false,
        };
        return cachedVapidBundle;
      }
    }
  } catch {
    // Regenerate cleanly below
  }

  const generated = generateP256VapidKeys();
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
    persistent: false,
  };
  return cachedVapidBundle;
}
