import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { parseArgs } from "node:util";
import { loadPackage, setup } from "../js/config.js";
import { matchesReview, pointsFor, reviewData, score } from "../js/score.js";
import { remaining, savedRecords, sessionStore, storagePrefix, verifySession } from "../js/session.js";

globalThis.fetch = async (path) => new Response(await readFile(new URL(`../${path}`, import.meta.url)));
const config = await setup();
const { values: args } = parseArgs({ options: {
  paket: { type: "string", default: "paket-01" },
  version: { type: "string" },
} });
const entry = config.catalog.packages.find(({ id }) => id === args.paket);
assert.ok(entry?.versions, `Bank tidak tersedia: ${args.paket}`);
const pack = await loadPackage(config, entry.id, args.version ?? entry.current);
const { questions, rule } = pack;
const firstKeyed = questions.find(question => question.correctId);
assert.ok(firstKeyed, "Paket SKD harus memiliki soal TWK/TIU");
const firstQuestion = questions[0];
const firstAnswer = firstQuestion.correctId ?? firstQuestion.options.find(option => firstQuestion.weights[option.id] === 5).id;
console.log(`Uji inti ${entry.id}@${pack.version} · ${pack.ruleVersion}`);

function answersFor(twk, tiu, tkp) {
  const answers = {};
  const answered = { TWK: 0, TIU: 0, TKP: 0 };
  for (const question of questions) {
    const subtest = question.subtest;
    if (subtest === "TKP") {
      const weight = tkp[answered.TKP++];
      if (weight) answers[question.id] = Object.keys(question.weights).find((id) => question.weights[id] === weight);
    } else if (answered[subtest]++ < (subtest === "TWK" ? twk : tiu)) {
      answers[question.id] = question.correctId;
    }
  }
  return answers;
}

const fives = Array(45).fill(5);
test("ringkasan, filter, dan bobot menghitung jawaban kosong secara terpisah", () => {
  const answers = answersFor(0, 0, [4, 5]);
  const weighted = questions.filter(question => question.subtest === "TKP");
  const { rows, subtests } = reviewData(questions, answers, { [weighted[0].id]: true }, rule);
  const filter = criterion => rows.filter(row => matchesReview(row, { subtest: "TKP", ...criterion }));
  assert.deepEqual(filter({ answer: "weighted" }).map(row => row.question.id), [weighted[0].id]);
  assert.equal(filter({ answer: "blank" }).length, 43);
  assert.equal(filter({ marked: true }).length, 1);
  assert.equal(filter({ answer: "blank", marked: true }).length, 0);
  assert.equal(subtests.TKP.blank, 43);
  assert.deepEqual(subtests.TKP.weights, [0, 0, 0, 1, 1]);
  const topic = weighted[0].topic;
  const count = rule.subtests.TKP.topics[topic];
  const sameTopic = weighted[1].topic === topic;
  assert.deepEqual(subtests.TKP.topics.get(topic), {
    answered: sameTopic ? 2 : 1, count, points: sameTopic ? 9 : 4, max: count * 5,
  });
  assert.equal(score(questions, answers, rule).subtests.TKP.points, 9);
});
test("skor kosong, ekstrem, dan opsi salah", () => {
  assert.deepEqual(score(questions, {}, rule), {
    subtests: {
      TWK: { points: 0, max: 150, threshold: 65, margin: -65, met: false },
      TIU: { points: 0, max: 175, threshold: 80, margin: -80, met: false },
      TKP: { points: 0, max: 225, threshold: 166, margin: -166, met: false },
    }, total: 0, max: 550, met: false,
  });
  assert.equal(score(questions, answersFor(30, 35, fives), rule).total, 550);
  assert.equal(score(questions, answersFor(0, 0, Array(45).fill(1)), rule).subtests.TKP.points, 45);
  const wrong = firstKeyed.options.find(({ id }) => id !== firstKeyed.correctId).id;
  assert.equal(pointsFor(firstKeyed, wrong, rule), 0);
});

test("ambang tepat dan setiap subtes satu tingkat di bawah ambang", () => {
  const tkp166 = [...Array(33).fill(5), 1];
  const cases = [
    [13, 16, tkp166, [65, 80, 166], true],
    [12, 35, fives, [60, 175, 225], false],
    [30, 15, fives, [150, 75, 225], false],
    [30, 35, Array(33).fill(5), [150, 175, 165], false],
  ];
  for (const [twk, tiu, tkp, expected, passes] of cases) {
    const result = score(questions, answersFor(twk, tiu, tkp), rule);
    assert.deepEqual(["TWK", "TIU", "TKP"].map(test => result.subtests[test].points), expected);
    assert.equal(result.met, passes);
  }
});

