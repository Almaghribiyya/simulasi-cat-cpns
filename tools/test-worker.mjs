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

function issueToken({ uid = "google-uji", name, audience = projectId, source = issuer, expires = "5m", provider = "google.com" } = {}) {
  return new SignJWT({ name, auth_time: Math.floor(Date.now() / 1000), firebase: { sign_in_provider: provider } })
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
    DB: { async batch(statements) {
      return statements.map(statement => ({ results: statement.rows() }));
    }, prepare(sql) {
      const statement = sqlite.prepare(sql);
      return { bind(...values) {
        return { rows: () => statement.all(...values),
          async run() { return statement.run(...values); }, async first() { return statement.get(...values); } };
      } };
    } },
  };
  const worker = createWorker((token, project) => verifyFirebaseUser(token, project, () => publicKey));
  function request(path, { method = "GET", token, origin, body } = {}) {
    const headers = new Headers({ "CF-Connecting-IP": "192.0.2.10" });
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (origin) headers.set("Origin", origin);
    if (body) headers.set("Content-Type", "application/json");
    return worker.fetch(new Request(`https://staging.example${path}`, { method, headers, body: JSON.stringify(body) }), env);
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

async function rankingEnvironment(t) {
  const { env, request, sqlite } = localEnvironment(t);
  sqlite.exec(await readFile(new URL("../migrations/0002_leaderboard.sql", import.meta.url), "utf8"));
  const data = async path => JSON.parse(await readFile(new URL(".." + path, import.meta.url), "utf8"));
  const catalog = await data("/data/paket.json");
  const entry = catalog.packages[0];
  entry.access = "free";
  env.ASSETS.fetch = async req => {
    const path = new URL(req.url).pathname;
    return Response.json(path === "/data/paket.json" ? catalog : await data(path));
  };
  const query = "?" + new URLSearchParams({ package: entry.id, version: entry.current, history: entry.historyKey });
  const questions = (await Promise.all(entry.versions[entry.current].files.map(file => data("/" + file))))
    .flatMap(file => file.questions);
  const answers = Object.fromEntries(questions.map(q =>
    [q.id, q.correctId ?? Object.keys(q.weights).find(id => q.weights[id] === 5)]));
  const first = { [questions[0].id]: answers[questions[0].id] };
  async function login(uid, name) {
    const token = await issueToken({ uid, name });
    assert.equal((await request("/api/account/session", { method: "POST", token })).status, 200);
    return async (action = "", body, expected = 200, search = query) => {
      const response = await request("/api/leaderboard" + (action ? "/" + action : "") + search,
        { token, method: action ? "POST" : "GET", body });
      const value = await response.json();
      assert.equal(response.status, expected, action + " " + JSON.stringify(value));
      return value;
    };
  }
  return { env, request, sqlite, query, login, answers, first, entry };
}

test("peringkat hanya menerima hasil final milik akun sendiri dan menghitung ulang skor", async t => {
  const { env, login, request, query, answers, first } = await rankingEnvironment(t);
  assert.equal((await request("/api/leaderboard" + query)).status, 401);
  const a = await login("akun-A", "Rani Putri");
  const b = await login("akun-B", "b@example.org");
  await a("start", null, 404, query.replace(/&history=[^&]+/, ""));
  await a("start", null, 404, query.replace("paket-01", "paket-02"));
  await a("start", null, 404, "?package=paket-01&version=1.0.0");
  const { attempt } = await a("start");
  const submission = { attempt, revision: 1, answers: first, points: 550 };
  const share = { attempt, expectedPoints: 5, mode: "anonymous", revision: (await a()).revision };
  await a("share", share, 409);
  await b("finish", submission, 404);
  await a("save", { ...submission, answers: { unknown: "A" } }, 400);
  await a("save", { ...submission, answers: { [Object.keys(first)[0]]: "Z" } }, 400);
  assert.deepEqual(await a("finish", submission), { points: 5 });
  assert.deepEqual(await a("finish", { ...submission, answers, revision: 2 }), { points: 5 });
  assert.equal((await b()).participants, 0);
  await b("start");
  await b("share", { ...share, revision: (await b()).revision }, 409);
  await a("share", { ...share, expectedPoints: 550 }, 409);
  await a("share", { ...share, mode: "account", name: "Orang lain" }, 409);
  const published = await a("share", share);
  const visible = await b();
  assert.equal(visible.name, null);
  assert.equal(visible.participants, 1);
  assert.match(visible.rows[0].label, /^Anonim /);
  assert.doesNotMatch(JSON.stringify(visible), /akun-A|Rani|@|answers|attempt|uid/);
  await a("", undefined, 404, "?package=paket-01&version=1.0.0");
  const renamed = await a("rename", { ...published, mode: "account", name: "Rani Putri" });
  assert.equal((await b()).rows[0].label, "Rani Putri");
  env.LEADERBOARD_PAUSED = true;
  await a("start", undefined, 423);
  await a("share", share, 423);
  await a("withdraw", renamed);
  env.LEADERBOARD_PAUSED = false;
  await a("share", share, 409);
  await a("rename", { ...renamed, mode: "anonymous" }, 409);
  assert.equal((await b()).participants, 0);
  assert.notEqual((await a()).alias, visible.rows[0].label);
});

test("autosave yang terlambat dan jawaban setelah tenggat tidak mengubah skor daring", async t => {
  const { login, sqlite, answers, first } = await rankingEnvironment(t);
  const a = await login("akun-A");
  const { attempt } = await a("start");
  assert.deepEqual(await a("save", { attempt, revision: 2, answers: first }), { saved: true });
  for (const revision of [1, 2]) assert.deepEqual(await a("save", { attempt, revision, answers }), { saved: false });
  const empty = await a("start");
  sqlite.prepare("UPDATE ranked_attempts SET deadline_ms = ?").run(Date.now() - 1);
  assert.deepEqual(await a("save", { attempt, revision: 3, answers }), { saved: false });
  assert.deepEqual(await a("finish", { attempt, revision: 4, answers }), { points: 5 });
  assert.deepEqual(await a("finish", { attempt: empty.attempt, revision: 4, answers }), { points: null });
});

test("nilai seri, peningkatan sukarela, batas daftar, pemblokiran dan kedaluwarsa", async t => {
  const { login, sqlite, answers, first } = await rankingEnvironment(t);
  const a = await login("akun-A");
  async function finish(user, choices) {
    const { attempt } = await user("start");
    const { points } = await user("finish", { attempt, revision: 1, answers: choices });
    return { attempt, expectedPoints: points, revision: (await user()).revision, mode: "anonymous" };
  }
  await a("share", await finish(a, {}));
  for (let i = 0; i < 14; i++) {
    const user = await login("orang-" + i);
    await user("share", await finish(user, i < 2 ? answers : first));
  }
  const old = await a();
  assert.equal(old.rows.length, 13);
  assert.deepEqual(old.rows.slice(0, 3).map(row => row.position), [1, 1, 3]);
  assert.equal(old.rows.at(-1).position, 15);
  assert.ok(old.rows.at(-1).mine);
  const high = await finish(a, answers);
  assert.equal(high.expectedPoints, 550);
  assert.equal((await a()).publication.points, 0);
  const updates = await Promise.allSettled([a("share", high), a("share", high)]);
  assert.equal(updates.filter(u => u.status === "fulfilled").length, 1);
  assert.match(updates.find(u => u.status === "rejected").reason.message, /PUBLICATION_CHANGED/);
  await a("share", await finish(a, first), 409);
  assert.equal((await a()).publication.points, 550);
  sqlite.exec("UPDATE accounts SET blocked = 1 WHERE uid = 'orang-0'");
  assert.equal((await a()).participants, 14);
  sqlite.exec("UPDATE leaderboard_entries SET published_ms = 1");
  assert.equal((await a()).participants, 0);
  await a("start");
  assert.equal(sqlite.prepare("SELECT count(points) AS n FROM leaderboard_entries").get().n, 0);
});

test("migrasi reset Paket 01 menghapus percobaan dan skor lama tanpa menyentuh data baru atau akun", async t => {
  const { login, sqlite, entry, first } = await rankingEnvironment(t);
  const a = await login("akun-uji");
  const fresh = await a("start");
  const { points } = await a("finish", { attempt: fresh.attempt, answers: first, revision: 1 });
  await a("share", { attempt: fresh.attempt, expectedPoints: points, revision: (await a()).revision, mode: "anonymous" });

  const oldBoard = [entry.id, entry.current, entry.versions[entry.current].ruleVersion].join("/");
  const otherBoard = oldBoard.replace(entry.id, "paket-02");
  for (const board of [oldBoard, otherBoard]) {
    sqlite.prepare("INSERT INTO ranked_attempts (id, uid, board, deadline_ms, points) VALUES (?, ?, ?, ?, ?)")
      .run(board, "akun-uji", board, Date.now() + 120_000, 10);
    sqlite.prepare("INSERT INTO leaderboard_entries (board, uid, alias, revision, points, published_ms) VALUES (?, ?, ?, ?, ?, ?)")
      .run(board, "akun-uji", "Anonim Uji", "revisi-lama", 10, Date.now());
  }
  const migration = await readFile(new URL("../migrations/0003_reset_paket_01.sql", import.meta.url), "utf8");
  sqlite.exec(migration);
  sqlite.exec(migration);
  for (const table of ["ranked_attempts", "leaderboard_entries"]) {
    const boards = sqlite.prepare(`SELECT board FROM ${table} ORDER BY board`).all().map(row => row.board);
    assert.deepEqual(boards, [oldBoard + "/" + entry.historyKey, otherBoard]);
  }
  assert.equal((await a()).publication.points, points);
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM accounts").get().n, 1);
  await a("finish", { attempt: oldBoard, answers: first, revision: 1 }, 404);
});
