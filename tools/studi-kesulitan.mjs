import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { loadPackage, setup } from "../js/config.js";
import { pointsFor, score } from "../js/score.js";
import { readReleaseDigest } from "./telaah.mjs";

const packageId = "paket-01";
const subtests = ["TWK", "TIU", "TKP"];
const orders = ["simulasi-dulu", "pembanding-dulu"];
const project = new URL("../", import.meta.url);
const readJSON = async path => JSON.parse(await readFile(path, "utf8"));
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const proportion = (count, total) => total ? count / total : null;
const mapSubtests = fn => Object.fromEntries(subtests.map(id => [id, fn(id)]));

function interval(groups) {
  // Resample complete participant pairs within each order, then weight orders equally.
  const center = mean(groups.map(mean));
  let state = 6742026;
  const draws = Array.from({ length: 10000 }, () => mean(groups.map(group => {
    let total = 0;
    for (let index = 0; index < group.length; index++) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      total += group[Math.floor((state >>> 0) / 2 ** 32 * group.length)];
    }
    return total / group.length;
  }))).sort((a, b) => a - b);
  return { difference: center, lower: draws[249], upper: draws[9749] };
}

function analyze(data, pack, digest) {
  assert.equal(data.packageId, pack.entry.id);
  assert.equal(data.version, pack.version);
  assert.equal(data.ruleVersion, pack.ruleVersion);
  assert.equal(data.digest, digest, "Sidik bank berbeda.");
  assert.ok(Array.isArray(data.participants));
  const ids = new Set();
  const questions = new Map(pack.questions.map(q => [q.id, q]));
  const durationLimit = pack.rule.durationMinutes * 60;
  const validScore = (value, id) => Number.isSafeInteger(value) && value >= 0 &&
    value <= pack.rule.subtests[id].max && (id === "TKP" || value % pack.rule.correctPoints === 0);
  const participants = data.participants.map(person => {
    const { code, order, durationSeconds, finishReason, answers, referenceScores } = person;
    assert.ok(/^P[0-9]{4,}$/u.test(code) && !ids.has(code), "Gunakan satu kode samaran unik per peserta.");
    ids.add(code);
    assert.ok(orders.includes(order) || order === "simulasi-saja", "Urutan tidak dikenal.");
    assert.ok(Number.isSafeInteger(durationSeconds) && durationSeconds >= 0 && durationSeconds <= durationLimit);
    assert.ok(finishReason === "manual" || (finishReason === "expired" && durationSeconds === durationLimit));
    assert.ok(answers && typeof answers === "object" && !Array.isArray(answers));
    for (const [id, choice] of Object.entries(answers)) {
      assert.ok(questions.get(id)?.options.some(option => option.id === choice), "Soal atau opsi tidak dikenal di " + code);
    }
    assert.ok(referenceScores === null || (orders.includes(order) &&
      subtests.every(id => validScore(referenceScores[id], id))), "Skor pembanding atau urutan tidak sah.");
    const result = score(pack.questions, answers, pack.rule);
    if (person.scores !== undefined) {
      for (const id of subtests) assert.equal(person.scores[id], result.subtests[id].points, code + "/" + id);
    }
    return { ...person, result };
  });
  const items = pack.questions.map(question => {
    const selections = Object.fromEntries(question.options.map(option => [option.id, 0]));
    const pointCounts = [0, 0, 0, 0, 0, 0];
    let blank = 0;
    for (const person of participants) {
      const choice = person.answers[question.id];
      if (choice) selections[choice]++;
      else blank++;
      pointCounts[pointsFor(question, choice, pack.rule)]++;
    }
    const n = participants.length;
    const rate = question.weights
      ? { meanPoints: proportion(pointCounts.reduce((sum, count, points) => sum + count * points, 0), n) }
      : { correctRate: proportion(pointCounts[pack.rule.correctPoints], n),
          correctRateAnswered: proportion(pointCounts[pack.rule.correctPoints], n - blank) };
    return { id: question.id, subtest: question.subtest, topic: question.topic, n, blank, selections, pointCounts, ...rate };
  });
  const paired = participants.filter(row => row.referenceScores !== null);
  const groups = orders.map(order => paired.filter(row => row.order === order));
  const summary = {
    n: participants.length,
    expired: participants.filter(row => row.finishReason === "expired").length,
    allThresholds: proportion(participants.filter(row => row.result.met).length, participants.length),
    total: participants.map(row => row.result.total).sort((a, b) => a - b),
    subtests: mapSubtests(id => ({
      scores: participants.map(row => row.result.subtests[id].points).sort((a, b) => a - b),
      thresholdRate: proportion(participants.filter(row => row.result.subtests[id].met).length, participants.length),
    })),
  };
  const common = { packageId, version: pack.version, digest, synthetic: data.synthetic === true,
    summary, items, pairedCountByOrder: Object.fromEntries(orders.map((order, i) => [order, groups[i].length])) };
  const plan = data.plan;
  if (plan === null || plan.referenceQualified !== true) {
    return { ...common, decision: "belum-dapat-ditentukan", reason: "Pembanding belum memenuhi syarat." };
  }
  assert.ok(typeof plan.reference === "string" && plan.reference.trim() && typeof plan.protocol === "string" && plan.protocol.trim());
  assert.ok(Number.isSafeInteger(plan.minimumPerOrder) && plan.minimumPerOrder >= 2);
  assert.ok(subtests.every(id => Number.isFinite(plan.marginPoints[id]) && plan.marginPoints[id] > 0 &&
    plan.marginPoints[id] < pack.rule.subtests[id].max));
  if (groups.some(group => group.length < plan.minimumPerOrder)) {
    return { ...common, decision: "belum-dapat-ditentukan", reason: "Jumlah pasangan per urutan belum memenuhi rencana." };
  }
  const comparison = mapSubtests(id => {
    const margin = plan.marginPoints[id];
    const differences = groups.map(group => group.map(row => row.result.subtests[id].points - row.referenceScores[id]));
    const estimates = interval(differences);
    const decision = estimates.lower > -margin && estimates.upper < margin ? "sebanding"
      : estimates.lower > margin || estimates.upper < -margin ? "berbeda" : "belum-dapat-ditentukan";
    return { ...estimates, margin, decision,
      meanDifferenceByOrder: Object.fromEntries(orders.map((order, i) => [order, mean(differences[i])])) };
  });
  const conclusions = Object.values(comparison).map(row => row.decision);
  const decision = conclusions.includes("berbeda") ? "berbeda"
    : conclusions.every(value => value === "sebanding") ? "sebanding" : "belum-dapat-ditentukan";
  return { ...common, comparison, decision };
}

