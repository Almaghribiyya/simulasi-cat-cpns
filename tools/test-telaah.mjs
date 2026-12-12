import assert from "node:assert/strict";
import { test } from "node:test";
import { verifyReview } from "./telaah.mjs";

const options = ["pilihan-1", "pilihan-2", "pilihan-3", "pilihan-4", "pilihan-5"].map(id => ({ id }));
const pack = {
  entry: { id: "paket-uji" }, version: "1.0.0", ruleVersion: "aturan-uji",
  rule: { blankPoints: 0, correctPoints: 5, subtests: {
    TIU: { scoring: "keyed" }, TKP: { scoring: "weighted" },
  } },
  questions: [
    { id: "uji-tiu", subtest: "TIU", correctId: "pilihan-3", options },
    { id: "uji-tkp", subtest: "TKP", options, weights: {
      "pilihan-1": 4, "pilihan-2": 1, "pilihan-3": 2, "pilihan-4": 5, "pilihan-5": 3,
    } },
  ],
};
const review = {
  packageId: "paket-uji", version: "1.0.0", ruleVersion: "aturan-uji", digest: "sidik-uji",
  questions: {
    "uji-tiu": { points: [0, 0, 5, 0, 0], evidence: "48 ÷ 6 = 8.",
      reasons: ["6 adalah pembagi.", "7 menghasilkan 42.", "8 × 6 = 48.", "9 menghasilkan 54.", "48 adalah bilangan yang dibagi."] },
    "uji-tkp": { points: [4, 1, 2, 5, 3], evidence: "Uji prosedur cadangan yang menjaga akses dan privasi.",
      reasons: ["Menyediakan akses, tetapi melewatkan privasi.", "Meniadakan layanan.", "Menunggu pembaruan.", "Menjaga akses dan privasi.", "Meminta bantuan tanpa menyiapkan alternatif."] },
  },
};

test("catatan telaah yang lengkap cocok dengan poin per opsi", () => {
  verifyReview(pack, "sidik-uji", review);
});

test("kunci yang sah secara struktur tetapi keliru terdeteksi", () => {
  const changed = structuredClone(pack);
  changed.questions[0].correctId = "pilihan-2";
  assert.throws(() => verifyReview(changed, "sidik-uji", review), /uji-tiu\/pilihan-2 \(B\): aplikasi 5 poin, telaah 0/);
});

test("pertukaran bobot TKP 4 dan 5 terdeteksi", () => {
  const changed = structuredClone(pack);
  changed.questions[1].weights["pilihan-1"] = 5;
  changed.questions[1].weights["pilihan-4"] = 4;
  assert.throws(() => verifyReview(changed, "sidik-uji", review), /uji-tkp\/pilihan-4 \(D\): aplikasi 4 poin, telaah 5/);
});

test("bukti yang belum lengkap dan perubahan isi setelah ekspor terdeteksi", () => {
  const partial = structuredClone(review);
  partial.questions["uji-tiu"].reasons.pop();
  delete partial.questions["uji-tkp"];
  assert.throws(() => verifyReview(pack, "sidik-uji", partial), /uji-tiu: isi bukti[\s\S]+uji-tkp: isi bukti/);
  assert.throws(() => verifyReview(pack, "sidik-baru", review), /Sidik SHA-256 berbeda/);
});
