import { setup, loadPackage } from "./config.js";
import { matchesReview, reviewData } from "./score.js";
import { loadStudyGuide, studyNote } from "./study.js";
import { remaining, savedRecords, sessionStore, storagePrefix, verifySession } from "./session.js";
import { h, button, link, assetImage, heading, formatClock, formatDate, letter, sourceLinks } from "./view.js";
import { accountPage } from "./account.js";
import { rankingPage, rankingPanel, saveProgress, startRanked } from "./leaderboard.js";

const main = document.querySelector("#app");
const modal = document.querySelector("#modal");
const versions = new Map();
let config;
let store;
let routeRevision = 0;
let exam;
let notice;
let opening = false;
let closePage;

function setContent(content, focus = true) {
  main.replaceChildren(content);
  if (focus) main.querySelector("h1")?.focus({ preventScroll: true });
}

function showNotice(message, error = false) {
  notice?.remove();
  notice = h("p", { class: error ? "notice error" : "notice", role: error ? "alert" : "status" }, message);
  main.prepend(notice);
}

function storageError(error) {
  return `Perubahan tidak dapat disimpan. ${error.message} Periksa izin atau ruang penyimpanan browser, lalu coba lagi.`;
}

function dialog(title, content, actions) {
  if (modal.open) modal.close();
  modal.replaceChildren(h("h2", { id: "modal-title" }, title), content, h("div", { class: "actions dialog-actions" }, actions));
  modal.showModal();
}

function closeDialog() {
  if (modal.open) modal.close();
}

function go(hash) {
  if (location.hash === hash) renderRoute();
  else location.hash = hash;
}

function loadVersion(id, version) {
  const key = `${id}/${version}`;
  if (!versions.has(key)) {
    const pack = loadPackage(config, id, version).catch((error) => {
      versions.delete(key);
      throw error;
    });
    versions.set(key, pack);
  }
  return versions.get(key);
}

function currentReleaseFor(record) {
  const entry = config.catalog.packages.find(item => item.id === record.packageId);
  if (entry?.status === "active" && entry.access !== "plus" && entry.current === record.packageVersion &&
      entry.versions?.[entry.current]?.ruleVersion === record.ruleVersion) return entry;
}

function durationRow(rule) {
  return h("dl", { class: "summary" },
    [[rule.questionCount, "Soal"], [rule.durationMinutes, "Menit"], [rule.maxScore, "Skor maksimum"]].map(([value, title]) =>
      h("div", {}, h("dt", {}, title), h("dd", {}, value))));
}

function home() {
  const rule = config.rules.versions[config.rules.current];
  const { records, corrupt } = savedRecords();
  const active = records.find(record => record.status === "active" && currentReleaseFor(record));
  setContent(h("div", {},
    h("section", { class: "hero", "aria-labelledby": "hero-title" },
      h("div", { class: "hero-copy" }, h("p", { class: "eyebrow" }, "Simulasi pribadi"),
        h("h1", { id: "hero-title", tabindex: "-1" }, "CAT SKD CPNS 2026"),
        h("p", {}, "Latihan kebutuhan umum dengan waktu ujian, penilaian per subtes, dan pembahasan setiap pilihan."),
        h("div", { class: "actions" },
          active && link("Lanjutkan sesi tersimpan", `#percobaan/${active.id}`, "button primary on-dark"),
          link("Lihat paket", "#katalog", "button on-dark"))),
      durationRow(rule)),
    corrupt.length > 0 && h("p", { class: "notice error" }, "Ada catatan lokal yang tidak dapat dibaca. ", link("Buka Riwayat", "#riwayat")),
    h("div", { class: "home-grid", id: "katalog" },
      h("section", { class: "panel" }, h("h2", {}, "Katalog paket"),
        h("p", { class: "notice" }, "Paket 01 bisa dicoba gratis. Paket 02–10 masih disiapkan. Saat tersedia, Plus memberi akses ke semua paket soal selama 30 hari."),
        h("ul", { class: "catalog" }, config.catalog.packages.map((entry) => {
          const available = entry.status === "active" && entry.access !== "plus";
          return h("li", { class: available ? "available" : "" },
            h("strong", {}, entry.title),
            h("span", {}, available ? link("Lihat petunjuk", `#paket/${entry.id}`, "button primary small") :
              entry.status === "active" ? "Akses Plus belum dibuka" : "Belum tersedia"));
        }))),
      h("aside", { class: "panel", "aria-label": "Acuan ujian" },
        h("h2", {}, "Ambang kebutuhan umum"),
        h("dl", { class: "thresholds" }, Object.entries(rule.subtests).map(([id, spec]) =>
          h("div", {}, h("dt", {}, h("strong", {}, id), h("small", {}, spec.name)), h("dd", {}, spec.threshold)))),
        h("p", {}, "Ketiga ambang perlu dipenuhi."),
        h("hr"),
        h("h3", {}, rule.title),
        h("p", { class: "muted" }, "Diperiksa ", new Intl.DateTimeFormat("id-ID", { dateStyle: "long", timeZone: "UTC" }).format(new Date(rule.checked)),
          ". ", rule.status),
        rule.dateNote && h("p", { class: "muted" }, rule.dateNote),
        sourceLinks(rule.sources)))));
  if (location.hash === "#katalog") document.querySelector("#katalog").scrollIntoView();
}

