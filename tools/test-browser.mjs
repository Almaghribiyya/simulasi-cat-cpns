import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const [browser, ...flags] = process.argv.slice(2);
if (!browser) throw new Error("Jalankan dengan path Chrome atau Chromium sebagai argumen pertama.");
const { values: args } = parseArgs({ args: flags, options: {
  paket: { type: "string", default: "paket-01" },
  version: { type: "string" },
  previous: { type: "string" },
  draft: { type: "boolean" },
  fixture: { type: "boolean" },
  images: { type: "string" },
} });
const imageDir = args.images;
const root = fileURLToPath(new URL("../", import.meta.url));
const readJSON = async path => JSON.parse(await readFile(join(root, path), "utf8"));
const originalCatalog = await readJSON("data/paket.json");
const catalog = structuredClone(originalCatalog);
const rules = await readJSON("data/aturan.json");
const overrides = { "/data/paket.json": catalog };
const selectedEntry = catalog.packages.find(entry => entry.id === args.paket);
const oldEntry = catalog.packages.find(entry => entry.id === "paket-01");

async function fixtureRelease(entry, version) {
  const old = oldEntry.versions[originalCatalog.packages.find(item => item.id === oldEntry.id).current];
  const files = [];
  for (const [index, path] of old.files.entries()) {
    const file = await readJSON(path);
    file.packageId = entry.id;
    file.version = version;
    for (const question of file.questions) question.id = `${entry.id}-uji-${question.id}`;
    file.questions.sort((a, b) => Number(Boolean(b.asset)) - Number(Boolean(a.asset)));
    const fixturePath = `data/uji-${entry.id}-${version}-${index}.json`;
    overrides["/" + fixturePath] = file;
    files.push(fixturePath);
  }
  return { files, ruleVersion: old.ruleVersion };
}

if (args.fixture) {
  assert.ok(args.draft && !args.version && selectedEntry?.status === "unavailable",
    `Data uji memerlukan --draft dan slot kosong: ${args.paket}`);
  const version = "0.1.0";
  selectedEntry.title = `Draf uji ${args.paket}`;
  selectedEntry.status = "draft";
  selectedEntry.current = version;
  selectedEntry.versions = { [version]: await fixtureRelease(selectedEntry, version) };
}
const revisionPreview = args.draft && args.version && selectedEntry?.status === "active";
assert.ok(!args.version || args.draft, "--version memerlukan --draft untuk pratinjau.");
assert.equal(selectedEntry?.status, args.draft && !revisionPreview ? "draft" : "active",
  `Paket target harus ${args.draft ? "berstatus draf" : "aktif"}: ${args.paket}`);
if (args.draft) {
  selectedEntry.current = args.version ?? selectedEntry.current;
  selectedEntry.status = "active";
}
const release = selectedEntry.versions?.[selectedEntry.current];
const rule = rules.versions[release?.ruleVersion];
assert.ok(rule && release.files?.length, `Manifest atau bank soal belum tersedia: ${args.paket}`);
const questions = (await Promise.all(release.files.map(path => overrides["/" + path] ?? readJSON(path))))
  .flatMap(file => file.questions);
assert.equal(questions.length, rule.questionCount, `Bank soal belum lengkap: ${args.paket}`);
const count = questions.length;
const title = selectedEntry.title;
const questionHeading = number => `Soal ${number} dari ${count}`;
const keyed = questions[0];
const picked = keyed.correctId ?? Object.keys(keyed.weights).find(id => keyed.weights[id] === 5);
const alternate = keyed.options.find(option => option.id !== picked).id;
const radio = id => `input[value="${id}"]`;
const figuralNumbers = questions.flatMap((question, index) => question.asset ? [index + 1] : []);
const weighted = questions.flatMap((question, index) => question.weights ? [{ question, number: index + 1 }] : []);
const profile = await mkdtemp(join(tmpdir(), "cat-skd-browser-"));
const events = [];
const sockets = [];
const sleep = (ms) => new Promise((ready) => setTimeout(ready, ms));

async function waitFor(check, description) {
  for (let i = 0; i < 100; i += 1) {
    if (await check()) return;
    await sleep(60);
  }
  throw new Error(`Timeout: ${description}`);
}

const serverCode = `
import functools, http.server, json, sys
from pathlib import Path
root = Path(sys.argv[1])
class Handler(http.server.SimpleHTTPRequestHandler):
    def do_GET(self):
        overrides = json.loads(Path(sys.argv[2]).read_text(encoding="utf-8"))
        if self.path in overrides:
            body = json.dumps(overrides[self.path]).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        super().do_GET()
with http.server.ThreadingHTTPServer(("127.0.0.1", 0), functools.partial(Handler, directory=root)) as server:
    Path(sys.argv[3]).write_text(str(server.server_address[1]), encoding="ascii")
    server.serve_forever()
`;
let server;
let chrome;
let base;
const get = (url) => fetch(url).then((response) => {
  if (!response.ok) throw Error(`${url}: HTTP ${response.status}`);
  return response;
});

