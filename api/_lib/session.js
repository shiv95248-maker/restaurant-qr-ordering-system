// Staff sessions for the Vercel deployment.
//
// The Muse artifact kept sessions in its database. The Vercel deployment
// instead issues self-contained HMAC-signed tokens (role + expiry), so no
// session rows need storing at all. The signing secret is SESSION_SECRET
// when set, otherwise the Blob token (already a strong server-side secret).
// Tokens last 24 hours. Logout is client-side: the screen just discards
// its token.
import crypto from "node:crypto";

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function secret() {
  return (
    process.env.SESSION_SECRET ||
    process.env.BLOB_READ_WRITE_TOKEN ||
    "dev-secret-change-me"
  );
}

export function createSessionToken(role) {
  const payload = JSON.stringify({
    role,
    exp: Date.now() + SESSION_TTL_MS,
  });
  const sig = crypto
    .createHmac("sha256", secret())
    .update(payload)
    .digest("base64url");
  return `${Buffer.from(payload, "utf8").toString("base64url")}.${sig}`;
}

export function verifySessionToken(token) {
  if (!token || typeof token !== "string") return null;
  const dot = token.lastIndexOf(".");
  if (dot <= 0) return null;
  let payload;
  try {
    payload = Buffer.from(token.slice(0, dot), "base64url").toString("utf8");
  } catch {
    return null;
  }
  const expected = crypto
    .createHmac("sha256", secret())
    .update(payload)
    .digest("base64url");
  const actual = token.slice(dot + 1);
  if (
    expected.length !== actual.length ||
    !crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(actual))
  ) {
    return null;
  }
  try {
    const data = JSON.parse(payload);
    if (data.exp < Date.now()) return null;
    if (data.role !== "counter" && data.role !== "kitchen") return null;
    return data.role;
  } catch {
    return null;
  }
}