async function begin(pack, ranked) {
  if (opening) return;
  opening = true;
  const route = routeRevision;
  let online;
  try {
    if (ranked) {
      showNotice("Menyiapkan sesi daring…");
      online = await startRanked(pack);
      if (route !== routeRevision) return;
    }
    const record = await store.start(pack, online);
    if (route === routeRevision) go(`#percobaan/${record.id}`);
  } catch (error) {
    if (route === routeRevision) showNotice(ranked && !online ? error.message : storageError(error), true);
  } finally {
    opening = false;
  }
}

function instructions(pack) {
  const ranked = config.catalog.online && pack.entry.access === "free" ? h("input", { type: "checkbox" }) : null;
  const previous = savedRecords().records.find((record) =>
    record.status === "active" && record.packageId === pack.entry.id && currentReleaseFor(record));
  const startNew = () => {
    if (!previous) return begin(pack, ranked?.checked);
    dialog("Mulai percobaan baru?", h("p", {}, "Sesi sebelumnya tetap tersimpan dan waktunya terus berjalan."), [
      button("Kembali", closeDialog),
      button("Mulai percobaan baru", () => { closeDialog(); begin(pack, ranked?.checked); }, "button primary"),
    ]);
  };
  setContent(h("div", { class: "narrow" },
    link("← Kembali ke katalog", "#katalog", "back"),
    heading(pack.entry.title, "Petunjuk simulasi kebutuhan umum"),
    h("section", { class: "panel" },
      durationRow(pack.rule),
      h("dl", { class: "thresholds" }, Object.entries(pack.rule.subtests).map(([id, spec]) =>
        h("div", {}, h("dt", {}, `${id} · ${spec.count} soal`),
          h("dd", { class: "threshold-with-label" }, h("span", {}, "Ambang "), h("span", {}, spec.threshold))))),
      h("ul", { class: "instructions" },
        h("li", {}, "Waktu berjalan untuk seluruh soal dan dimulai saat Anda memilih Mulai simulasi."),
        h("li", {}, `TWK dan TIU memberi ${pack.rule.correctPoints} poin untuk jawaban benar. TKP memakai bobot latihan 1–5. Jawaban salah TWK/TIU dan jawaban kosong bernilai ${pack.rule.blankPoints}.`),
        h("li", {}, "Anda dapat melompat nomor, mengganti atau menghapus jawaban, dan menandai soal ragu-ragu. Jawaban dan tanda tersimpan di browser ini."),
        h("li", {}, "Waktu terus berjalan saat halaman ditutup. Gunakan alamat dan profil browser yang sama untuk melanjutkan."),
        h("li", {}, "Pembahasan dan bobot tiap opsi terbuka setelah ujian selesai. Soal disusun sebagai latihan orisinal.")),
      ranked && h("div", { class: "rank-opt" },
        h("label", {}, ranked, "Siapkan skor untuk peringkat"),
        h("p", {}, "Masuk melalui ", link("Akun", "#akun/" + pack.entry.id), " sebelum mulai. Server menerima jawaban untuk menghitung skor. Skor pribadi berlaku 90 hari setelah tenggat. Saat waktu habis, skor terakhir yang tersinkron akan dipakai."),
        h("p", {}, "Setelah selesai, Anda bisa memilih untuk tetap pribadi, tampil anonim, atau memakai nama akun.")),
      h("div", { class: "actions" },
        previous && link("Lanjutkan sesi", `#percobaan/${previous.id}`, "button"),
        button("Mulai simulasi", startNew, "button primary")))));
}

function zoom(asset) {
  dialog("Gambar figural", h("figure", { class: "zoom-figure" }, assetImage(asset)), [button("Tutup", closeDialog)]);
}

function figure(asset, mode = "") {
  const container = h("figure", { class: `stimulus ${mode}` },
    h("div", { class: "stimulus-frame" }, assetImage(asset)),
    h("figcaption", {}, button("Perbesar stimulus", () => zoom(asset), "button small")));
  return container;
}

function statusOf(record, question) {
  return [record.answers[question.id] ? "Terjawab" : "Kosong", record.marked[question.id] ? "Ditandai" : ""].filter(Boolean);
}

function focusSection(selector) {
  const target = main.querySelector(selector);
  target?.focus({ preventScroll: true });
  target?.scrollIntoView({ block: "start" });
}