function fixture() {
  const values = new Map();
  const storage = {
    get length() { return values.size; },
    key: (index) => [...values.keys()][index],
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
  let clock = 500_000;
  let jobs = Promise.resolve();
  const locks = { request: (name, work) => {
    assert.equal(name, storagePrefix);
    const result = jobs.then(work);
    jobs = result.catch(() => {});
    return result;
  } };
  const open = () => sessionStore({ storage, locks, now: () => clock });
  return { open, storage, advance: (ms) => { clock += ms; } };
}

test("pemulihan sesi, edit dan hapus pilihan, perubahan tab lama ditolak", async () => {
  const { open, advance } = fixture();
  const first = open();
  const record = await first.start(pack);
  const q = questions[0];
  const selected = await first.update(record.id, pack, { type: "answer", value: firstAnswer }, 0);
  assert.equal(selected.record.revision, 1);
  const second = open();
  await second.update(record.id, pack, { type: "mark" }, 1);
  const stale = await first.update(record.id, pack, { type: "answer", value: null }, 1);
  assert.equal(stale.stale, true);
  assert.deepEqual(stale.record.answers, { [q.id]: firstAnswer });
  assert.deepEqual(stale.record.marked, { [q.id]: true });
  const other = q.options.find(({ id }) => id !== firstAnswer).id;
  const changed = await second.update(record.id, pack, { type: "answer", value: other }, 2);
  assert.equal(changed.record.answers[q.id], other);
  await second.update(record.id, pack, { type: "answer", value: null }, 3);
  await second.update(record.id, pack, { type: "position", value: 31 }, 4);
  advance(13_000);
  const restored = open().read(record.id);
  assert.equal(restored.position, 31);
  assert.deepEqual(restored.answers, {});
  assert.deepEqual(restored.marked, { [q.id]: true });
  assert.equal(restored.deadline, record.deadline);
  assert.equal(remaining(restored, record.startedAt + 13_000), 5_987_000);
  verifySession(restored, pack);
});

test("kedaluwarsa bersamaan dan jawaban terlambat menghasilkan tepat satu catatan final", async () => {
  const { open, storage, advance } = fixture();
  const a = open();
  const record = await a.start(pack);
  await a.update(record.id, pack, { type: "answer", value: firstAnswer }, 0);
  advance(6_000_123);
  const b = open();
  const transitions = await Promise.all([
    b.update(record.id, pack, { type: "answer", value: null }, 1),
    a.update(record.id, pack, { type: "finish" }, 1),
    b.update(record.id, pack),
  ]);
  const [first, ...rest] = transitions.map((item) => item.record);
  for (const item of rest) assert.deepEqual(item, first);
  assert.equal(first.result.total, 5);
  assert.equal(first.revision, 2);
  assert.equal(first.finishedAt, record.deadline);
  assert.equal(first.finishReason, "expired");
  assert.equal(savedRecords(storage).records.length, 1);
  const repeated = await b.start(pack);
  assert.notEqual(repeated.id, record.id);
  assert.equal(savedRecords(storage).records.length, 2);
  assert.deepEqual(b.read(record.id), first);
});

test("jawaban satu milidetik sebelum tenggat diterima dan tepat pada tenggat ditolak", async () => {
  const { open, advance } = fixture();
  const store = open();
  const record = await store.start(pack);
  const answer = firstAnswer;
  advance(record.deadline - record.startedAt - 1);
  const saved = await store.update(record.id, pack, { type: "answer", value: answer }, 0);
  assert.equal(saved.record.status, "active");
  assert.equal(saved.record.answers[questions[0].id], answer);
  advance(1);
  const expired = await store.update(record.id, pack, { type: "answer", value: null }, 1);
  assert.equal(expired.record.finishReason, "expired");
  assert.equal(expired.record.answers[questions[0].id], answer);
  assert.equal(expired.record.result.total, 5);
});

test("dua tab menyelesaikan sesi aktif tanpa menulis hasil ganda", async () => {
  const { open, storage } = fixture();
  const first = open();
  const record = await first.start(pack);
  const second = open();
  const [a, b] = await Promise.all([
    first.update(record.id, pack, { type: "finish" }, 0),
    second.update(record.id, pack, { type: "finish" }, 0),
  ]);
  assert.deepEqual(a.record, b.record);
  assert.equal(a.record.revision, 1);
  assert.equal(a.record.finishReason, "manual");
  assert.deepEqual(savedRecords(storage).records, [a.record]);
});

test("catatan rusak dapat dikeluarkan tanpa menyentuh hasil sah", async () => {
  const { open, storage } = fixture();
  const store = open();
  const record = await store.start(pack);
  const final = await store.update(record.id, pack, { type: "finish" }, 0);
  const key = storagePrefix + "corrupt";
  storage.setItem(key, "garbled");
  storage.setItem("other-project", "keep");
  const overview = savedRecords(storage);
  assert.deepEqual(overview.records, [final.record]);
  assert.deepEqual(overview.corrupt, [{ key, raw: "garbled" }]);
  await assert.rejects(store.removeSaved(key, "stale"));
  await store.removeSaved(key, "garbled");
  assert.deepEqual(store.read(record.id), final.record);
  assert.equal(storage.getItem("other-project"), "keep");
});