class Tab {
  static async open(debuggerPort) {
    const page = await fetch(`http://127.0.0.1:${debuggerPort}/json/new?about:blank`, { method: "PUT" }).then(r => r.json());
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    sockets.push(ws);
    await new Promise((ready, fail) => {
      ws.addEventListener("open", ready, { once: true });
      ws.addEventListener("error", fail, { once: true });
    });
    const tab = new Tab(ws, page.id);
    await tab.send("Page.enable");
    await tab.send("Network.enable");
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
    return tab;
  }

  constructor(socket, target) {
    this.socket = socket;
    this.target = target;
    this.id = 0;
    this.pending = new Map();
    socket.addEventListener("message", ({ data }) => {
      const msg = JSON.parse(data);
      if (!msg.id) {
        if (msg.method === "Network.requestWillBeSent") events.push(msg.params.request.url);
        return;
      }
      const finish = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      finish(msg);
    });
  }

  send(method, params = {}) {
    const id = ++this.id;
    this.socket.send(JSON.stringify({ id, method, params }));
    return new Promise((ready, fail) => this.pending.set(id, (msg) => msg.error ? fail(msg.error) : ready(msg.result)));
  }

  async run(fn, ...args) {
    const expression = `(${fn})(...${JSON.stringify(args)})`;
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", {
      expression, returnByValue: true, awaitPromise: true, userGesture: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  }

  async until(fn, message, ...args) {
    await waitFor(async () => {
      try { return await this.run(fn, ...args); }
      catch (error) {
        if (/context|navigat/i.test(error.message)) return false;
        throw error;
      }
    }, message);
  }

  async click(selector) {
    await this.until((sel) => {
      const element = document.querySelector(sel);
      if (!element || element.disabled) return false;
      element.click();
      return true;
    }, selector, selector);
  }

  async clickText(text, scope = "main") {
    await this.until((label, root) => {
      const element = [...document.querySelectorAll(root + " button, " + root + " a")]
        .find(item => item.textContent.trim() === label && !item.disabled);
      if (!element) return false;
      element.click();
      return true;
    }, text, text, scope);
  }

  async heading(text) {
    await this.until((content) => document.querySelector("h1")?.textContent.includes(content), text, text);
  }

  async key(key, code, windowsVirtualKeyCode) {
    for (const type of ["keyDown", "keyUp"]) {
      await this.send("Input.dispatchKeyEvent", { type, key, code, windowsVirtualKeyCode });
    }
  }

  async image(name, full = false) {
    if (!imageDir) return;
    const size = full ? { captureBeyondViewport: true, clip: await this.run(() => ({
      x: 0, y: 0, width: innerWidth, height: document.documentElement.scrollHeight, scale: 1,
    })) } : {};
    const result = await this.send("Page.captureScreenshot", { format: "png", ...size });
    await mkdir(imageDir, { recursive: true });
    await writeFile(join(imageDir, name + ".png"), Buffer.from(result.data, "base64"));
  }
}

const records = () => Object.keys(localStorage).filter(key => key.startsWith("cat-skd-cpns:percobaan:v1:"))
  .map(key => JSON.parse(localStorage.getItem(key)));
const session = () => JSON.parse(localStorage.getItem("cat-skd-cpns:percobaan:v1:" + location.hash.split("/")[1]));
const jump = async (tab, n) => {
  const number = `[aria-label^="Soal ${n},"]`;
  await tab.click(number);
  await tab.heading(questionHeading(n));
};
const goHome = async tab => {
  await tab.click("nav a[href='#beranda']");
  await tab.heading("CAT SKD CPNS 2026");
};

async function checkButtonRows(tab, width, groups) {
  await tab.send("Emulation.setDeviceMetricsOverride", {
    width, height: 844, deviceScaleFactor: 1, mobile: width <= 480,
  });
  const failures = await tab.run(selectors => {
    const issues = [];
    if (document.documentElement.scrollWidth > innerWidth) issues.push("halaman melebar");
    for (const selector of selectors) {
      for (const group of document.querySelectorAll(selector)) {
        const box = group.getBoundingClientRect();
        const buttons = [...group.querySelectorAll(":scope > .button")].filter(button => button.getClientRects().length);
        const rects = buttons.map(button => button.getBoundingClientRect());
        for (const [index, rect] of rects.entries()) {
          if (rect.left < box.left - 1 || rect.right > box.right + 1) {
            issues.push(buttons[index].textContent + " melewati wadah");
          }
          for (const other of rects.slice(index + 1)) {
            const horizontalGap = Math.max(rect.left - other.right, other.left - rect.right);
            const verticalGap = Math.max(rect.top - other.bottom, other.top - rect.bottom);
            if (Math.max(horizontalGap, verticalGap) < 6) issues.push(selector + " memiliki tombol berimpitan");
          }
        }
      }
    }
    return issues;
  }, groups);
  assert.deepEqual(failures, [], `Tata letak tombol pada ${width} px`);
}

