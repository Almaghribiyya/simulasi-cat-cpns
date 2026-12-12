import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { loadPackage, setup } from "../js/config.js";

const project = new URL("../", import.meta.url);
const escape = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;");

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

async function main() {
  const { values: args } = parseArgs({ options: {
    paket: { type: "string" },
    version: { type: "string" },
    lembar: { type: "string" },
  } });
  if (!args.paket || !args.lembar) {
    throw new Error("Pakai --paket ID [--version VERSI] dan pilih --lembar FILE.html.");
  }
  globalThis.fetch = async path => new Response(await readFile(new URL(path, project)));
  const config = await setup();
  const entry = config.catalog.packages.find(item => item.id === args.paket);
  if (!entry?.versions) throw new Error(`Bank tidak tersedia: ${args.paket}`);
  const pack = await loadPackage(config, entry.id, args.version ?? entry.current);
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
  const label = `${entry.id}@${pack.version} · ${pack.ruleVersion}`;
  await writeFile(args.lembar, reviewSheet(pack, assets, digest), { encoding: "utf8", flag: "wx" });
  console.log(`Lembar telaah ${label}: ${pack.questions.length} soal dan ${assets.size} gambar. ${args.lembar}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