function jumpToAttention(kind) {
  const { pack, record } = exam;
  const matches = kind === "blank"
    ? question => !record.answers[question.id]
    : question => Boolean(record.marked[question.id]);
  for (let step = 1; step < pack.questions.length; step += 1) {
    const position = (record.position + step) % pack.questions.length;
    if (matches(pack.questions[position])) {
      closeDialog();
      return change({ type: "position", value: position }, "question");
    }
  }
  const group = kind === "blank" ? "kosong" : "ditandai";
  const message = matches(pack.questions[record.position])
    ? `Hanya soal saat ini yang ${group}.`
    : `Tidak ada soal ${group}.`;
  const status = modal.open ? modal.querySelector(".attention-status") : main.querySelector("#attention-status");
  if (status) status.textContent = message;
}

function attentionButtons() {
  return [
    button("Ke soal kosong berikutnya", () => jumpToAttention("blank"), "button small"),
    button("Ke soal ditandai berikutnya", () => jumpToAttention("marked"), "button small"),
  ];
}

function palette(pack, record) {
  const groups = Object.keys(pack.rule.subtests).map((subtest) => {
    const buttons = pack.questions.flatMap((question, index) => {
      if (question.subtest !== subtest) return [];
      const [answered, marked] = statusOf(record, question);
      return [button(h("span", {}, index + 1, marked && h("span", { class: "number-mark", "aria-hidden": "true" }, "◆")),
        () => change({ type: "position", value: index }, "question"),
        `number ${answered === "Terjawab" ? "answered" : ""}`, {
          "aria-current": index === record.position ? "step" : undefined,
          "aria-label": `Soal ${index + 1}, ${answered.toLowerCase()}${marked ? ", ditandai" : ""}`,
        })];
    });
    return h("div", {}, h("h3", {}, subtest), h("div", { class: "numbers" }, buttons));
  });
  const { blank, marked } = summaryCounts(record, pack);
  return h("nav", { class: "panel palette", "aria-label": "Navigasi soal", id: "exam-map", tabindex: "-1" },
    h("div", { class: "section-actions" }, h("h2", {}, "Peta soal"),
      button("Kembali ke soal", () => focusSection("#question-title"), "button small mobile-map")),
    h("p", { class: "map-count" }, `${blank} kosong · ${marked} ditandai`),
    h("div", { class: "attention-actions" }, attentionButtons()),
    h("p", { id: "attention-status", class: "attention-status", role: "status" }),
    h("div", { class: "map-legend" },
      h("span", {}, h("i", { class: "legend-box filled", "aria-hidden": "true" }), "Terjawab"),
      h("span", {}, h("i", { class: "legend-box", "aria-hidden": "true" }), "Kosong"),
      h("span", {}, h("i", { class: "legend-mark", "aria-hidden": "true" }, "◆"), "Ditandai")), groups);
}

function examOption(option, index, selected) {
  const radio = h("input", { type: "radio", name: "jawaban", value: option.id,
    checked: selected === option.id, "data-focus": option.id });
  radio.addEventListener("change", () => change({ type: "answer", value: option.id }, option.id));
  return h("li", { class: `option ${selected === option.id ? "selected" : ""}` },
    h("label", {}, radio, h("span", { class: "letter", "aria-hidden": "true" }, letter(index)),
      h("span", { class: "sr-only" }, `Pilihan ${letter(index)}. `),
      option.asset ? assetImage(option.asset, "option-image") : h("span", {}, option.text)),
    option.asset && button(`Perbesar ${letter(index)}`, () => zoom(option.asset), "button small enlarge"));
}

function summaryCounts(record, pack) {
  const answered = Object.keys(record.answers).length;
  return { answered, blank: pack.questions.length - answered, marked: Object.keys(record.marked).length };
}

async function confirmFinish() {
  const live = exam;
  if (!live || live.saving) return;
  await sync();
  if (exam !== live || live.saving || live.record.status !== "active") return;
  const { blank, marked } = summaryCounts(live.record, live.pack);
  const revision = live.record.revision;
  dialog("Selesaikan ujian?", h("div", { class: "finish-dialog-content" },
    h("p", {}, `${blank} soal kosong dan ${marked} soal ditandai. Jawaban akan dikunci dan pembahasan dibuka.`),
    h("div", { class: "attention-actions" }, attentionButtons()),
    h("p", { class: "attention-status", role: "status" })), [
    button("Lanjut mengerjakan", closeDialog),
    button("Ya, selesaikan", () => { closeDialog(); change({ type: "finish" }, null, revision); }, "button primary"),
  ]);
}

