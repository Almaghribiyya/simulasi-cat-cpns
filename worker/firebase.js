import { importX509, jwtVerify } from "jose";

const certificatesUrl = "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com";
let certificates;

export class FirebaseUnavailable extends Error {}

async function firebaseKey({ kid }) {
  if (typeof kid !== "string" || !kid) throw new Error("Identitas kunci Firebase tidak valid.");
  if (!certificates || Date.now() >= certificates.expiresAt) {
    try {
      // Reject redirects through the status check, including on Workers without fetch_redirect_error.
      const response = await fetch(certificatesUrl, { redirect: "manual", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw new Error("Gagal memuat sertifikat.");
      const maxAge = Number(/(?:^|,)\s*max-age=(\d+)/iu.exec(response.headers.get("Cache-Control"))?.[1] ?? 0);
      const keys = await Promise.all(Object.entries(await response.json()).map(async ([id, pem]) =>
        [id, await importX509(pem, "RS256")]));
      if (!keys.length) throw new Error("Sertifikat Firebase kosong.");
      certificates = { keys: new Map(keys), expiresAt: Date.now() + maxAge * 1000 };
    } catch (error) {
      throw new FirebaseUnavailable("Sertifikat Firebase belum dapat dimuat.", { cause: error });
    }
  }
  const key = certificates.keys.get(kid);
  if (!key) throw new Error("Kunci Firebase tidak ditemukan.");
  return key;
}

export async function verifyFirebaseUser(token, projectId, selectKey = firebaseKey) {
  const { payload } = await jwtVerify(token, selectKey, {
    algorithms: ["RS256"],
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
    requiredClaims: ["sub", "exp", "iat", "auth_time"],
  });
  const now = Math.floor(Date.now() / 1000);
  if (payload.aud !== projectId || typeof payload.sub !== "string" || !payload.sub || payload.sub.length > 128 ||
      !Number.isInteger(payload.iat) || payload.iat > now ||
      !Number.isInteger(payload.auth_time) || payload.auth_time > now ||
      payload.firebase?.sign_in_provider !== "google.com") {
    throw new Error("Identitas Firebase tidak valid.");
  }
  const name = typeof payload.name === "string" ? payload.name.normalize("NFC").trim() : "";
  const safeName = /^[\p{L}][\p{L}\p{M} .'’-]{0,59}$/u.test(name) ? name : null;
  return { uid: payload.sub, name: safeName };
}
