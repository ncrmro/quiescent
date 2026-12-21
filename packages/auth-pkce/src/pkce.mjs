// Zero-dependency RFC 7636 PKCE (S256), CSRF state, and OIDC nonce utilities.
// Compatible with browsers, Cloudflare Workers, and Node.js (>=19) via Web Crypto.

const CODE_VERIFIER_RE = /^[A-Za-z0-9._~-]{43,128}$/;

function getWebCrypto() {
  const c = globalThis.crypto;
  if (!c || typeof c.getRandomValues !== "function" || !c.subtle) {
    throw new Error("Web Crypto API (globalThis.crypto.subtle) is required");
  }
  return c;
}

/** Encode a Uint8Array as unpadded base64url (RFC 4648 §5). */
export function base64UrlEncode(bytes) {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

/** Decode an unpadded base64url string into a Uint8Array. */
export function base64UrlDecode(input) {
  if (typeof input !== "string" || input.length === 0) {
    throw new Error("base64url input must be a non-empty string");
  }
  const normalized = input.replace(/-/g, "+").replace(/_/g, "/");
  const pad = normalized.length % 4 === 0 ? "" : "=".repeat(4 - (normalized.length % 4));
  const binary = atob(normalized + pad);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/** Generate cryptographically random bytes encoded as base64url. */
export function randomBase64Url(byteLength = 32) {
  if (!Number.isInteger(byteLength) || byteLength < 16) {
    throw new RangeError("byteLength must be an integer >= 16");
  }
  const bytes = new Uint8Array(byteLength);
  getWebCrypto().getRandomValues(bytes);
  return base64UrlEncode(bytes);
}

/**
 * Generate an RFC 7636 code_verifier (43–128 unreserved characters).
 * Default 32 random bytes yields a 43-character base64url string (256 bits of entropy).
 */
export function generateCodeVerifier(byteLength = 32) {
  if (!Number.isInteger(byteLength) || byteLength < 32 || byteLength > 96) {
    throw new RangeError("PKCE code_verifier byteLength must be between 32 and 96");
  }
  return randomBase64Url(byteLength);
}

/**
 * Compute RFC 7636 S256 code_challenge = BASE64URL-ENCODE(SHA256(ASCII(code_verifier))).
 */
export async function computeCodeChallenge(codeVerifier) {
  if (typeof codeVerifier !== "string" || !CODE_VERIFIER_RE.test(codeVerifier)) {
    throw new Error(
      "Invalid PKCE code_verifier: must be 43-128 characters from [A-Za-z0-9._~-]",
    );
  }
  const data = new TextEncoder().encode(codeVerifier);
  const digest = await getWebCrypto().subtle.digest("SHA-256", data);
  return base64UrlEncode(new Uint8Array(digest));
}

/** Generate a complete S256 PKCE verifier + challenge pair. */
export async function createPkcePair(byteLength = 32) {
  const codeVerifier = generateCodeVerifier(byteLength);
  const codeChallenge = await computeCodeChallenge(codeVerifier);
  return {
    codeVerifier,
    codeChallenge,
    codeChallengeMethod: "S256",
  };
}

/** Generate an opaque CSRF state token (256 bits by default). */
export function generateState(byteLength = 32) {
  return randomBase64Url(byteLength);
}

/** Generate an OIDC replay-protection nonce (256 bits by default). */
export function generateNonce(byteLength = 32) {
  return randomBase64Url(byteLength);
}

/**
 * Constant-time UTF-8 string comparison.
 * Avoids early-exit timing leaks when verifying OAuth state or OIDC nonce.
 */
export function constantTimeEqual(expected, actual) {
  if (typeof expected !== "string" || typeof actual !== "string") {
    return false;
  }
  const encoder = new TextEncoder();
  const a = encoder.encode(expected);
  const b = encoder.encode(actual);
  const maxLen = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < maxLen; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0 && a.length > 0;
}

export class StateMismatchError extends Error {
  constructor(message = "OAuth state mismatch (possible CSRF)") {
    super(message);
    this.name = "StateMismatchError";
  }
}

/**
 * Verify OAuth callback state in constant time.
 * Returns true on match; throws StateMismatchError when throwOnMismatch is true (default).
 */
export function verifyState(expected, actual, { throwOnMismatch = true } = {}) {
  const ok = constantTimeEqual(expected, actual);
  if (!ok && throwOnMismatch) {
    throw new StateMismatchError();
  }
  return ok;
}

/**
 * Decode a JWT payload without verifying its cryptographic signature.
 * Safe for reading claims from an id_token received directly over TLS from a
 * trusted token_endpoint (RFC 6749 / OIDC Core §3.1.3.7); server-side session
 * middleware should still verify JWKS signatures when accepting bearer JWTs.
 */
export function decodeJwtPayload(jwt) {
  if (typeof jwt !== "string") {
    throw new Error("JWT must be a string");
  }
  const parts = jwt.split(".");
  if (parts.length !== 3) {
    throw new Error("Invalid JWT format: expected 3 dot-separated segments");
  }
  const bytes = base64UrlDecode(parts[1]);
  return JSON.parse(new TextDecoder().decode(bytes));
}
