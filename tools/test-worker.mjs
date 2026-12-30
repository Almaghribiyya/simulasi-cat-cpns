import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { generateKeyPair, SignJWT } from "jose";
import { FirebaseUnavailable, verifyFirebaseUser } from "../worker/firebase.js";
import { createWorker } from "../worker/index.js";

const projectId = "proyek-staging-uji";
const issuer = `https://securetoken.google.com/${projectId}`;
const { privateKey, publicKey } = await generateKeyPair("RS256");
const schema = await readFile(new URL("../migrations/0001_accounts.sql", import.meta.url), "utf8");

function issueToken({ uid = "google-uji", audience = projectId, source = issuer, expires = "5m", provider = "google.com" } = {}) {
  return new SignJWT({ auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: provider } })
    .setProtectedHeader({ alg: "RS256", kid: "uji" })
    .setSubject(uid).setAudience(audience).setIssuer(source).setIssuedAt().setExpirationTime(expires).sign(privateKey);
}

function localEnvironment(t) {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());
  sqlite.exec(schema);
  const calls = [];
  const limiter = (group) => ({ async limit({ key }) { calls.push([group, key]); return { success: true }; } });
  const env = {
    FIREBASE_WEB_CONFIG: { apiKey: "uji", authDomain: "uji.example", projectId, appId: "web-uji" },
    ASSETS: { fetch: () => new Response("aset publik") },
    RL_EDGE: limiter("edge"), RL_INVALID: limiter("invalid"), RL_ACCOUNT: limiter("account"),
    DB: { prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { bind(...values) {
        return { async run() { return statement.run(...values); }, async first() { return statement.get(...values); } };
      } };
    } },
  };
  const worker = createWorker((token, project) => verifyFirebaseUser(token, project, () => publicKey));
  function request(path, { method = "GET", token, origin } = {}) {
    const headers = new Headers({ "CF-Connecting-IP": "192.0.2.10" });
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (origin) headers.set("Origin", origin);
    return worker.fetch(new Request(`https://staging.example${path}`, { method, headers }), env);
  }
  return { calls, env, request, sqlite };
}

test("API memverifikasi proyek, issuer, waktu dan provider untuk ID token Firebase", async (t) => {
  const { request, sqlite } = localEnvironment(t);
  for (const options of [{ audience: "proyek-lain" }, { source: "https://issuer.example" },
    { expires: "-1m" }, { provider: "password" }]) {
    const result = await request("/api/account/session", { method: "POST", token: await issueToken(options) });
    assert.equal(result.status, 401);
  }
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM accounts").get().count, 0);
});

test("pendaftaran akun idempoten dan profil hanya dimuat untuk UID dari token", async (t) => {
  const { request, sqlite } = localEnvironment(t);
  const token = await issueToken();
  const path = "/api/account/session";
  assert.equal((await request("/api/me", { token })).status, 404);
  const headers = { method: "POST", token };
  const [first, second] = await Promise.all([request(path, headers), request(path, headers)]);
  assert.equal(first.status, 200);
  assert.equal(second.status, 200);
  assert.equal(first.headers.get("Cache-Control"), "no-store");
  assert.deepEqual(await first.json(), await second.json());
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM accounts").get().count, 1);
  assert.equal((await request("/api/me", { token: await issueToken({ uid: "akun-lain" }) })).status, 404);
  sqlite.prepare("UPDATE accounts SET blocked = 1 WHERE uid = ?").run("google-uji");
  assert.equal((await request("/api/me", { token })).status, 403);
  assert.equal((await request(path, headers)).status, 403);
});

test("aset gratis, konfigurasi publik, origin, dan metode dipisahkan dari API akun", async (t) => {
  const { request, env, calls } = localEnvironment(t);
  assert.equal(await (await request("/data/paket.json")).text(), "aset publik");
  assert.equal(calls.length, 0);
  assert.deepEqual(await (await request("/api/auth/config")).json(), env.FIREBASE_WEB_CONFIG);
  assert.equal((await request("/api/billing/checkout", { method: "POST" })).status, 404);
  assert.equal((await request("/api/account/session")).headers.get("Allow"), "POST");
  assert.equal((await request("/api/account/session", { method: "POST", origin: "https://example.net" })).status, 403);
});

test("rate limiter menolak permintaan dengan 429 dan mengunci kuota berdasarkan UID", async (t) => {
  const { calls, env, request, sqlite } = localEnvironment(t);
  assert.equal((await request("/api/me")).status, 401);
  assert.deepEqual(calls.at(-1), ["invalid", "192.0.2.10"]);
  const token = await issueToken();
  env.RL_ACCOUNT = { async limit({ key }) { assert.equal(key, "google-uji"); return { success: false }; } };
  const response = await request("/api/account/session", { method: "POST", token });
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Retry-After"), "60");
  assert.equal(sqlite.prepare("SELECT count(*) AS count FROM accounts").get().count, 0);
  env.RL_EDGE = { async limit() { return { success: false }; } };
  assert.equal((await request("/api/auth/config")).status, 429);
});

test("gangguan sertifikat dan D1 menghasilkan 503 tanpa membocorkan galat internal", async (t) => {
  const { env, request } = localEnvironment(t);
  const worker = createWorker(() => { throw new FirebaseUnavailable("pesan internal"); });
  const token = await issueToken();
  const response = await worker.fetch(new Request("https://staging.example/api/me", {
    headers: { Authorization: `Bearer ${token}` },
  }), env);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "SERVICE_UNAVAILABLE" });
  env.DB = undefined;
  assert.equal((await request("/api/me", { token })).status, 503);
});

test("pemuatan sertifikat memakai mode redirect yang didukung Worker dan menolak 302", async (t) => {
  const mockFetch = t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.equal(url, "https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com");
    assert.equal(options.redirect, "manual");
    return new Response(null, { status: 302, headers: { Location: "https://example.org/certificates" } });
  });
  await assert.rejects(verifyFirebaseUser(await issueToken(), projectId), (error) =>
    error instanceof FirebaseUnavailable && error.cause?.message === "Gagal memuat sertifikat.");
  assert.equal(mockFetch.mock.callCount(), 1);
});