try {
  const portFile = join(profile, "python-port");
  const overlay = join(profile, "overlay.json");
  await writeFile(overlay, JSON.stringify(overrides));
  server = spawn("py", ["-3", "-u", "-c", serverCode, root, overlay, portFile],
    { stdio: "ignore", windowsHide: true });
  await waitFor(async () => {
    const address = await readFile(portFile, "utf8").catch(() => "");
    if (address) base = "http://127.0.0.1:" + address;
    return Boolean(base);
  }, "port server Python");
  await get(base);
  chrome = spawn(resolve(browser), ["--headless", "--remote-debugging-port=0", `--user-data-dir=${profile}`,
    "--disable-background-networking", "--no-first-run", "--no-default-browser-check", "about:blank"],
  { stdio: "ignore", windowsHide: true });
  let port;
  await waitFor(async () => {
    try {
      port = (await readFile(join(profile, "DevToolsActivePort"), "utf8")).split(/\r?\n/u)[0];
      return Boolean(port);
    } catch {
      if (chrome.exitCode !== null) throw new Error(`Chromium berhenti dengan kode ${chrome.exitCode}`);
      return false;
    }
  }, "port DevTools");
  let tab = await Tab.open(port);
  await tab.send("Page.navigate", { url: base });
  await tab.heading("CAT SKD CPNS 2026");
  assert.equal(await tab.run(() => document.querySelectorAll(".catalog li").length), catalog.packages.length);
  assert.equal(await tab.run(() => [...document.querySelectorAll(".catalog li span")]
    .filter(node => node.textContent === "Belum tersedia").length), catalog.packages.filter(entry => entry.status !== "active").length);
  await tab.image("beranda");
  await tab.click(`.catalog a[href="#paket/${args.paket}"]`);
  await tab.heading(title);
  assert.equal((await tab.run(records)).length, 0);
  await tab.clickText("Mulai simulasi");
  await tab.heading(questionHeading(1));
  assert.equal(await tab.run(() => document.querySelectorAll(".number").length), count);
  assert.equal(await tab.run(() => document.querySelector("#review-list")), null);
  const started = await tab.run(session);
  const examUrl = await tab.run(() => location.href);
  assert.equal(started.packageId, args.paket);
  assert.equal(started.packageVersion, selectedEntry.current);
  assert.equal(started.ruleVersion, release.ruleVersion);
  assert.equal(started.deadline - started.startedAt, rule.durationMinutes * 60_000);
  assert.ok(await tab.run(() => document.querySelector("#timer").getBoundingClientRect().bottom <= innerHeight));
  await tab.clickText("Ke soal ditandai berikutnya");
  await tab.until(() => document.querySelector("#attention-status").textContent === "Tidak ada soal ditandai.", "tanpa penanda");
  await tab.run((id) => {
    const save = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (key.startsWith("cat-skd-cpns:percobaan:")) {
        Storage.prototype.setItem = save;
        throw new Error("Gangguan penyimpanan uji");
      }
      return save.call(this, key, value);
    };
    document.querySelector(`input[value="${id}"]`).click();
  }, picked);
  await tab.until(() => document.querySelector(".response-status[role=alert]")?.textContent.includes("Gangguan penyimpanan uji"),
    "galat simpan terlihat di soal");
  assert.deepEqual((await tab.run(session)).answers, {});
  await tab.run((id) => document.querySelector(`input[value="${id}"]`).focus(), picked);
  await tab.key(" ", "Space", 32);
  await tab.until(id => document.querySelector(".selected input")?.value === id &&
    document.activeElement.value === id, "jawaban keyboard tersimpan dan fokus pulih", picked);
  await tab.click(radio(alternate));
  await tab.until(id => document.querySelector(".selected input")?.value === id, "ubah pilihan", alternate);
  await tab.clickText("Hapus pilihan");
  await tab.until(() => document.querySelector(".response-status")?.textContent === "Belum dijawab.", "hapus pilihan");
  await tab.run(id => {
    const lock = navigator.locks.request.bind(navigator.locks);
    navigator.locks.request = (...parameters) => new Promise(resolve => setTimeout(resolve, 180))
      .then(() => lock(...parameters));
    document.querySelector(`input[value="${id}"]`).click();
    const next = [...document.querySelectorAll("button")].find(button => button.textContent === "Berikutnya →");
    next.click();
    next.click();
    navigator.locks.request = lock;
  }, picked);
  await tab.heading(questionHeading(2));
  assert.deepEqual((await tab.run(session)).answers, { [keyed.id]: picked });
  await tab.run(() => document.querySelector("[data-focus=mark]").focus());
  await tab.key(" ", "Space", 32);
  await tab.until(() => document.querySelector("[data-focus=mark]")?.getAttribute("aria-pressed") === "true", "tanda tersimpan");
  await tab.clickText("Ke soal ditandai berikutnya");
  await tab.until(() => document.querySelector("#attention-status").textContent.includes("Hanya soal"), "satu penanda");
  await tab.send("Page.reload");
  await tab.heading(questionHeading(2));
  const afterReload = await tab.run(session);
  assert.equal(afterReload.deadline, started.deadline);
  assert.deepEqual(afterReload.marked, { [questions[1].id]: true });
  assert.deepEqual(afterReload.answers, { [keyed.id]: picked });
  await tab.until(minutes => document.querySelector("#timer")?.textContent !== `${minutes}:00`, "timer tetap berjalan", rule.durationMinutes);
  const boundary = questions.findIndex(question => question.subtest !== keyed.subtest);
  await jump(tab, boundary);
  await tab.clickText("Ke soal kosong berikutnya");
  await tab.heading(questionHeading(boundary + 1));
  await jump(tab, count);
  await tab.clickText("Tinjau sebelum selesai");
  await tab.clickText("Ke soal kosong berikutnya", "#modal");
  await tab.heading(questionHeading(2));
  assert.equal((await tab.run(session)).deadline, started.deadline);
  await jump(tab, figuralNumbers[0] ?? 2);

  const imageRows = [];
  for (const n of figuralNumbers) {
    await jump(tab, n);
    const images = await tab.run(async () => {
      const imgs = [...document.querySelectorAll(".question img")];
      await Promise.all(imgs.map(image => image.decode()));
      const pixels = imgs.slice(1).map((image) => {
        const canvas = document.createElement("canvas");
        canvas.width = 112;
        canvas.height = 93;
        canvas.getContext("2d").drawImage(image, 0, 0, 112, 93);
        return canvas.toDataURL();
      });
      return { sources: imgs.map(image => image.getAttribute("src")),
        readable: imgs.every(image => image.naturalWidth > 0 && image.alt && image.clientWidth > 45),
        unique: new Set(pixels).size };
    });
    assert.equal(images.sources.length, 6);
    const question = questions[n - 1];
    assert.deepEqual(images.sources, [question.asset, ...question.options.map(option => option.asset)]
      .map(asset => asset.src), `Urutan aset keliru pada ${question.id}`);
    assert.ok(images.readable, `Aset tidak terbaca pada soal ${n}`);
    assert.equal(images.unique, 5, `Opsi gambar identik pada soal ${n}`);
    imageRows.push([n, images.sources]);
  }
  if (figuralNumbers.length) {
    await tab.image("figural-laptop");
    await tab.run(() => document.querySelector(".stimulus figcaption button").focus());
    await tab.key(" ", "Space", 32);
    await tab.until(() => document.querySelector("#modal[open] img")?.naturalWidth > 0, "gambar pada dialog zoom");
    await tab.key("Escape", "Escape", 27);
    await tab.until(() => document.activeElement.matches(".stimulus figcaption button") &&
      !document.querySelector("#modal").open, "Escape dan fokus kembali dari pembesaran");
  }
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const widthFits = () => document.documentElement.scrollWidth <= innerWidth;
  assert.ok(await tab.run(widthFits));
  await tab.clickText("Peta soal");
  await tab.until(() => document.activeElement.id === "exam-map", "peta pada viewport ponsel");
  await tab.clickText("Kembali ke soal");
  await tab.until(() => document.activeElement.id === "question-title", "fokus kembali ke soal");
  await tab.send("Emulation.setPageScaleFactor", { pageScaleFactor: 2 });
  assert.equal(await tab.run(() => visualViewport.scale), 2);
  await tab.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1 });
  await tab.image("figural-ponsel");
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });

  const peer = await Tab.open(port);
  await peer.send("Page.navigate", { url: examUrl });
  await peer.heading(questionHeading(figuralNumbers.at(-1) ?? 2));
  await jump(peer, weighted[0].number);
  await tab.heading(questionHeading(weighted[0].number));
  for (const [index, value] of [4, 5].entries()) {
    const { question, number } = weighted[index];
    if (index) await jump(tab, number);
    const option = Object.keys(question.weights).find(id => question.weights[id] === value);
    await tab.click(radio(option));
    await tab.until(id => document.querySelector(".selected input")?.value === id, "TKP tersimpan", option);
    if (!index) {
      await tab.clickText("◇ Tandai ragu-ragu");
      await tab.until(() => document.querySelector("[data-focus=mark]")?.getAttribute("aria-pressed") === "true", "TKP terjawab ditandai");
    }
  }
  const hypothesisIndex = questions.findIndex(question => question.id === "p01-tiu-07");
  const hypothesis = questions[hypothesisIndex];
  const answeredCount = hypothesis ? 4 : 3;
  const expectedTotal = hypothesis ? 19 : 14;
  if (hypothesis) {
    await jump(tab, hypothesisIndex + 1);
    assert.equal(await tab.run(() => document.querySelector("#question-stem").textContent), hypothesis.stem);
    await tab.click(radio(hypothesis.correctId));
    await tab.until(id => document.querySelector(".selected input")?.value === id,
      "jawaban TIU-07 tersimpan", hypothesis.correctId);
    await jump(tab, weighted[1].number);
  }
  await tab.clickText("Selesaikan ujian");
  await tab.until(blank => document.querySelector("#modal[open] p")?.textContent.includes(`${blank} soal kosong dan 2 soal ditandai`),
    "konfirmasi data sesi", count - answeredCount);
  for (const width of [320, 390, 768, 1366]) {
    await checkButtonRows(tab, width, [".exam-actions", ".exam-footer", "#modal .actions", "#modal .attention-actions"]);
  }
  await tab.clickText("Ke soal ditandai berikutnya", "#modal");
  await tab.heading(questionHeading(2));
  await tab.clickText("Ke soal ditandai berikutnya");
  await tab.heading(questionHeading(weighted[0].number));
  await tab.run(() => document.querySelector(".exam-actions .primary").focus());
  await tab.key(" ", "Space", 32);
  await tab.until(() => document.querySelector("#modal")?.open, "dialog selesai lewat keyboard");
  await tab.key("Escape", "Escape", 27);
  await tab.until(() => document.activeElement.matches(".exam-actions .primary") &&
    !document.querySelector("#modal").open, "fokus kembali dari dialog selesai");
  await tab.clickText("Selesaikan ujian");
  assert.equal(await tab.run(() => document.querySelectorAll(".study-note").length), 0);
  if (release.studyGuide) assert.ok(!events.includes(base + "/" + release.studyGuide));
  await tab.clickText("Ya, selesaikan", "#modal");
  await tab.heading(`Hasil ${title}`);
  await peer.heading(`Hasil ${title}`);
  const final = await tab.run(session);
  assert.equal(final.finishReason, "manual");
  assert.equal(final.packageId, args.paket);
  assert.equal(final.packageVersion, selectedEntry.current);
  assert.equal(final.result.total, expectedTotal);
  assert.equal(final.result.subtests.TKP.points, 9);
  for (const width of [320, 390, 768, 1366]) {
    await checkButtonRows(tab, width, [".result-actions", ".all-subtests"]);
    const gap = await tab.run(() => document.querySelector(".result-actions").getBoundingClientRect().top -
      document.querySelector(".training-goal").getBoundingClientRect().bottom);
    assert.ok(gap >= 16, `Kotak target berimpitan dengan tombol hasil pada ${width} px`);
    if (width === 390 || width === 1366) {
      await tab.run(() => document.querySelector(".training-goal").scrollIntoView({ block: "center" }));
      await tab.image(`tombol-hasil-${width}`);
    }
  }
  await tab.click(".review-item summary");
  await tab.until((letter) => document.querySelector(".review-body .notice")?.textContent.includes(`Kunci ${letter}`),
    "huruf kunci sesuai urutan bank", "ABCDE"[keyed.options.findIndex(option => option.id === picked)]);
  assert.deepEqual(await tab.run(() => [...document.querySelectorAll(".review-options li > p:last-child")]
    .map(node => node.textContent)), keyed.options.map(option => option.reason));
  if (hypothesis) {
    const item = `.review-item[data-number="${hypothesisIndex + 1}"]`;
    const bestLetter = "ABCDE"[hypothesis.options.findIndex(option => option.id === hypothesis.correctId)];
    await tab.click(`${item} summary`);
    await tab.until((selector, letter) => document.querySelector(`${selector} .notice`)?.textContent.includes(`Kunci ${letter}`),
      "huruf kunci TIU-07 di ulasan", item, bestLetter);
    assert.deepEqual(await tab.run(selector => [...document.querySelectorAll(`${selector} .review-options li > p:last-child`)]
      .map(node => node.textContent), item), hypothesis.options.map(option => option.reason));
  }
  await tab.run(() => document.querySelectorAll(".review-item").forEach(item => { item.open = true; }));
  await tab.until(n => document.querySelectorAll(".study-note:not([hidden])").length === n,
    "panduan belajar untuk semua nomor", count);
  const notes = await tab.run(() => [...document.querySelectorAll(".study-note")].map(note =>
    [...note.querySelectorAll("dd")].map(node => node.textContent)));
  assert.ok(notes.every(values => values.length === 2 && values.every(value => value.trim())));
  if (release.studyGuide) {
    const { items } = await readJSON(release.studyGuide);
    assert.deepEqual(notes, questions.map(q => [items[q.id].tip, items[q.id].basics]));
  }
  const series = questions.findIndex(q => q.topic === "Deret angka");
  if (series >= 0) {
    await tab.run(n => {
      for (const item of document.querySelectorAll(".review-item")) item.open = Number(item.dataset.number) === n;
      document.querySelector(".review-item[open]").scrollIntoView();
    }, series + 1);
    await tab.image("pembahasan-deret");
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    await tab.run(() => document.querySelector(".review-item[open] .study-note").scrollIntoView({ block: "center" }));
    assert.ok(await tab.run(() => document.documentElement.scrollWidth <= innerWidth));
    await tab.image("pembahasan-ponsel");
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 768, deviceScaleFactor: 1, mobile: false });
  }
  const filter = (id, value) => tab.run((selector, next) => {
    const field = document.querySelector(selector);
    field.value = next;
    field.dispatchEvent(new Event("change"));
    return [...document.querySelectorAll(".review-item")].map(item => Number(item.dataset.number));
  }, id, value);
  await tab.clickText("Ulas TKP");
  assert.deepEqual(await filter("#filter-answer", "weighted"), [weighted[0].number]);
  await tab.click(".review-item summary");
  await tab.until(() => document.querySelectorAll(".weight").length === 5, "seluruh bobot TKP");
  await tab.until(() => document.querySelectorAll(".review-comparison > div").length === 2, "bandingkan bobot 5 dan 4");
  assert.deepEqual(await tab.run(() => [...document.querySelectorAll(".weight")].map(node => node.textContent)),
    weighted[0].question.options.map(option => `Bobot ${weighted[0].question.weights[option.id]}`));
  await tab.click("#filter-marked");
  assert.deepEqual(await filter("#filter-answer", "weighted"), [weighted[0].number]);
  await tab.click("#filter-marked");
  const blanks = await filter("#filter-answer", "blank");
  assert.equal(blanks.length, weighted.length - 2);
  await tab.click(".review-item summary");
  await tab.clickText(`Soal ${blanks[1]} berikutnya dalam filter →`);
  assert.equal(await tab.run(() => Number(document.activeElement.closest(".review-item")?.dataset.number)), blanks[1]);
  await tab.click(".topic-group:last-of-type summary");
  await tab.clickText(weighted[0].question.topic);
  assert.equal(await tab.run(() => document.querySelector("#filter-topic").value), weighted[0].question.topic);
  await tab.image("hasil");

  await tab.clickText("Ulangi paket");
  await tab.heading(title);
  await tab.clickText("Mulai simulasi");
  await tab.heading(questionHeading(1));
  const second = await tab.run(session);
  assert.notEqual(second.id, final.id);
  assert.deepEqual(second.answers, {});
  const secondUrl = await tab.run(() => location.href);
  tab.socket.close();
  await fetch(`http://127.0.0.1:${port}/json/close/${tab.target}`);
  tab = await Tab.open(port);
  await tab.send("Page.navigate", { url: base + "/#riwayat" });
  await tab.heading("Riwayat latihan");
  assert.equal(await tab.run(() => document.querySelectorAll(".history-list li").length), 2);
  await tab.click(".history-list .actions button");
  for (const width of [320, 390, 768, 1366]) {
    await checkButtonRows(tab, width, [".history-list .actions", "#modal .actions"]);
  }
  await tab.clickText("Batal", "#modal");
  await tab.clickText("Buka hasil");
  await tab.heading(`Hasil ${title}`);
  assert.deepEqual(await tab.run(session), final);
  await tab.send("Page.navigate", { url: secondUrl });
  await tab.heading(questionHeading(1));
  assert.equal((await tab.run(session)).deadline, second.deadline);
  await tab.clickText("Selesaikan ujian");
  await tab.until(() => document.querySelector("#modal").open, "dialog menjelang tenggat");
  await tab.run((time) => { Date.now = () => time; }, second.deadline);
  await tab.heading(`Hasil ${title}`);
  const expired = await tab.run(session);
  assert.deepEqual(expired.answers, {});
  assert.equal(expired.finishReason, "expired");
  assert.equal(expired.finishedAt, second.deadline);
  assert.equal(expired.revision, 1);
  assert.equal(expired.result.total, 0);
  await tab.until(() => !document.querySelector("#modal").open, "dialog ditutup saat waktu habis");
  await tab.until(total => document.querySelector(".result-comparison")?.textContent.includes(`Total -${total} poin`),
    "bandingkan dengan percobaan selesai sebelumnya", expectedTotal);
  await tab.send("Page.reload");
  await tab.heading(`Hasil ${title}`);
  assert.deepEqual(await tab.run(session), expired);
  assert.equal((await tab.run(records)).length, 2);

  await tab.run(() => localStorage.setItem("cat-skd-cpns:percobaan:v1:rusak", "tidak valid"));
  await tab.clickText("Buka riwayat");
  await tab.heading("Riwayat latihan");
  await tab.click(".recovery button");
  await tab.clickText("Keluarkan catatan", "#modal");
  await tab.until(() => !document.querySelector(".recovery"), "pemulihan satu catatan rusak");
  assert.equal((await tab.run(records)).length, 2);

  const previousCatalog = structuredClone(originalCatalog);
  const priorId = args.draft && !revisionPreview && !args.previous ? oldEntry.id : args.paket;
  const priorEntry = previousCatalog.packages.find(entry => entry.id === priorId);
  if (args.previous) {
    assert.ok(Object.hasOwn(priorEntry.versions, args.previous) && args.previous !== selectedEntry.current,
      "Pilih versi arsip lain untuk --previous");
    priorEntry.current = args.previous;
    priorEntry.status = "active";
  } else if (!args.draft) {
    const versions = Object.keys(priorEntry.versions);
    priorEntry.current = versions[versions.indexOf(selectedEntry.current) - 1] ?? selectedEntry.current;
  }
  if (args.paket !== priorEntry.id || selectedEntry.current !== priorEntry.current) {
    const oldVersion = priorEntry.current;
    const oldRule = priorEntry.versions[oldVersion].ruleVersion;
    const oldFile = await readJSON(priorEntry.versions[oldVersion].files[0]);
    const firstOld = oldFile.questions[0];
    const oldCount = rules.versions[oldRule].questionCount;
    const oldHeading = n => `Soal ${n} dari ${oldCount}`;
    // Seed old sessions on the same origin before making the candidate visible again.
    overrides["/data/paket.json"] = previousCatalog;
    await writeFile(overlay, JSON.stringify(overrides));
    await tab.send("Page.reload", { ignoreCache: true });
    await tab.heading("Riwayat latihan");
    const openOld = async () => {
      await goHome(tab);
      await tab.click(`.catalog a[href="#paket/${priorEntry.id}"]`);
      await tab.clickText("Mulai simulasi");
      await tab.heading(oldHeading(1));
      assert.equal((await tab.run(session)).packageVersion, oldVersion);
      await tab.click(radio(firstOld.correctId));
      await tab.until(id => document.querySelector(".selected input")?.value === id, "jawaban versi lama", firstOld.correctId);
      await tab.clickText("◇ Tandai ragu-ragu");
      await tab.until(() => document.querySelector("[data-focus=mark]")?.getAttribute("aria-pressed") === "true", "penanda versi lama");
      await tab.click('[aria-label^="Soal 2,"]');
      await tab.heading(oldHeading(2));
      return tab.run(session);
    };
    await openOld();
    await tab.clickText("Selesaikan ujian");
    await tab.clickText("Ya, selesaikan", "#modal");
    await tab.heading(`Hasil ${priorEntry.title}`);
    const oldResult = await tab.run(session);
    assert.equal(oldResult.result.total, 5);
    const oldActive = await openOld();
    assert.equal(oldActive.packageVersion, oldVersion);
    assert.equal(oldActive.ruleVersion, oldRule);
    if (args.fixture) {
      const fixtureVersion = "uji-riwayat";
      oldEntry.versions[fixtureVersion] = await fixtureRelease(oldEntry, fixtureVersion);
      oldEntry.current = fixtureVersion;
    }
    overrides["/data/paket.json"] = catalog;
    await writeFile(overlay, JSON.stringify(overrides));
    await tab.send("Page.reload", { ignoreCache: true });
    await tab.heading(oldHeading(2));
    assert.deepEqual(await tab.run(session), oldActive);
    await tab.click('[aria-label^="Soal 1,"]');
    await tab.heading(oldHeading(1));
    const oldLetter = "ABCDE"[firstOld.options.findIndex(option => option.id === firstOld.correctId)];
    await tab.until((id, letter) => {
      const selected = document.querySelector(".selected label");
      return selected?.querySelector("input").value === id &&
        selected.querySelector(".letter").textContent === letter &&
        document.querySelector("[data-focus=mark]")?.getAttribute("aria-pressed") === "true";
    }, "huruf dan penanda sesi arsip tetap tampil", firstOld.correctId, oldLetter);
    await tab.send("Page.navigate", { url: base + "/#percobaan/" + oldResult.id });
    await tab.heading(`Hasil ${priorEntry.title}`);
    assert.deepEqual(await tab.run(session), oldResult);
    await tab.click(".review-item summary");
    await tab.until(stem => document.querySelector(".review-body .stem")?.textContent === stem,
      "pembahasan versi lama", firstOld.stem);
    await tab.until(letter => document.querySelector(".review-body .notice")?.textContent.includes(`Kunci ${letter}`),
      "huruf kunci pada pembahasan versi lama", oldLetter);
    if (!priorEntry.versions[oldVersion].studyGuide) {
      await tab.until(() => document.querySelector(".study-note dt")?.textContent === "Tips submateri",
        "panduan umum pada riwayat tanpa panduan khusus");
    } else {
      const archive = priorEntry.versions[oldVersion];
      const { items } = await readJSON(archive.studyGuide);
      const archivedQuestions = (await Promise.all(archive.files.map(readJSON))).flatMap(file => file.questions);
      await tab.run(() => document.querySelectorAll(".review-item").forEach(item => { item.open = true; }));
      await tab.until(n => document.querySelectorAll(".study-note:not([hidden])").length === n,
        "panduan belajar versi arsip", oldCount);
      const archivedNotes = await tab.run(() => [...document.querySelectorAll(".study-note")].map(note =>
        [...note.querySelectorAll("dd")].map(node => node.textContent)));
      assert.deepEqual(archivedNotes, archivedQuestions.map(q => [items[q.id].tip, items[q.id].basics]));
    }
    await tab.clickText("Buka riwayat");
    await tab.heading("Riwayat latihan");
    assert.equal(await tab.run(() => document.querySelectorAll(".history-list li").length), 4);
    console.log(`Pemulihan ${priorEntry.id}@${oldVersion} setelah pratinjau ${args.paket}@${selectedEntry.current} lulus.`);
  }

  if (imageDir) {
    await goHome(tab);
    await tab.run(async (rows) => {
      const visual = document.createElement("main");
      visual.style.cssText = "max-width:none;padding:10px;background:white;";
      for (const [number, sources] of rows) {
        const row = document.createElement("div");
        row.style.cssText = "display:grid;grid-template-columns:40px 250px repeat(5,112px);gap:9px;align-items:center;border-bottom:1px solid #a9b9b1;margin-bottom:5px;";
        row.append(String(number));
        for (const src of sources) {
          const img = new Image();
          img.style.cssText = "display:block;width:100%;height:110px;object-fit:contain;background:#f2f7f4;";
          img.src = src;
          row.append(img);
          await img.decode();
        }
        visual.append(row);
      }
      document.body.replaceChildren(visual);
    }, imageRows);
    await tab.image("semua-figural", true);
  }
  const resources = events.filter(url => /^https?:/u.test(url));
  assert.ok(release.files.every(path => resources.includes(base + "/" + path)));
  assert.ok(resources.every(url => url.startsWith(base + "/")), "Permintaan aset eksternal");
  const permittedFiles = new Set(catalog.packages.filter(entry => entry.status === "active")
    .flatMap(entry => Object.values(entry.versions).flatMap(version =>
      version.studyGuide ? [...version.files, version.studyGuide] : version.files)));
  const banks = resources.map(url => new URL(url).pathname.slice(1))
    .filter(path => path.startsWith("data/") && !["data/paket.json", "data/aturan.json"].includes(path));
  assert.ok(banks.every(path => permittedFiles.has(path)), "Bank slot kosong diminta");
  console.log(`Browser Chromium: ${args.paket}@${selectedEntry.current}, ${count} soal, ${figuralNumbers.length * 6} SVG. Navigasi dan dialog lewat keyboard, penyimpanan tertunda, dua tab, filter, penilaian, riwayat, waktu habis, layar 390 px, dan permintaan lokal lulus.`);
} finally {
  for (const socket of sockets) socket.close();
  chrome?.kill();
  server?.kill();
  if (chrome && chrome.exitCode === null) await Promise.race([once(chrome, "exit"), sleep(3_000)]);
  if (dirname(profile) === resolve(tmpdir())) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
