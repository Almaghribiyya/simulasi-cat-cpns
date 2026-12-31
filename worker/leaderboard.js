import { setup, loadPackage } from "../js/config.js";
import { score } from "../js/score.js";

const root = "/api/leaderboard";
export const boardMethods = new Map([
  [root, "GET"],
  [root + "/start", "POST"],
  [root + "/save", "POST"],
  [root + "/finish", "POST"],
  [root + "/share", "POST"],
  [root + "/rename", "POST"],
  [root + "/withdraw", "POST"],
]);

const retention = 90 * 86_400_000;
const maxBytes = 16_384;
const cache = new WeakMap();
const ok = body => ({ body, status: 200 });
const fail = (status, error) => ({ status, body: { error } });
const randomAlias = () => "Anonim " + crypto.randomUUID().slice(0, 8).toUpperCase();

// Only load files referenced by the deployed public catalog. Cache resolved
// values rather than sharing a fetch promise across Worker requests.
async function boardFor(assets, url, action) {
  const id = url.searchParams.get("package");
  const version = url.searchParams.get("version");
  const files = cache.get(assets) ?? new Map();
  cache.set(assets, files);
  async function read(path) {
    const response = await assets.fetch(new Request(new URL("/" + path, url.origin)));
    if (!response.ok) throw new Error("Berkas penilaian belum tersedia.");
    return response.json();
  }
  if (!files.has("config")) files.set("config", await setup(read));
  const config = files.get("config");
  const entry = config.catalog.packages.find(item => item.id === id);
  if (entry?.status !== "active" || entry.access !== "free" || version !== entry.current) return null;
  if (entry.historyKey && url.searchParams.get("history") !== entry.historyKey) return null;

  const board = [id, version, entry.versions[version].ruleVersion, entry.historyKey].filter(Boolean).join("/");
  if (!["start", "save", "finish"].includes(action)) return { board };
  if (!files.has(board)) {
    const pack = await loadPackage(config, id, version, read);
    const choices = new Map(pack.questions.map(q => [q.id, new Set(q.options.map(o => o.id))]));
    files.set(board, { pack, choices, board });
  }
  return files.get(board);
}

async function readBody(request) {
  if (request.headers.get("Content-Type")?.split(";")[0].trim() !== "application/json" ||
      Number(request.headers.get("Content-Length")) > maxBytes || !request.body) return null;
  const reader = request.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
  const body = JSON.parse(text + decoder.decode());
  return body && typeof body === "object" && !Array.isArray(body) ? body : null;
}

async function start(db, uid, { board, pack }, now) {
  const attempt = crypto.randomUUID();
  const deadline = now + pack.rule.durationMinutes * 60_000;
  await db.batch([
    db.prepare("DELETE FROM ranked_attempts WHERE id IN (SELECT id FROM ranked_attempts WHERE deadline_ms <= ? LIMIT 50)")
      .bind(now - retention),
    db.prepare(`UPDATE leaderboard_entries SET points=NULL, published_ms=NULL, account_name=NULL,
        revision=lower(hex(randomblob(16)))
      WHERE rowid IN (SELECT rowid FROM leaderboard_entries WHERE published_ms <= ? LIMIT 50)`)
      .bind(now - retention),
    db.prepare(`INSERT INTO leaderboard_entries (board, uid, alias, revision) VALUES (?, ?, ?, ?)
      ON CONFLICT(board, uid) DO NOTHING`).bind(board, uid, randomAlias(), crypto.randomUUID()),
    db.prepare("INSERT INTO ranked_attempts (id, uid, board, deadline_ms) VALUES (?, ?, ?, ?)")
      .bind(attempt, uid, board, deadline),
  ]);
  return ok({ attempt, deadline });
}

async function submit(db, uid, { board, pack, choices }, body, finish, now) {
  const { attempt, revision, answers } = body;
  if (typeof attempt !== "string" || !Number.isSafeInteger(revision) || revision < 0 ||
      !answers || typeof answers !== "object" || Array.isArray(answers) ||
      Object.entries(answers).some(([id, option]) => !choices.get(id)?.has(option))) {
    return fail(400, "INVALID_ANSWERS");
  }
  const points = score(pack.questions, answers, pack.rule).total;
  // A delayed autosave can never replace a later revision or a final score.
  // At timeout only the last score received before the deadline is eligible.
  const updated = await db.prepare(`
    UPDATE ranked_attempts SET
      points = CASE WHEN deadline_ms > ? THEN ? ELSE points END,
      revision = ?, finished = ?
    WHERE id = ? AND uid = ? AND board = ? AND finished = 0 AND revision < ?
      AND (deadline_ms > ? OR ? = 1) AND deadline_ms > ?
    RETURNING points, finished`)
    .bind(now, points, revision, Number(finish), attempt, uid, board, revision, now, Number(finish), now - retention).first();
  const row = updated ?? await db.prepare(`
    SELECT points, finished, revision, deadline_ms FROM ranked_attempts
    WHERE id = ? AND uid = ? AND board = ? AND deadline_ms > ?`)
    .bind(attempt, uid, board, now - retention).first();
  if (!row) return fail(404, "ATTEMPT_NOT_FOUND");
  if (finish && !row.finished) return fail(409, "STALE_ATTEMPT");
  const duplicate = !row.finished && row.revision === revision && row.points === points && row.deadline_ms > now;
  return ok(finish ? { points: row.points } : { saved: Boolean(updated || duplicate) });
}

