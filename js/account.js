import { button, h, heading, link } from "./view.js";

let authReady;

export function loadAuth() {
  authReady ??= (async () => {
    const response = await fetch("/api/auth/config");
    if (!response.ok) throw new Error("Konfigurasi login belum dapat dimuat.");
    const config = await response.json();
    const [{ initializeApp }, firebase] = await Promise.all([
      import("https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js"),
      import("https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js"),
    ]);
    return { auth: firebase.getAuth(initializeApp(config)), firebase };
  })().catch((error) => {
    authReady = undefined;
    throw error;
  });
  return authReady;
}

async function syncAccount(user, signal) {
  const request = async (path, method, refreshed = false) => fetch(path, {
    method, signal, redirect: "error",
    headers: { Authorization: `Bearer ${await user.getIdToken(refreshed)}` },
  });
  let result = await request("/api/me", "GET");
  if (result.status === 401) result = await request("/api/me", "GET", true);
  if (result.status === 404 && (await result.json()).error === "ACCOUNT_NOT_FOUND") {
    result = await request("/api/account/session", "POST");
  }
  if (result.status === 403) throw new Error("Akses akun ini dibatasi.");
  if (result.status === 429) throw new Error("Terlalu banyak permintaan. Tunggu satu menit, lalu coba lagi.");
  if (result.status === 503) throw new Error("Layanan verifikasi akun sedang tidak tersedia. Coba lagi sebentar.");
  if (!result.ok) throw new Error("Akun belum dapat diverifikasi. Coba lagi.");
}

function signInError(error) {
  switch (error.code) {
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request": return "Login Google dibatalkan.";
    case "auth/popup-blocked": return "Browser memblokir pop-up. Izinkan pop-up untuk situs ini, lalu coba lagi.";
    case "auth/unauthorized-domain": return "Hostname situs ini belum diizinkan di Firebase Authentication.";
    case "auth/operation-not-allowed": return "Provider Google belum diaktifkan di Firebase Authentication.";
    default: return "Login Google belum berhasil. Periksa koneksi, lalu coba lagi.";
  }
}

export function accountPage(entry) {
  const status = h("p", { role: "status" }, "Memuat layanan akun…");
  const actions = h("div", { class: "actions" });
  const page = h("div", { class: "narrow" },
    link("← Kembali ke beranda", "#beranda", "back"), heading("Akun", "Login Google"),
    h("section", { class: "panel account-panel" }, status, actions,
      h("p", { class: "muted" }, "Paket 01 bisa dicoba tanpa login. Riwayat tersimpan di browser ini. Kelola skor yang dibagikan di halaman ",
        link("Peringkat", "#peringkat"), ".")));
  let disposed = false;
  let unsubscribe;
  let pending;

  function show(message, ...buttons) {
    if (disposed) return;
    status.textContent = message;
    actions.replaceChildren(...buttons);
  }

  async function start() {
    show("Memuat layanan akun…");
    try {
      const { auth, firebase } = await loadAuth();
      if (disposed) return;
      const signIn = button("Masuk dengan Google", async () => {
        signIn.disabled = true;
        status.textContent = "Menunggu pilihan akun Google…";
        try {
          await firebase.signInWithPopup(auth, new firebase.GoogleAuthProvider());
        } catch (error) {
          if (!auth.currentUser) show(signInError(error), signIn);
        } finally {
          signIn.disabled = false;
        }
      }, "button primary");
      const signOut = button("Keluar", async () => {
        signOut.disabled = true;
        try {
          await firebase.signOut(auth);
        } catch {
          show("Akun belum dapat dikeluarkan. Coba lagi.", signOut);
        } finally {
          signOut.disabled = false;
        }
      });

      async function update(user) {
        pending?.abort();
        if (disposed) return;
        if (!user) {
          show("Masuk dengan akun Google Anda.", signIn);
          return;
        }
        const controller = new AbortController();
        pending = controller;
        show("Memverifikasi akun…", signOut);
        try {
          await syncAccount(user, controller.signal);
          if (!controller.signal.aborted) show(`Masuk sebagai ${user.email || user.displayName || "pengguna Google"}.`,
            entry ? link("Kembali ke " + entry.title, "#paket/" + entry.id, "button primary")
              : link("Pilih paket", "#katalog", "button primary"),
            link("Lihat peringkat", "#peringkat", "button"), signOut);
        } catch (error) {
          if (!controller.signal.aborted) show(error.message,
            button("Coba lagi", () => update(auth.currentUser), "button primary"), signOut);
        }
      }
      unsubscribe = firebase.onAuthStateChanged(auth, update);
    } catch {
      show("Layanan akun belum dapat dimuat. Periksa koneksi, lalu coba lagi.", button("Coba lagi", start, "button primary"));
    }
  }

  void start();
  return { page, close() { disposed = true; unsubscribe?.(); pending?.abort(); } };
}
