import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadPackage, setup } from "../js/config.js";
import { pointsFor } from "../js/score.js";

const letters = "ABCDE";
const project = new URL("../", import.meta.url);
const text = value => typeof value === "string" && Boolean(value.trim());
const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");

export function verifyReview(pack, digest, review) {
  const { entry, version, ruleVersion, questions, rule } = pack;
  const label = `${entry.id}@${version} · ${ruleVersion}`;
  assert.ok(review?.packageId === entry.id && review.version === version && review.ruleVersion === ruleVersion,
    `Identitas catatan telaah berbeda dari ${label}`);
  assert.ok(review.questions && typeof review.questions === "object" && !Array.isArray(review.questions),
    "Catatan telaah harus memiliki objek questions dengan ID soal sebagai kunci.");
  const errors = [];
  const ids = new Set(questions.map(question => question.id));
  for (const id of Object.keys(review.questions)) {
    if (!ids.has(id)) errors.push(`${id}: tidak ada pada bank yang diuji.`);
  }
  for (const question of questions) {
    const row = review.questions[question.id];
    if (!row || !text(row.evidence) || !Array.isArray(row.reasons) || row.reasons.length !== 5 ||
        !row.reasons.every(text) || !Array.isArray(row.points) || row.points.length !== 5 ||
        !row.points.every(Number.isInteger)) {
      errors.push(`${question.id}: isi bukti, lima alasan dan lima poin sesuai urutan A–E.`);
      continue;
    }
    for (const [index, option] of question.options.entries()) {
      const expected = row.points[index];
      const actual = pointsFor(question, option.id, rule);
      if (actual !== expected) {
        errors.push(`${question.id}/${option.id} (${letters[index]}): aplikasi ${actual} poin, telaah ${expected}.`);
      }
    }
    if (pointsFor(question, undefined, rule) !== 0) {
      errors.push(`${question.id}: pilihan kosong harus bernilai 0.`);
    }
  }
  if (review.digest !== digest) errors.push("Sidik SHA-256 berbeda. Cocokkan catatan dengan isi dan aset rilis terbaru.");
  assert.equal(errors.length, 0, `${label}\n${errors.join("\n")}`);
}

function reviewSheet(pack, assets, digest) {
  const label = escape(`${pack.entry.id}@${pack.version} · ${pack.ruleVersion}`);
  const image = asset => asset ? `<img src="data:image/svg+xml;base64,${assets.get(asset.src)}" alt="${escape(asset.alt)}">` : "";
  const sections = pack.questions.map((question, index) => `<section>
    <h2>${index + 1}. ${escape(question.subtest)} · ${escape(question.id)}</h2>
    <p>${escape(question.stem)}</p>${image(question.asset)}
    <ol type="A">${question.options.map(option => `<li>${option.asset ? image(option.asset) : escape(option.text)}</li>`).join("")}</ol>
  </section>`).join("\n");
  return `<!doctype html>
<html lang="id">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Lembar telaah ${label}</title>
<style>
body { font: 1rem/1.5 system-ui, sans-serif; max-width: 56rem; margin: auto; padding: 1rem; }
section { border-top: 1px solid; padding-block: .75rem; break-inside: avoid; }
p, li { white-space: pre-wrap; }
li { margin-block: .4rem; }
img { display: block; width: min(100%, 22.5rem); }
code { overflow-wrap: anywhere; }
</style>
<h1>Lembar telaah ${label}</h1>
<p>Catat bukti, poin dan alasan setiap opsi dalam urutan A–E.</p>
<p>SHA-256 <code>${digest}</code></p>
${sections}
</html>\n`;
}

export async function readReleaseDigest(pack) {
  const assets = new Map();
  for (const { asset, options } of pack.questions) {
    for (const visual of [asset, ...options.map(option => option.asset)].filter(Boolean)) {
      if (!assets.has(visual.src)) {
        assets.set(visual.src, (await readFile(new URL(visual.src, project))).toString("base64"));
      }
    }
  }
  const digest = createHash("sha256").update(JSON.stringify([
    pack.entry.id, pack.version, pack.ruleVersion, pack.rule, pack.questions, [...assets],
  ])).digest("hex");
  return { assets, digest };
}

async function main() {
  const { values: args } = parseArgs({ options: {
    paket: { type: "string" },
    version: { type: "string" },
    lembar: { type: "string" },
    hasil: { type: "string" },
  } });
  if (!args.paket || Boolean(args.lembar) === Boolean(args.hasil)) {
    throw new Error("Pakai --paket ID [--version VERSI] dan pilih --lembar FILE.html atau --hasil FILE.json.");
  }
  globalThis.fetch = async path => new Response(await readFile(new URL(path, project)));
  const config = await setup();
  const entry = config.catalog.packages.find(item => item.id === args.paket);
  if (!entry?.versions) throw new Error(`Bank tidak tersedia: ${args.paket}`);
  const pack = await loadPackage(config, entry.id, args.version ?? entry.current);
  const { assets, digest } = await readReleaseDigest(pack);
  const label = `${entry.id}@${pack.version} · ${pack.ruleVersion}`;
  if (args.lembar) {
    await writeFile(args.lembar, reviewSheet(pack, assets, digest), { encoding: "utf8", flag: "wx" });
    console.log(`Lembar telaah ${label}: ${pack.questions.length} soal dan ${assets.size} gambar. ${args.lembar}`);
    return;
  }
  const review = JSON.parse(await readFile(args.hasil, "utf8"));
  verifyReview(pack, digest, review);
  console.log(`Poin ${label} cocok dengan catatan telaah untuk ${pack.questions.length} soal dan ${pack.questions.length * 5} opsi.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