async function standings(db, { uid, name }, board, now, paused) {
  const cutoff = now - retention;
  const [profile, ranking] = await db.batch([
    db.prepare(`SELECT alias, revision, account_name, points, published_ms
      FROM leaderboard_entries WHERE board = ? AND uid = ?`).bind(board, uid),
    db.prepare(`
      WITH ranked AS (
        SELECT coalesce(e.account_name, e.alias) AS label, e.points, e.uid = ? AS mine,
          rank() OVER (ORDER BY e.points DESC) AS position,
          row_number() OVER (ORDER BY e.points DESC, e.alias) AS ordinal,
          count(*) OVER () AS participants
        FROM leaderboard_entries e JOIN accounts a ON a.uid = e.uid
        WHERE e.board = ? AND e.points IS NOT NULL AND e.published_ms > ? AND a.blocked = 0
      )
      SELECT * FROM ranked WHERE ordinal <= 10
        OR abs(ordinal - (SELECT ordinal FROM ranked WHERE mine = 1)) <= 2
      ORDER BY ordinal`).bind(uid, board, cutoff),
  ]);
  const owner = profile.results[0];
  const rows = ranking.results;
  return ok({
    rows, participants: rows[0]?.participants ?? 0, name, paused,
    alias: owner?.alias, revision: owner?.revision,
    publication: owner?.published_ms > cutoff ? {
      points: owner.points, named: owner.account_name !== null, expires: owner.published_ms + retention,
    } : null,
  });
}

async function changePublication(db, { uid, name }, board, action, body, now) {
  if (typeof body.revision !== "string") return fail(400, "INVALID_REVISION");
  const owner = [board, uid, body.revision];
  const next = crypto.randomUUID();
  const cutoff = now - retention;
  let changed;
  if (action === "withdraw") {
    changed = await db.prepare(`UPDATE leaderboard_entries
      SET points = NULL, account_name = NULL, published_ms = NULL, alias = ?, revision = ?
      WHERE board = ? AND uid = ? AND revision = ? RETURNING revision`)
      .bind(randomAlias(), next, ...owner).first();
  } else {
    if (!["anonymous", "account"].includes(body.mode)) return fail(400, "INVALID_MODE");
    const display = body.mode === "account" ? name : null;
    if (body.mode === "account" && (!display || body.name !== display)) return fail(409, "PROFILE_CHANGED");
    if (action === "rename") {
      changed = await db.prepare(`UPDATE leaderboard_entries SET account_name = ?, revision = ?
        WHERE board = ? AND uid = ? AND revision = ? AND published_ms > ? RETURNING revision`)
        .bind(display, next, ...owner, cutoff).first();
    } else {
      if (typeof body.attempt !== "string" || !Number.isSafeInteger(body.expectedPoints)) {
        return fail(400, "INVALID_ATTEMPT");
      }
      // Compare and publish in one write. expectedPoints binds the confirmation
      // to the preview, while the score comes exclusively from the final attempt.
      changed = await db.prepare(`UPDATE leaderboard_entries AS e
        SET points = r.points, account_name = ?, published_ms = ?, revision = ?
        FROM ranked_attempts AS r
        WHERE e.board = ? AND e.uid = ? AND e.revision = ?
          AND r.id = ? AND r.uid = e.uid AND r.board = e.board AND r.finished = 1
          AND r.deadline_ms > ? AND r.points = ?
          AND (e.points IS NULL OR e.published_ms <= ? OR r.points > e.points)
        RETURNING revision`)
        .bind(display, now, next, ...owner, body.attempt, cutoff, body.expectedPoints, cutoff).first();
    }
  }
  return changed ? ok({ revision: next }) : fail(409, "PUBLICATION_CHANGED");
}

export async function leaderboard(request, env, identity) {
  const url = new URL(request.url);
  const action = url.pathname.slice(root.length + 1);
  const paused = env.LEADERBOARD_PAUSED === true;
  if (paused && (action === "start" || action === "share")) return fail(423, "PUBLICATION_PAUSED");
  const data = await boardFor(env.ASSETS, url, action);
  if (!data) return fail(404, "BOARD_NOT_FOUND");
  const { DB } = env;
  if (!action) return standings(DB, identity, data.board, Date.now(), paused);
  if (action === "start") return start(DB, identity.uid, data, Date.now());
  const body = await readBody(request).catch(() => null);
  if (!body) return fail(400, "INVALID_BODY");
  if (action === "save" || action === "finish") {
    return submit(DB, identity.uid, data, body, action === "finish", Date.now());
  }
  return changePublication(DB, identity, data.board, action, body, Date.now());
}
