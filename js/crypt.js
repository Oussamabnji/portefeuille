// Encryption of the files shared on Google Drive — same format as src/main/gdrive.js (PC):
// PBKDF2-SHA256 → AES-256-GCM key; file = JSON { v: 1, alg: 'AES-256-GCM', z: 'gzip' | null, iv, ct }
// where ct = ciphertext + 16-byte tag (WebCrypto layout), all base64.
const enc = new TextEncoder();
const dec = new TextDecoder();

function b64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
const unb64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/** Key derived from the synchronisation password (non-extractable, can be kept in IndexedDB). */
export async function deriveKey(password, salt, iter) {
  const base = await crypto.subtle.importKey('raw', enc.encode(String(password).normalize('NFC')), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: unb64(salt), iterations: iter }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function open(key, text) {
  const env = typeof text === 'string' ? JSON.parse(text) : text;
  if (env.v !== 1 || env.alg !== 'AES-256-GCM') throw new Error('Format de fichier inconnu.');
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(env.iv) }, key, unb64(env.ct));
  let bytes = new Uint8Array(plain);
  if (env.z === 'gzip') {
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return JSON.parse(dec.decode(bytes));
}

export async function seal(key, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(obj)));
  return JSON.stringify({ v: 1, alg: 'AES-256-GCM', z: null, iv: b64(iv), ct: b64(ct) });
}

/** True when the key opens the check value of cle.json (the password is right). */
export async function checkKey(key, keyFile) {
  try { return (await open(key, keyFile.check)).ok === 'portefeuille'; } catch { return false; }
}
