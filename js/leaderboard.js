import { loadAuth } from "./account.js";
import { h, heading, link, button, formatDate } from "./view.js";

function path(pack) {
  return "#peringkat/" + pack.entry.id + "/" + pack.version;
}

async function request(user, pack, action = "", body) {
  if (!user) throw new Error("Masuk dengan Google di halaman Akun untuk memakai peringkat.");
  const query = new URLSearchParams({ package: pack.entry.id, version: pack.version });
  const url = "/api/leaderboard" + (action ? "/" + action : "") + "?" + query;
  const send = async refresh => fetch(url, {
    method: action ? "POST" : "GET",
    signal: AbortSignal.timeout(12000),
    redirect: "error",
    headers: { Authorization: "Bearer " + await user.getIdToken(refresh), "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  let response = await send(false);
  if (response.status === 401) response = await send(true);
  if (response.status === 429) throw new Error("Terlalu banyak permintaan. Coba lagi dalam satu menit.");
  if (response.status === 423) throw new Error("Publikasi skor dijeda. Anda tetap bisa berlatih tanpa memilih peringkat.");
  if (response.status === 403) throw new Error("Akses akun ini dibatasi.");
  if (response.status === 409) throw new Error("Data berubah. Muat ulang peringkat dan periksa kembali pilihan Anda.");
  if (response.status === 404 && action === "finish") {
    throw new Error("Sesi daring tidak ditemukan. Gunakan akun saat memulai latihan atau periksa masa berlaku sesi.");
  }
  if ([401, 404].includes(response.status)) throw new Error("Periksa login Anda di halaman Akun, lalu coba lagi.");
  if (!response.ok) throw new Error("Server belum dapat memproses permintaan. Coba lagi.");
  return response.json();
}

function errorText(error) {
  return error instanceof TypeError || error instanceof DOMException || error.code
    ? "Layanan peringkat belum dapat dihubungi. Periksa koneksi dan coba lagi." : error.message;
}

async function currentUser() {
  const { auth } = await loadAuth();
  await auth.authStateReady();
  return auth.currentUser;
}

export async function startRanked(pack) {
  try {
    const user = await currentUser();
    const startedAt = Date.now();
    const { attempt } = await request(user, pack, "start");
    return { attempt, startedAt };
  } catch (error) {
    throw new Error(errorText(error));
  }
}

function submission(record) {
  return { attempt: record.rankedAttempt, answers: record.answers, revision: record.revision };
}

export async function saveProgress(pack, record) {
  const data = await request(await currentUser(), pack, "save", submission(record));
  return data.saved;
}

function rankingTable(data) {
  if (!data.participants) return h("p", { class: "notice" }, "Belum ada skor yang dibagikan pada versi ini.");
  const list = h("tbody");
  let last = 0;
  for (const row of data.rows) {
    if (row.ordinal > last + 1) {
      list.append(h("tr", {}, h("td", { colspan: 3, class: "muted" }, "Posisi di sekitar Anda")));
    }
    list.append(h("tr", { class: row.mine ? "rank-mine" : "" },
      h("td", {}, h("span", { class: "rank-number" }, row.position)),
      h("td", {}, row.label, row.mine ? h("small", {}, "Anda") : null),
      h("td", {}, row.points)));
    last = row.ordinal;
  }
  return h("table", { class: "score-table rank-table" },
    h("caption", {}, "10 teratas dan posisi Anda · Skor sama berbagi peringkat." +
      (data.participants > data.rows.length ? " Sebagian peserta dengan skor seri mungkin tidak ditampilkan." : "")),
    h("thead", {}, h("tr", {}, ["Posisi", "Peserta", "Skor"].map(label => h("th", { scope: "col" }, label)))),
    list);
}

function askToShare(data, action, points, submit) {
  const renaming = action === "rename";
  const modal = h("dialog", { class: "rank-dialog", "aria-labelledby": "rank-dialog-title" });
  const preview = h("strong");
  function option(value, title, label) {
    const input = h("input", { type: "radio", name: "identity", value });
    const keepName = renaming && data.publication?.named && data.name;
    input.checked = value === (keepName ? "account" : "anonymous");
    input.onchange = () => { preview.textContent = label; };
    if (input.checked) preview.textContent = label;
    return h("label", {}, input, h("span", {}, h("strong", {}, title), h("small", {}, label)));
  }
  const confirm = button(renaming ? "Simpan tampilan" : "Tampilkan skor", () => {
    const mode = modal.querySelector("input:checked").value;
    modal.close();
    submit({ mode, name: mode === "account" ? data.name : undefined });
  }, "button primary");
  modal.append(
    h("h2", { id: "rank-dialog-title" }, renaming ? "Ubah nama tampilan?" : "Tampilkan skor di peringkat?"),
    h("p", {}, "Peserta yang masuk dapat melihat nama tampilan, paket, posisi dan skor total. Anda dapat menarik skor kapan saja. Peserta lain mungkin sudah menyimpan tangkapan layar."),
    h("fieldset", {}, h("legend", {}, "Nama yang terlihat"),
      option("anonymous", "Anonim", data.alias),
      data.name ? option("account", "Nama akun Google", data.name) :
        h("p", { class: "muted" }, "Nama akun belum tersedia untuk ditampilkan.")),
    h("div", { class: "rank-banner" }, preview, h("b", {}, points + " poin")),
    h("p", { class: "muted" }, "Akun tetap terhubung secara internal. Email, foto, jawaban dan rincian subtes tetap pribadi. ",
      renaming ? "Skor dan masa tayang tetap." : "Skor tampil selama 90 hari."),
    h("div", { class: "actions dialog-actions" }, button("Batal", () => modal.close()), confirm));
  modal.onclose = () => modal.remove();
  document.body.append(modal);
  modal.showModal();
  return modal;
}

export function rankingPanel(pack, record) {
  const panel = h("section", { class: "panel ranking" });
  const content = h("div", {}, "Memuat peringkat…");
  const feedback = h("p", { role: "status", class: "rank-feedback" });
  const title = h("h2", {}, record ? "Peringkat latihan" : pack.entry.title + " · Versi " + pack.version);
  const header = h("div", { class: "ranking-header" }, title);
  panel.append(header, feedback, content);
  let modal;
  let unsubscribe;
  let disposed = false;
  let revision = 0;

  function showError(error, retry) {
    feedback.textContent = errorText(error);
    content.replaceChildren(h("div", { class: "actions" },
      button("Muat ulang peringkat", retry), link("Akun", "#akun", "button quiet")));
  }

  async function refresh(user, message = "") {
    const current = ++revision;
    modal?.close();
    header.replaceChildren(title);
    feedback.textContent = message;
    if (!user) {
      content.replaceChildren(h("p", {}, "Masuk untuk melihat posisi peserta yang berbagi skor."),
        link("Masuk dengan Google", "#akun", "button primary"));
      return;
    }
    content.textContent = "Memuat peringkat…";
    const active = () => !disposed && revision === current;
    const retry = () => refresh(user);
    try {
      let result;
      if (record) result = await request(user, pack, "finish", submission(record));
      if (!active()) return;
      const data = await request(user, pack);
      if (!active()) return;

      async function change(action, fields = {}) {
        if (!active()) return;
        content.querySelectorAll("button").forEach(control => { control.disabled = true; });
        feedback.textContent = "Menunggu konfirmasi server…";
        try {
          await request(user, pack, action, { revision: data.revision, ...fields });
          if (active()) await refresh(user, action === "withdraw" ? "Skor ditarik. Riwayat pribadi tetap tersedia." : "Peringkat diperbarui.");
        } catch (error) {
          if (active()) showError(error, retry);
        }
      }

      const publication = data.publication;
      const mine = data.rows.find(row => row.mine);
      const controls = h("div", { class: "actions" });
      content.replaceChildren();
      if (data.paused) content.append(h("p", { class: "notice" },
        "Publikasi skor baru dijeda. Anda tetap bisa menarik skor yang sudah dibagikan."));
      if (mine) {
        content.append(h("div", { class: "rank-banner" },
          h("div", {}, h("small", {}, "Posisi Anda dari " + data.participants + " peserta"),
            h("strong", {}, "#" + mine.position + " · " + mine.label)),
          h("b", {}, mine.points + " poin")),
          h("p", { class: "muted" }, "Tampil hingga " + formatDate(publication.expires) + "."));
      } else {
        content.append(h("p", {}, record ? "Skor Anda masih pribadi." : data.participants + " peserta berbagi skor."));
      }
      if (record) {
        if (result.points === null) {
          content.append(h("p", {}, "Sebelum waktu habis, server belum menerima jawaban. Hasil ini hanya tersedia di perangkat."));
        } else {
          if (result.points !== record.result.total) {
            content.append(h("p", { class: "notice" }, "Skor terakhir yang diterima server sebelum tenggat adalah " +
              result.points + ". Peringkat memakai skor tersebut."));
          }
          if (publication && result.points <= publication.points) {
            content.append(h("p", {}, "Skor yang dibagikan sudah sama atau lebih tinggi dari hasil ini."));
          } else if (!data.paused) {
            controls.append(button(publication ? "Perbarui skor" : "Ikut peringkat", () => {
              modal = askToShare(data, "share", result.points, fields =>
                change("share", { ...fields, expectedPoints: result.points, attempt: record.rankedAttempt }));
            }, "button primary"));
          }
        }
      }
      if (mine) {
        controls.append(button("Ubah tampilan", () => {
          modal = askToShare(data, "rename", mine.points, fields => change("rename", fields));
        }), button("Tarik nilai", () => change("withdraw"), "button quiet"));
      }
      if (record) controls.append(link("Lihat peringkat", path(pack), "button"));
      else header.append(button("Segarkan", retry, "button quiet small"));
      if (controls.childElementCount) content.append(controls);
      if (!record || mine) content.append(rankingTable(data));
    } catch (error) {
      if (active()) showError(error, retry);
    }
  }

  async function mount() {
    try {
      const { auth, firebase } = await loadAuth();
      if (!disposed) unsubscribe = firebase.onAuthStateChanged(auth, user => refresh(user));
    } catch (error) {
      if (!disposed) showError(error, mount);
    }
  }
  void mount();
  return { panel, close() { disposed = true; unsubscribe?.(); modal?.close(); } };
}

export function rankingPage(catalog, id, version) {
  const entries = catalog.packages.filter(entry => entry.status === "active" && entry.access === "free");
  const boards = entries.map(entry => ({ entry, version: entry.current }));
  const older = entries.flatMap(entry => Object.keys(entry.versions).filter(v => v !== entry.current)
    .map(v => ({ entry, version: v })));
  const selected = [...boards, ...older].find(board => board.entry.id === id && board.version === version) ?? boards[0];
  if (!selected) return { page: heading("Peringkat latihan", "Belum ada paket yang tersedia.") };
  const boardLink = board => link(board.entry.title + " · " + board.version, path(board),
    board === selected ? "button primary" : "button");
  const { panel, close } = rankingPanel(selected);
  const page = h("div", { class: "narrow" },
    heading("Peringkat latihan", "Satu skor terbaik yang dibagikan per akun dan versi paket. Posisi ini hanya berlaku di simulasi ini."),
    h("div", { class: "actions rank-links" },
      boards.map(boardLink),
      link("Mulai latihan", "#paket/" + selected.entry.id, "button")),
    older.length > 0 && h("details", { class: "rank-links", open: older.includes(selected) },
      h("summary", {}, "Kelola skor versi lama"), h("div", { class: "actions" }, older.map(boardLink))),
    panel);
  return { page, close };
}
