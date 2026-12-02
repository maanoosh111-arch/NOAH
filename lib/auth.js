import crypto from 'crypto';
import { getAdminPinHash, setAdminPinHashIfUnclaimed } from './db.js';

const SESSION_COOKIE_NAME = 'noah_chef_session';
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days

// Ephemeral in-memory fallback if SESSION_SECRET is not supplied via env
const SESSION_SECRET =
  process.env.SESSION_SECRET && process.env.SESSION_SECRET.trim()
    ? process.env.SESSION_SECRET.trim()
    : crypto.randomBytes(32).toString('hex');

export function hashPin(pin) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pin), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPinHash(pin, storedHash) {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = crypto.scryptSync(String(pin), salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return crypto.timingSafeEqual(keyBuf, derivedBuf);
}

export function timingSafeEqualString(a, b) {
  const bufA = Buffer.from(String(a || ''), 'utf8');
  const bufB = Buffer.from(String(b || ''), 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function isPinConfigured() {
  if (process.env.CHEF_PIN && process.env.CHEF_PIN.trim().length > 0) {
    return { configured: true, source: 'env' };
  }
  const claimedHash = await getAdminPinHash();
  if (claimedHash) {
    return { configured: true, source: 'claimed' };
  }
  return { configured: false, source: 'none' };
}

export async function verifyChefPin(candidatePin) {
  const envPin = (process.env.CHEF_PIN || '').trim();
  if (envPin.length > 0) {
    return timingSafeEqualString(String(candidatePin || '').trim(), envPin);
  }
  const claimedHash = await getAdminPinHash();
  if (!claimedHash) return false;
  return verifyPinHash(String(candidatePin || '').trim(), claimedHash);
}

export async function claimInitialChefPin(newPin) {
  const envPin = (process.env.CHEF_PIN || '').trim();
  if (envPin.length > 0) {
    return { ok: false, reason: 'already_configured' };
  }
  const clean = String(newPin || '').trim();
  if (clean.length < 4 || clean.length > 64) {
    return { ok: false, reason: 'invalid_length' };
  }
  const hash = hashPin(clean);
  const claimed = await setAdminPinHashIfUnclaimed(hash);
  if (!claimed) {
    return { ok: false, reason: 'already_claimed' };
  }
  return { ok: true };
}

export function createSessionToken() {
  const payload = {
    role: 'chef',
    exp: Date.now() + SESSION_TTL_MS,
    nonce: crypto.randomBytes(8).toString('hex'),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return false;
  const [encoded, sig] = token.split('.');
  if (!encoded || !sig) return false;

  const expectedSig = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encoded)
    .digest('base64url');

  if (!timingSafeEqualString(sig, expectedSig)) return false;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.role !== 'chef') return false;
    if (typeof payload.exp !== 'number' || payload.exp < Date.now()) return false;
    return true;
  } catch {
    return false;
  }
}

export function parseCookies(cookieHeader) {
  const map = {};
  if (!cookieHeader) return map;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (key) {
      map[key] = decodeURIComponent(val);
    }
  }
  return map;
}

export function extractTokenFromRequest(req) {
  const authHeader = req.headers.authorization || '';
  if (authHeader.startsWith('Bearer ')) {
    const bearer = authHeader.slice(7).trim();
    if (bearer) return bearer;
  }
  const cookies = parseCookies(req.headers.cookie || '');
  return cookies[SESSION_COOKIE_NAME] || '';
}

export function setSessionCookie(res, token) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/; Max-Age=${Math.floor(
      SESSION_TTL_MS / 1000
    )}; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

export function clearSessionCookie(res) {
  res.setHeader(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=None; Partitioned`
  );
}

export function requireChefAuth(req, res, next) {
  const token = extractTokenFromRequest(req);
  if (!verifySessionToken(token)) {
    return res.status(401).json({ error: 'غير مصرح بالدخول. يرجى تسجيل الدخول أولاً.' });
  }

  // CSRF check for cookie-authenticated mutations when no Bearer header is used
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method)) {
    const hasBearer = (req.headers.authorization || '').startsWith('Bearer ');
    const hasCustomHeader = Boolean(req.headers['x-requested-with']);
    const origin = req.headers.origin;
    const host = req.headers['x-forwarded-host'] || req.headers.host;
    let originMatches = false;
    if (origin && host) {
      try {
        originMatches = new URL(origin).host === host;
      } catch {
        originMatches = false;
      }
    }
    if (!hasBearer && !hasCustomHeader && !originMatches) {
      return res.status(403).json({ error: 'طلب غير موثوق المصدر.' });
    }
  }

  return next();
}