function renderExam(focusKey) {
  const { pack, record } = exam;
  const { answered, blank, marked } = summaryCounts(record, pack);
  const question = pack.questions[record.position];
  const currentAnswer = record.answers[question.id];
  const isMarked = Boolean(record.marked[question.id]);
  const last = record.position === pack.questions.length - 1;
  const mode = question.topic === "Penalaran matriks" ? "matrix" : "strip";
  setContent(h("div", {},
    h("div", { class: "exam-top panel" },
      h("div", {}, h("p", { class: "eyebrow" }, pack.entry.title),
        h("p", { class: "exam-count", "aria-live": "polite" }, `${answered} terjawab · ${blank} kosong · ${marked} ditandai`)),
      h("div", { class: "timer" }, h("span", {}, "Sisa waktu"),
        h("strong", { id: "timer", role: "timer", "aria-live": "off" }, formatClock(remaining(record)))),
      h("div", { class: "exam-actions" },
        button("Peta soal", () => focusSection("#exam-map"), "button mobile-map"),
        button("Selesaikan ujian", confirmFinish, "button primary"))),
    h("div", { class: "exam-grid" },
      h("section", { class: "panel question", "aria-labelledby": "question-title" },
        h("header", { class: "question-header" },
          h("div", {}, h("p", { class: "eyebrow" }, question.subtest),
            h("h1", { id: "question-title", tabindex: "-1", "data-focus": "question" }, `Soal ${record.position + 1} dari ${pack.questions.length}`)),
          button(isMarked ? "◆ Ditandai" : "◇ Tandai ragu-ragu", () => change({ type: "mark" }, "mark"),
            "button small", { "aria-pressed": String(isMarked), "data-focus": "mark" })),
        h("p", { class: "stem", id: "question-stem" }, question.stem),
        question.asset && figure(question.asset, mode),
        h("fieldset", { class: "answer-set", "aria-describedby": "question-stem" },
          h("legend", { class: "sr-only" }, "Pilih satu jawaban"),
          h("ul", { class: `options ${question.asset ? "figure-options" : ""}` },
            question.options.map((option, index) => examOption(option, index, currentAnswer)))),
        h("div", { class: "answer-status" },
          h("p", { class: "response-status", role: "status" },
            currentAnswer ? `Jawaban ${letter(question.options.findIndex((option) => option.id === currentAnswer))} tersimpan.` : "Belum dijawab."),
          button("Hapus pilihan", () => change({ type: "answer", value: null }, "question"),
            "button quiet small", { id: "clear-answer", disabled: !currentAnswer })),
        config.catalog.online && record.rankedAttempt && h("p", { class: "rank-sync muted", role: "status" }, exam.syncStatus || "Sesi daring · Skor pribadi"),
        last && h("p", { class: "muted last-question" }, "Ini soal terakhir. Periksa peta soal atau tinjau ringkasan sebelum selesai."),
        h("div", { class: "exam-footer" },
          button("← Sebelumnya", () => change({ type: "position", value: record.position - 1 }, "question"),
            "button", { disabled: record.position === 0 }),
          last ? button("Tinjau sebelum selesai", confirmFinish, "button primary")
            : button("Berikutnya →", () => change({ type: "position", value: record.position + 1 }, "question"),
              "button primary"))),
      palette(pack, record))), false);
  if (focusKey) main.querySelector(`[data-focus="${focusKey}"]`)?.focus({ preventScroll: true });
}

function applyRecord(live, response, focus, announce = false) {
  if (exam !== live || response.record.revision < live.record.revision) return;
  if (response.record.status === "finished") {
    live.record = response.record;
    exam = null;
    closeDialog();
    resultPage(live.pack, live.record);
    window.scrollTo(0, 0);
  } else if (response.record.revision !== live.record.revision || focus || response.stale) {
    live.record = response.record;
    renderExam(focus);
    if (focus === "question") window.scrollTo(0, 0);
    if (response.stale || announce) {
      showNotice(response.stale
        ? "Sesi berubah di tab lain. Perubahan terbaru sudah dimuat. Ulangi tindakan jika masih diperlukan."
        : "Perubahan dari tab lain sudah dimuat.");
    }
  }
}

async function syncScore(live) {
  const record = live.record;
  live.syncRevision = record.revision;
  const saved = await saveProgress(live.pack, record).catch(() => false);
  if (exam !== live || live.syncRevision !== record.revision) return;
  live.syncStatus = saved ? "Sesi daring · Skor pribadi tersinkron" :
    "Jawaban tersimpan di perangkat. Sinkronisasi skor tertunda. Periksa koneksi dan akun.";
  const label = main.querySelector(".rank-sync");
  if (label) label.textContent = live.syncStatus;
}

async function change(action, focus, expectedRevision = exam?.record.revision) {
  const live = exam;
  if (!live) return;
  if (live.saving) {
    if (action.type === "position") live.nextMove = { action, focus };
    return;
  }
  live.saving = true;
  const fields = main.querySelector(".answer-set");
  const marker = main.querySelector('[data-focus="mark"]');
  const clear = main.querySelector("#clear-answer");
  const responseStatus = main.querySelector(".response-status");
  for (const control of [fields, marker, clear]) if (control) control.disabled = true;
  if (responseStatus) responseStatus.textContent = "Menyimpan perubahan…";
  let committedRevision;
  try {
    const response = await store.update(live.record.id, live.pack, action, expectedRevision);
    const sendScore = config.catalog.online && live.record.rankedAttempt && !response.stale && action.type === "answer" &&
      response.record.status === "active";
    if (sendScore) live.syncStatus = "Menyinkronkan skor pribadi…";
    applyRecord(live, response, focus);
    if (sendScore && exam === live) void syncScore(live);
    if (!response.stale) committedRevision = response.record.revision;
  } catch (error) {
    if (exam === live) {
      renderExam(focus);
      const status = main.querySelector(".response-status");
      status.setAttribute("role", "alert");
      status.classList.add("notice", "error");
      status.textContent = storageError(error);
      status.scrollIntoView({ block: "nearest" });
    }
  } finally {
    live.saving = false;
    const move = live.nextMove;
    live.nextMove = undefined;
    if (move && exam === live && committedRevision === live.record.revision) {
      await change(move.action, move.focus, committedRevision);
    }
  }
}

