import assert from "node:assert/strict";
import { once } from "node:events";
import { spawn } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [browser, ...flags] = process.argv.slice(2);
if (!browser) throw new Error("Jalankan dengan path Chrome atau Chromium sebagai argumen pertama.");
const preview = flags.includes("--draft");
const imageDir = flags.find((flag) => flag.startsWith("--images="))?.slice("--images=".length);
const root = fileURLToPath(new URL("../", import.meta.url));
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
        if sys.argv[2] == "draft" and self.path == "/data/paket.json":
            catalog = json.loads((root / "data/paket.json").read_text(encoding="utf-8"))
            catalog["packages"][0]["status"] = "active"
            body = json.dumps(catalog).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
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
    await tab.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });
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
  await tab.heading(`Soal ${n} dari 110`);
};
const goHome = async tab => {
  await tab.click("nav a[href='#beranda']");
  await tab.heading("CAT SKD CPNS 2026");
};

try {
  const portFile = join(profile, "python-port");
  server = spawn("py", ["-3", "-u", "-c", serverCode, root, preview ? "draft" : "active", portFile],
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
  assert.equal(await tab.run(() => document.querySelectorAll(".catalog li").length), 10);
  assert.equal(await tab.run(() => [...document.querySelectorAll(".catalog li span")]
    .filter(node => node.textContent === "Belum tersedia").length), 9);
  await tab.image("beranda");
  await tab.clickText("Lihat petunjuk");
  await tab.heading("Paket 01");
  assert.equal((await tab.run(records)).length, 0);
  await tab.clickText("Mulai simulasi");
  await tab.heading("Soal 1 dari 110");
  assert.equal(await tab.run(() => document.querySelectorAll(".number").length), 110);
  assert.equal(await tab.run(() => document.querySelector("#review-list")), null);
  const started = await tab.run(session);
  const examUrl = await tab.run(() => location.href);
  assert.equal(started.deadline - started.startedAt, 6_000_000);
  await tab.click("input[data-focus='o1']");
  await tab.until(() => /tersimpan/.test(document.querySelector(".response-status")?.textContent), "jawaban disimpan");
  await tab.click("input[data-focus='o2']");
  await tab.until(() => document.querySelector(".selected input")?.value === "o2", "ubah pilihan");
  await tab.clickText("Hapus pilihan");
  await tab.until(() => document.querySelector(".response-status")?.textContent === "Belum dijawab.", "hapus pilihan");
  await tab.click("input[data-focus='o1']");
  await tab.until(() => document.querySelector(".selected input")?.value === "o1", "pilih ulang");
  await jump(tab, 2);
  await tab.clickText("◇ Tandai ragu-ragu");
  await tab.until(() => document.querySelector("[data-focus=mark]")?.getAttribute("aria-pressed") === "true", "tanda tersimpan");
  await tab.send("Page.reload");
  await tab.heading("Soal 2 dari 110");
  const afterReload = await tab.run(session);
  assert.equal(afterReload.deadline, started.deadline);
  assert.deepEqual(afterReload.marked, { "p01-twk-02": true });
  assert.deepEqual(afterReload.answers, { "p01-twk-01": "o1" });
  await tab.until(() => document.querySelector("#timer")?.textContent !== "100:00", "timer tetap berjalan");

  const imageRows = [];
  for (let n = 56; n <= 65; n += 1) {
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
    assert.ok(images.readable, `Aset tidak terbaca pada soal ${n}`);
    assert.equal(images.unique, 5, `Opsi gambar identik pada soal ${n}`);
    imageRows.push(images.sources);
  }
  await tab.image("figural-laptop");
  await tab.clickText("Perbesar stimulus");
  await tab.until(() => document.querySelector("#modal[open] img")?.naturalWidth > 0, "gambar pada dialog zoom");
  await tab.clickText("Tutup", "#modal");
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  const widthFits = () => document.documentElement.scrollWidth <= innerWidth;
  assert.ok(await tab.run(widthFits));
  await tab.image("figural-ponsel");
  await tab.send("Emulation.setDeviceMetricsOverride", { width: 1366, height: 900, deviceScaleFactor: 1, mobile: false });

  const peer = await Tab.open(port);
  await peer.send("Page.navigate", { url: examUrl });
  await peer.heading("Soal 65 dari 110");
  await jump(peer, 66);
  await tab.heading("Soal 66 dari 110");
  await tab.clickText("Selesaikan ujian");
  await tab.until(() => document.querySelector("#modal[open] p")?.textContent.includes("109 soal kosong dan 1 soal ditandai"), "konfirmasi data sesi");
  await tab.clickText("Ya, selesaikan", "#modal");
  await tab.heading("Hasil Paket 01");
  await peer.heading("Hasil Paket 01");
  const final = await tab.run(session);
  assert.equal(final.finishReason, "manual");
  assert.equal(final.result.total, 5);
  await tab.click(".review-item summary");
  await tab.until(() => document.querySelector(".review-item details, .review-item .review-body")?.textContent.includes("Kunci"), "ulasan dan kunci");
  const filtered = await tab.run(() => {
    const filter = document.querySelector("#filter-answer");
    filter.value = "weighted";
    filter.dispatchEvent(new Event("change"));
    return document.querySelectorAll(".review-item").length;
  });
  assert.equal(filtered, 45);
  await tab.click(".review-item summary");
  await tab.until(() => document.querySelectorAll(".weight").length === 5, "seluruh bobot TKP");
  await tab.image("hasil");

  await tab.clickText("Ulangi paket");
  await tab.heading("Paket 01");
  await tab.clickText("Mulai simulasi");
  await tab.heading("Soal 1 dari 110");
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
  await tab.clickText("Buka hasil");
  await tab.heading("Hasil Paket 01");
  assert.deepEqual(await tab.run(session), final);
  await tab.send("Page.navigate", { url: secondUrl });
  await tab.heading("Soal 1 dari 110");
  assert.equal((await tab.run(session)).deadline, second.deadline);
  await tab.run((time) => {
    Date.now = () => time;
    document.querySelector("input[data-focus='o1']").click();
  }, second.deadline + 20);
  await tab.heading("Hasil Paket 01");
  const expired = await tab.run(session);
  assert.deepEqual(expired.answers, {});
  assert.equal(expired.finishReason, "expired");
  assert.equal(expired.finishedAt, second.deadline);
  assert.equal(expired.revision, 1);
  assert.equal(expired.result.total, 0);
  await tab.send("Page.reload");
  await tab.heading("Hasil Paket 01");
  assert.deepEqual(await tab.run(session), expired);
  assert.equal((await tab.run(records)).length, 2);

  await tab.run(() => localStorage.setItem("cat-skd-cpns:percobaan:v1:rusak", "tidak valid"));
  await tab.clickText("Buka riwayat");
  await tab.heading("Riwayat latihan");
  await tab.click(".recovery button");
  await tab.clickText("Keluarkan catatan", "#modal");
  await tab.until(() => !document.querySelector(".recovery"), "pemulihan satu catatan rusak");
  assert.equal((await tab.run(records)).length, 2);

  if (imageDir) {
    await goHome(tab);
    await tab.run(async (rows) => {
      const visual = document.createElement("main");
      visual.style.cssText = "max-width:none;padding:10px;background:white;";
      for (const [i, sources] of rows.entries()) {
        const row = document.createElement("div");
        row.style.cssText = "display:grid;grid-template-columns:40px 250px repeat(5,112px);gap:9px;align-items:center;border-bottom:1px solid #a9b9b1;margin-bottom:5px;";
        row.append(String(i + 56));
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
  assert.ok(resources.length > 60);
  assert.ok(resources.every(url => url.startsWith(base + "/")), "Permintaan aset eksternal");
  assert.ok(resources.every(url => !/paket-0[2-9]|paket-10/u.test(url)), "Bank slot kosong diminta");
  console.log("Browser Chromium: katalog, petunjuk, 110 nomor, 60 SVG, layar 390 px, simpan/ubah/hapus, penanda, muat ulang, dua tab, akhir manual, filter/ulasan, riwayat, percobaan baru, jawaban terlambat, waktu habis tepat sekali, pemulihan catatan rusak, dan permintaan lokal lulus.");
} finally {
  for (const socket of sockets) socket.close();
  chrome?.kill();
  server?.kill();
  if (chrome && chrome.exitCode === null) await Promise.race([once(chrome, "exit"), sleep(3_000)]);
  if (dirname(profile) === resolve(tmpdir())) {
    await rm(profile, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
  }
}
