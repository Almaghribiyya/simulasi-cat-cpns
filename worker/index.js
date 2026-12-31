import { FirebaseUnavailable, verifyFirebaseUser } from "./firebase.js";
import { boardMethods, leaderboard } from "./leaderboard.js";

const methods = new Map([
  ["/api/auth/config", "GET"],
  ["/api/me", "GET"],
  ["/api/account/session", "POST"],
  ...boardMethods,
]);

function json(data, status = 200, extraHeaders = {}) {
  return Response.json(data, { status, headers: {
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  } });
}

function failure(error, status, headers) {
  return json({ error }, status, headers);
}

async function limit(binding, key) {
  if (!(await binding.limit({ key })).success) {
    return failure("RATE_LIMITED", 429, { "Retry-After": "60" });
  }
  return null;
}

function webConfig(value) {
  const { apiKey, authDomain, projectId, appId } = value ?? {};
  if (![apiKey, authDomain, projectId, appId].every((field) => typeof field === "string" && field.length > 0)) {
    throw new Error("Konfigurasi Firebase Web belum lengkap.");
  }
  return { apiKey, authDomain, projectId, appId };
}

export function createWorker(verifyUser = verifyFirebaseUser) {
  return {
    async fetch(request, env) {
      const url = new URL(request.url);
      if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);

      const method = methods.get(url.pathname);
      if (!method) return failure("NOT_FOUND", 404);
      if (request.method !== method) return failure("METHOD_NOT_ALLOWED", 405, { Allow: method });
      const origin = request.headers.get("Origin");
      if (origin && origin !== url.origin) return failure("ORIGIN_NOT_ALLOWED", 403);

      try {
        const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
        const edgeLimit = await limit(env.RL_EDGE, ip);
        if (edgeLimit) return edgeLimit;
        const config = webConfig(env.FIREBASE_WEB_CONFIG);
        if (url.pathname === "/api/auth/config") return json(config);

        const header = request.headers.get("Authorization") ?? "";
        const token = header.length <= 8192 && /^Bearer ([\w-]+\.[\w-]+\.[\w-]+)$/iu.exec(header)?.[1];
        let identity;
        if (token) {
          try {
            identity = await verifyUser(token, config.projectId);
          } catch (error) {
            if (error instanceof FirebaseUnavailable) throw error;
          }
        }
        if (!identity) {
          return await limit(env.RL_INVALID, ip) ?? failure("UNAUTHENTICATED", 401);
        }

        const { uid } = identity;
        const accountLimit = await limit(env.RL_ACCOUNT, uid);
        if (accountLimit) return accountLimit;
        if (url.pathname === "/api/account/session") {
          await env.DB.prepare("INSERT INTO accounts (uid, created_at_ms) VALUES (?, ?) ON CONFLICT (uid) DO NOTHING")
            .bind(uid, Date.now()).run();
        }
        const account = await env.DB.prepare("SELECT created_at_ms, blocked FROM accounts WHERE uid = ?").bind(uid).first();
        if (!account) return failure("ACCOUNT_NOT_FOUND", 404);
        if (account.blocked) return failure("ACCOUNT_BLOCKED", 403);
        if (boardMethods.has(url.pathname)) {
          const result = await leaderboard(request, env, identity);
          return json(result.body, result.status);
        }
        return json({ createdAt: new Date(account.created_at_ms).toISOString() });
      } catch {
        return failure("SERVICE_UNAVAILABLE", 503);
      }
    },
  };
}

export default createWorker();