async function sync(announce = false) {
  const live = exam;
  if (!live) return;
  try {
    const response = await store.update(live.record.id, live.pack);
    if (exam === live && response.record.revision >= live.record.revision) {
      applyRecord(live, response, null, announce);
    }
  } catch (error) {
    if (exam === live && !notice?.isConnected) showNotice(storageError(error), true);
  }
}

function tick() {
  if (!exam) return;
  const time = remaining(exam.record);
  const timer = document.querySelector("#timer");
  if (timer) {
    timer.textContent = formatClock(time);
    timer.classList.toggle("ending", time <= 300_000);
  }
  if (!time && !exam.saving) sync();
}

function durationLabel(record) {
  const seconds = Math.floor((record.finishedAt - record.startedAt) / 1000);
  return `${Math.floor(seconds / 60)} menit ${seconds % 60} detik`;
}

function signed(points) {
  return points > 0 ? `+${points}` : String(points);
}

function previousResults(record, records) {
  const attempts = records.filter(candidate =>
    candidate.status === "finished" && candidate.packageId === record.packageId &&
    candidate.packageVersion === record.packageVersion && candidate.ruleVersion === record.ruleVersion)
    .sort((a, b) => a.finishedAt - b.finishedAt || a.startedAt - b.startedAt || a.id.localeCompare(b.id));
  const position = attempts.findIndex(candidate => candidate.id === record.id);
  return position > 0 ? attempts.slice(0, position) : [];
}

function describeSubtest(summary) {
  if (summary.weighted) {
    return `Kosong ${summary.blank} · ` +
      summary.weights.map((count, index) => `Bobot ${index + 1}: ${count}`).join(" · ");
  }
  return `Benar ${summary.correct} · Salah ${summary.incorrect} · Kosong ${summary.blank}`;
}