async function main() {
  const [input] = process.argv.slice(2);
  assert.ok(input && process.argv.length === 3, "Pakai node tools/studi-kesulitan.mjs FILE.json atau --self-test.");
  globalThis.fetch = async path => new Response(await readFile(new URL(path, project)));
  const config = await setup();
  const entry = config.catalog.packages.find(item => item.id === packageId);
  const selfTest = input === "--self-test";
  const data = selfTest ? { packageId, version: entry.current, synthetic: true } : await readJSON(input);
  const pack = await loadPackage(config, packageId, data.version);
  const { digest } = await readReleaseDigest(pack);
  if (!selfTest) {
    console.log(JSON.stringify(analyze(data, pack, digest), null, 2));
    return;
  }

  const answers = Object.fromEntries(pack.questions.map(q => [
    q.id, q.options.find(option => pointsFor(q, option.id, pack.rule) === pack.rule.correctPoints).id,
  ]));
  Object.assign(data, {
    digest,
    ruleVersion: pack.ruleVersion,
    plan: { referenceQualified: true, reference: "Sintetis", protocol: "Uji cabang keputusan",
      minimumPerOrder: 4, marginPoints: { TWK: 5, TIU: 5, TKP: 5 } },
    participants: Array.from({ length: 8 }, (_, i) => ({
      code: "P" + String(i).padStart(4, "0"),
      order: orders[i % 2], durationSeconds: 3500, finishReason: "manual", answers,
      scores: mapSubtests(id => pack.rule.subtests[id].max),
      referenceScores: mapSubtests(id => pack.rule.subtests[id].max),
    })),
  });
  // Exercise JSON import semantics as well as scoring, sample gates and intervals.
  const run = () => analyze(JSON.parse(JSON.stringify(data)), pack, digest);
  assert.equal(run().decision, "sebanding");
  data.participants[0].referenceScores.TWK -= 40;
  assert.equal(run().decision, "belum-dapat-ditentukan");
  for (const row of data.participants) row.referenceScores.TWK -= 20;
  assert.equal(run().decision, "berbeda");
  data.participants.pop();
  assert.equal(run().decision, "belum-dapat-ditentukan");
  data.plan = null;
  data.participants[0].referenceScores = null;
  data.participants[0].answers = {};
  data.participants[0].scores = mapSubtests(() => 0);
  const pilot = run();
  assert.equal(pilot.summary.total[0], 0);
  assert.equal(pilot.items[0].blank, 1);
  assert.equal(pilot.items[0].pointCounts[0], 1);
  assert.equal(pilot.decision, "belum-dapat-ditentukan");
  data.participants[0].answers = { bogus: "o1" };
  assert.throws(run, /Soal atau opsi/u);
  console.log("Uji sintetis lulus. Cakupan mencakup skor, jawaban kosong, opsi keliru, ukuran sampel dan tiga putusan.");
}

await main();