function resultPage(pack, record) {
  const result = record.result;
  let ranking;
  if (config.catalog.online && pack.entry.access === "free") {
    if (record.rankedAttempt) {
      const { panel, close } = rankingPanel(pack, record);
      closePage = close;
      ranking = panel;
    } else {
      ranking = h("section", { class: "panel" }, h("h2", {}, "Peringkat latihan"),
        h("p", {}, "Hasil ini tersimpan di perangkat. Untuk berbagi skor, pilih “Siapkan skor untuk peringkat” sebelum memulai sesi berikutnya."),
        link("Lihat peringkat", "#peringkat", "button"));
    }
  }
  const guide = loadStudyGuide(pack);
  const status = result.met
    ? "Memenuhi ambang batas simulasi kebutuhan umum"
    : "Belum memenuhi ambang batas simulasi kebutuhan umum";
  const { rows, subtests } = reviewData(pack.questions, record.answers, record.marked, pack.rule);
  const past = previousResults(record, savedRecords().records);
  const earlier = past.at(-1);
  const list = h("div", { class: "review-list", id: "review-list" });
  const count = h("p", { class: "muted", role: "status", id: "review-count" });
  const subtestFilter = h("select", { id: "filter-subtest" }, h("option", { value: "" }, "Semua subtes"),
    Object.keys(pack.rule.subtests).map((id) => h("option", { value: id }, id)));
  const topicFilter = h("select", { id: "filter-topic" });
  const answerFilter = h("select", { id: "filter-answer" },
    [["", "Semua jawaban"], ["blank", "Kosong"], ["incorrect", "Salah TWK/TIU"], ["weighted", "TKP terjawab berbobot 1–4"]]
      .map(([value, label]) => h("option", { value }, label)));
  const markedFilter = h("input", { id: "filter-marked", type: "checkbox" });
  const reviewTitle = h("h2", { id: "review-title", tabindex: "-1" }, "Pembahasan");

  function update() {
    const matches = rows.filter(row => matchesReview(row, {
      subtest: subtestFilter.value, topic: topicFilter.value, answer: answerFilter.value, marked: markedFilter.checked,
    }));
    const open = index => {
      const item = list.children[index];
      item.open = true;
      item.querySelector("summary").focus();
    };
    count.textContent = `${matches.length} dari ${rows.length} soal ditampilkan.`;
    list.replaceChildren(...(matches.length ? matches.map((row, index) => reviewQuestion(row, [
      index > 0 && button(`← Soal ${matches[index - 1].number} sebelumnya dalam filter`,
        () => open(index - 1), "button small"),
      index + 1 < matches.length && button(`Soal ${matches[index + 1].number} berikutnya dalam filter →`,
        () => open(index + 1), "button small"),
    ], guide)) : [h("p", {}, "Tidak ada soal yang cocok dengan filter.")]));
  }
  function updateTopics(selected = "") {
    const topics = subtestFilter.value
      ? [...subtests[subtestFilter.value].topics.keys()]
      : [...new Set(rows.map(row => row.question.topic))];
    topicFilter.replaceChildren(h("option", { value: "" }, "Semua submateri"),
      ...topics.map(topic => h("option", { value: topic }, topic)));
    topicFilter.value = topics.includes(selected) ? selected : "";
  }
  function showReview(id, topic = "", answer = "") {
    subtestFilter.value = id;
    updateTopics(topic);
    answerFilter.value = answer;
    markedFilter.checked = false;
    update();
    focusSection("#review-title");
  }

  subtestFilter.addEventListener("change", () => { updateTopics(topicFilter.value); update(); });
  for (const filter of [topicFilter, answerFilter, markedFilter]) filter.addEventListener("change", update);
  updateTopics();

  function trainingGoal() {
    const closest = Object.entries(result.subtests).filter(([, sub]) => !sub.met)
      .sort((a, b) => b[1].margin - a[1].margin)[0];
    if (closest) {
      const [id, sub] = closest;
      const stats = subtests[id];
      const filter = stats.incorrect ? "incorrect" : stats.weighted && stats.weights.slice(0, 4).some(Boolean) ? "weighted" : "blank";
      const label = { incorrect: "jawaban salah", weighted: "jawaban berbobot 1–4", blank: "soal kosong" }[filter];
      return h("div", { class: "notice training-goal" },
        h("div", {}, h("strong", {}, "Target berikutnya"),
          h("p", {}, `Tambah setidaknya ${-sub.margin} poin di ${id} untuk mencapai ambang ${sub.threshold}.`)),
        button(`Ulas ${label} ${id}`, () => showReview(id, "", filter), "button"));
    }
    const best = past.reduce((value, item) => Math.max(value, item.result.total), result.total);
    return h("div", { class: "notice training-goal" },
      h("div", {}, h("strong", {}, "Target berikutnya"),
        h("p", {}, best === result.max
          ? "Rekor di perangkat ini sudah mencapai skor penuh. Coba pertahankan hasilnya saat berlatih lagi."
          : `Rekor untuk versi ini adalah ${best} poin. Target latihan berikutnya adalah ${Math.min(best + 5, result.max)} poin.`)));
  }

  const scoreTable = h("table", { class: "score-table" },
    h("caption", { class: "sr-only" }, "Skor dan ambang batas per subtes"),
    h("thead", {}, h("tr", {}, ["Subtes", "Skor", "Ambang", "Selisih", "Status"].map((name) => h("th", { scope: "col" }, name)))),
    h("tbody", {}, Object.entries(result.subtests).map(([id, values]) =>
      h("tr", {}, h("th", { scope: "row" }, id),
        h("td", {}, `${values.points}/${values.max}`),
        h("td", {}, values.threshold), h("td", {}, signed(values.margin)),
        h("td", { class: values.met ? "pass" : "fail" }, values.met ? "Memenuhi" : "Belum memenuhi")))));
  setContent(h("div", { class: "narrow result" },
    heading(`Hasil ${pack.entry.title}`, `${formatDate(record.finishedAt)} · ${durationLabel(record)} · ${record.finishReason === "expired" ? "Waktu habis" : "Diselesaikan peserta"}`),
    h("section", { class: "panel" },
      h("p", { class: "total" }, result.total, h("small", {}, ` / ${result.max}`)),
      h("p", { class: result.met ? "pass decision" : "fail decision" }, status),
      scoreTable,
      earlier && h("p", { class: "notice result-comparison" },
        `Perubahan dari percobaan selesai ${formatDate(earlier.finishedAt)} · Total ${signed(result.total - earlier.result.total)} poin`,
        Object.entries(result.subtests).map(([id, values]) =>
          earlier.result.subtests[id] && ` · ${id} ${signed(values.points - earlier.result.subtests[id].points)}`)),
      trainingGoal(),
      h("div", { class: "actions result-actions" },
        link("Ulangi paket", `#paket/${pack.entry.id}`, "button primary"),
        link("Buka riwayat", "#riwayat", "button"))),
    ranking,
    h("section", { class: "panel", "aria-labelledby": "topics-title" },
      h("h2", { id: "topics-title" }, "Ringkasan per submateri"),
      h("p", { class: "muted" }, "Pilih submateri untuk membuka soal terkait. Perhatikan jumlah soal saat menafsirkan hasil latihan."),
      Object.entries(subtests).map(([id, summary]) => h("details", { class: "topic-group" },
        h("summary", {}, h("strong", {}, id), h("span", {}, describeSubtest(summary))),
        h("div", { class: "topic-body" },
          button(`Buka pembahasan ${id}`, () => showReview(id), "button small"),
          h("ul", { class: "topic-list" }, [...summary.topics].map(([topic, aggregate]) =>
            h("li", {},
              button(topic, () => showReview(id, topic), "button quiet small"),
              h("span", {}, `${aggregate.answered}/${aggregate.count} dikerjakan · ${aggregate.points}/${aggregate.max} poin`))))))),
      h("div", { class: "actions all-subtests" }, Object.keys(subtests).map(id =>
        button(`Ulas ${id}`, () => showReview(id), "button small")))),
    h("section", { class: "panel", "aria-labelledby": "review-title" },
      reviewTitle,
      h("p", { class: "muted" }, "Buka nomor untuk melihat cara menalar, tips, dan materi prasyarat. Bobot TKP disusun untuk latihan."),
      h("div", { class: "filters" },
        h("label", {}, "Subtes", subtestFilter),
        h("label", {}, "Submateri", topicFilter),
        h("label", {}, "Status jawaban", answerFilter),
        h("label", { class: "checkbox-filter" }, markedFilter, "Ditandai")),
      count, list)));
  update();
}

function reviewQuestion({ question, number, answer, points, weighted, marked }, navigation, guide) {
  const picked = question.options.findIndex((option) => option.id === answer);
  const key = question.options.findIndex((option) => option.id === question.correctId);
  const response = picked < 0 ? "Kosong" : `Pilihan ${letter(picked)}`;
  const details = h("details", { class: "review-item", "data-number": number },
    h("summary", {}, h("strong", {}, `${number}. ${question.subtest}`),
      h("span", {}, question.topic), h("span", { class: "review-points" }, `${points} poin`)));
  details.addEventListener("toggle", () => {
    if (!details.open || details.childElementCount > 1) return;
    const comparison = weighted && h("div", { class: "review-comparison" },
      h("h3", {}, "Bandingkan tindakan berbobot 5 dan 4"),
      [5, 4].map(weight => {
        const i = question.options.findIndex(option => question.weights[option.id] === weight);
        const option = question.options[i];
        return h("div", {}, h("strong", {}, `${letter(i)} · Bobot ${weight} · ${option.text}`), h("p", {}, option.reason));
      }));
    details.append(h("div", { class: "review-body" },
      h("p", { class: "stem" }, question.stem),
      question.asset && figure(question.asset, question.topic === "Penalaran matriks" ? "matrix" : "strip"),
      h("p", { class: "notice" }, `Jawaban Anda · ${response}${weighted ? "" : ` · Kunci ${letter(key)}`} · ${points} poin${marked ? " · Ditandai" : ""}`),
      h("h3", {}, "Cara menalar"), h("p", {}, question.explanation),
      studyNote(question, guide),
      comparison,
      h("ol", { class: "review-options", type: "A" }, question.options.map((option, position) =>
        h("li", {},
          h("strong", {}, `${letter(position)}. ${option.text}`),
          weighted && h("span", { class: "weight" }, `Bobot ${question.weights[option.id]}`),
          option.asset && h("p", {}, button(assetImage(option.asset, "option-image"), () => zoom(option.asset),
            "button", { "aria-label": `Perbesar pilihan ${letter(position)}. ${option.asset.alt}` })),
          h("p", {}, option.reason)))),
      question.sources?.length && h("div", {}, h("h3", {}, "Rujukan"), sourceLinks(question.sources)),
      h("div", { class: "actions" }, navigation)));
  });
  return details;
}

function exportRecord(id, raw) {
  const url = URL.createObjectURL(new Blob([raw], { type: "application/json" }));
  const download = h("a", { href: url, download: `cat-skd-${id}.json` });
  download.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function historyPage() {
  const { records, corrupt } = savedRecords();
  const restore = (key, raw, id) => dialog("Keluarkan catatan dari riwayat?", h("p", {},
    "Unduh salinannya bila perlu. Tindakan ini menghapus satu catatan yang dipilih dari browser ini.",
    config.catalog.online && " Skor yang dibagikan tetap tampil sampai Anda menariknya dari menu Peringkat atau masa tayangnya habis."), [
    button("Batal", closeDialog),
    button("Unduh salinan", () => exportRecord(id, raw)),
    button("Keluarkan catatan", async () => {
      closeDialog();
      try {
        await store.removeSaved(key, raw);
        historyPage();
      } catch (error) {
        showNotice(storageError(error), true);
      }
    }, "button danger"),
  ]);
  setContent(h("div", { class: "narrow" },
    heading("Riwayat latihan", "Percobaan tersimpan di profil browser dan alamat situs ini."),
    h("section", { class: "panel" },
      records.length ? h("ul", { class: "history-list" }, records.map((record) => {
        const title = config.catalog.packages.find((entry) => entry.id === record.packageId)?.title ?? record.packageId;
        const available = currentReleaseFor(record);
        const finished = record.status === "finished";
        const key = storagePrefix + record.id;
        const raw = localStorage.getItem(key);
        return h("li", {},
          h("div", {}, h("strong", {}, title), h("p", { class: "muted" }, formatDate(record.startedAt), " · ",
            finished ? `${durationLabel(record)} · ${record.result.total}/${record.result.max}`
              : !available ? "Sesi tidak dapat dilanjutkan" : remaining(record) ? "Sesi berjalan" : "Waktu habis · buka untuk menyelesaikan"),
            !available && h("p", { class: "muted" }, "Bank soal percobaan ini sudah tidak tersedia."),
            finished && h("p", { class: "muted" }, Object.entries(record.result.subtests)
              .map(([subtest, values]) => `${subtest} ${values.points}/${values.max}`).join(" · "))),
          h("div", { class: "actions" },
            available && link(finished ? "Buka hasil" : remaining(record) ? "Lanjutkan" : "Buka sesi", `#percobaan/${record.id}`, "button"),
            available && config.catalog.online && record.rankedAttempt && finished &&
              link("Peringkat", `#peringkat/${record.packageId}`, "button"),
            button("Opsi catatan", () => restore(key, raw, record.id), "button quiet",
              { "aria-label": `Opsi catatan ${title}, ${formatDate(record.startedAt)}` })));
      })) : h("p", {}, "Belum ada percobaan tersimpan."),
      corrupt.length > 0 && h("section", { class: "recovery" }, h("h2", {}, "Catatan tidak terbaca"),
        h("p", {}, "Anda dapat mengunduh cadangan atau mengeluarkan catatan rusak dari riwayat."),
        h("ul", { class: "history-list" }, corrupt.map(({ key, raw }, index) =>
          h("li", {}, h("span", {}, `Catatan rusak ${index + 1}`),
            button("Opsi catatan", () => restore(key, raw, `rusak-${index + 1}`), "button small"))))),
      link("Kembali ke katalog", "#katalog", "button primary"))));
}

async function renderRoute() {
  const current = ++routeRevision;
  closeDialog();
  closePage?.();
  closePage = undefined;
  exam = null;
  window.scrollTo(0, 0);
  const [route, id] = location.hash.slice(1).split("/");
  try {
    if (route === "paket") {
      const entry = config.catalog.packages.find((item) => item.id === id);
      if (entry?.status !== "active") throw new Error("Paket belum tersedia.");
      if (entry.access === "plus") throw new Error("Akses Plus belum dibuka.");
      const pack = await loadVersion(id, entry.current);
      if (current === routeRevision) instructions(pack);
    } else if (route === "percobaan") {
      const record = store.read(id);
      if (!currentReleaseFor(record)) {
        setContent(h("div", { class: "narrow panel" },
          heading("Bank soal sudah diperbarui", "Buka Riwayat untuk melihat catatan percobaan ini atau mengunduh salinannya."),
          h("div", { class: "actions" },
            link("Buka riwayat", "#riwayat", "button"),
            link("Lihat paket", "#katalog", "button primary"))));
        return;
      }
      const pack = await loadVersion(record.packageId, record.packageVersion);
      verifySession(record, pack);
      const resolved = record.status === "finished" ? record : (await store.update(id, pack)).record;
      if (current !== routeRevision) return;
      if (resolved.status === "finished") resultPage(pack, resolved);
      else {
        exam = { pack, record: resolved };
        renderExam("question");
        if (resolved.rankedAttempt && config.catalog.online && resolved.revision) void syncScore(exam);
        tick();
      }
    } else if (route === "riwayat") historyPage();
    else if (["akun", "peringkat"].includes(route) && config.catalog.online === true) {
      const entry = config.catalog.packages.find(item => item.id === id && item.status === "active" && item.access === "free");
      const { page, close } = route === "akun" ? accountPage(entry) : rankingPage(config.catalog, id);
      closePage = close;
      setContent(page);
    }
    else home();
  } catch (error) {
    if (current === routeRevision) setContent(h("div", { class: "narrow panel" },
      heading("Halaman tidak dapat dibuka", error.message),
      h("div", { class: "actions" }, link("Kembali ke beranda", "#beranda", "button"),
        link("Buka riwayat", "#riwayat", "button"))));
  }
}

try {
  config = await setup();
  store = sessionStore({ packages: config.catalog.packages });
  await store.purgeRetiredHistory();
  document.querySelector("#account-link").hidden = config.catalog.online !== true;
  document.querySelector("#ranking-link").hidden = config.catalog.online !== true;
  window.addEventListener("online", () => {
    if (exam?.record.rankedAttempt && config.catalog.online) void syncScore(exam);
  });
  window.addEventListener("hashchange", renderRoute);
  window.addEventListener("pageshow", () => sync());
  window.addEventListener("focus", () => sync());
  window.addEventListener("storage", async (event) => {
    if (event.newValue !== null && event.key?.startsWith(storagePrefix)) await store.purgeRetiredHistory(event.key);
    if (exam && (event.key === storagePrefix + exam.record.id || event.key === null)) sync(true);
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) sync(); });
  setInterval(tick, 250);
  await renderRoute();
} catch (error) {
  setContent(h("div", { class: "narrow panel" }, heading("Simulasi tidak dapat dimuat", error.message),
    h("p", {}, "Pastikan server Python aktif dan browser mengizinkan penyimpanan lokal."),
    button("Muat ulang", () => location.reload())));
}
