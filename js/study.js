import { readJSON } from "./config.js";
import { h } from "./view.js";

// Versi tanpa panduan khusus tetap dapat dipelajari lewat submaterinya.
const topics = {
  "Nasionalisme": {
    tip: "Kenali kelompok yang terdampak. Uji apakah keputusan tetap adil jika posisi kelompok ditukar.",
    basics: "Kepentingan bersama, kesetaraan warga, dan persatuan dalam keberagaman.",
  },
  "Integritas": {
    tip: "Cari kepentingan pribadi yang dapat memengaruhi keputusan. Periksa siapa yang dapat menelusuri keputusan itu.",
    basics: "Kejujuran, konflik kepentingan, dan pertanggungjawaban tindakan.",
  },
  "Bela negara": {
    tip: "Identifikasi ancaman dan peran tokoh. Bandingkan dampak tiap tindakan terhadap keselamatan bersama.",
    basics: "Tanggung jawab warga, kewenangan, dan pencegahan risiko.",
  },
  "Empat konsensus kebangsaan": {
    tip: "Tentukan apakah kasus menyoroti nilai dasar, aturan konstitusi, bentuk negara, atau keberagaman. Cocokkan dengan bukti dalam soal.",
    basics: "Peran Pancasila, UUD 1945, NKRI, dan Bhinneka Tunggal Ika.",
  },
  "Bahasa Indonesia": {
    tip: "Ringkas inti pesan. Saat membandingkan pilihan, cek apakah pelaku, tindakan, dan batas makna masih sama.",
    basics: "Gagasan utama, hubungan antarkalimat, dan ketepatan pilihan kata.",
  },
  "Silogisme": {
    tip: "Tandai kata semua, sebagian, dan tidak. Coba cari satu contoh yang memenuhi premis tetapi menggugurkan simpulan.",
    basics: "Hubungan himpunan, implikasi, dan perbedaan antara mungkin dan pasti.",
  },
  "Penalaran induktif": {
    tip: "Bandingkan contoh yang mendukung dugaan dengan pengecualiannya. Batasi simpulan pada informasi yang tersedia.",
    basics: "Pengenalan pola, kekuatan bukti, dan batas generalisasi.",
  },
  "Analitis": {
    tip: "Buat tabel kecil. Isi posisi yang pasti, lalu uji kemungkinan yang tersisa terhadap semua syarat.",
    basics: "Urutan, pengelompokan, dan hubungan antarsyarat.",
  },
  "Berhitung": {
    tip: "Taksir besar hasil terlebih dahulu. Sederhanakan faktor yang sama sebelum mengalikan bilangan besar.",
    basics: "Urutan operasi, tanda bilangan, pecahan, dan persen.",
  },
  "Deret angka": {
    tip: "Catat selisih antarsuku. Jika perubahan bergantian, cek posisi ganjil dan genap secara terpisah. Uji pola pada seluruh suku.",
    basics: "Urutan suku, selisih, rasio, dan pola operasi berulang.",
  },
  "Perbandingan kuantitatif": {
    tip: "Samakan satuan dan sederhanakan kedua sisi. Jika ada variabel, coba dua nilai yang memenuhi syarat untuk menguji arah perbandingan.",
    basics: "Rasio, kesetaraan bentuk bilangan, dan pertidaksamaan.",
  },
  "Soal cerita": {
    tip: "Tulis besaran yang ditanya beserta satuannya. Susun hubungan antarbesaran sebelum memasukkan angka.",
    basics: "Konversi satuan, perbandingan, dan persamaan sederhana.",
  },
  "Serial": {
    tip: "Ikuti satu ciri gambar dari bingkai ke bingkai. Gunakan ciri kedua untuk membedakan opsi yang masih cocok.",
    basics: "Pergeseran, rotasi, dan siklus perubahan bentuk atau arsiran.",
  },
  "Analogi gambar": {
    tip: "Uraikan perubahan pada pasangan contoh, lalu terapkan dalam urutan yang sama pada gambar sasaran.",
    basics: "Rotasi, pencerminan, dan hubungan posisi antarobjek.",
  },
  "Penalaran matriks": {
    tip: "Cari aturan pada baris atau kolom yang lengkap. Periksa pada bagian lengkap lainnya sebelum mengisi ruang kosong.",
    basics: "Pola dua arah serta perubahan jumlah, letak, dan bentuk unsur.",
  },
  "Pelayanan publik": {
    tip: "Kenali kebutuhan warga dan hambatan utamanya. Bandingkan tindakan dari sisi kemudahan akses dan kepastian tindak lanjut.",
    basics: "Kesetaraan layanan, komunikasi yang jelas, dan penanganan keluhan.",
  },
  "Jejaring kerja": {
    tip: "Petakan siapa memerlukan informasi apa. Cek apakah pembagian tugas dan cara mengonfirmasi hasil sudah jelas.",
    basics: "Koordinasi lintas tim, pembagian peran, dan tanggung jawab bersama.",
  },
  "Sosial budaya": {
    tip: "Pisahkan kebutuhan yang dinyatakan orang dalam kasus dari dugaan tentang kelompoknya. Uji siapa yang masih kesulitan berpartisipasi.",
    basics: "Empati, komunikasi lintas budaya, dan pengenalan prasangka.",
  },
  "Adaptasi terhadap perkembangan teknologi informasi dan komunikasi": {
    tip: "Tentukan masalah yang ingin diselesaikan dengan teknologi. Periksa siapa yang dapat mengakses data dan apa yang terjadi saat sistem terganggu.",
    basics: "Literasi digital, hak akses, dan kesinambungan layanan.",
  },
  "Profesionalisme": {
    tip: "Urutkan pekerjaan menurut risiko dan tenggat. Bandingkan cara menjaga mutu serta memberi kabar kepada pihak terdampak.",
    basics: "Prioritas kerja, batas kewenangan, dan akuntabilitas.",
  },
  "Anti radikalisme": {
    tip: "Pisahkan tindakan yang teramati dari kabar yang belum terverifikasi. Nilai kesesuaian respons dengan tingkat risiko.",
    basics: "Toleransi, verifikasi informasi, dan pencegahan diskriminasi.",
  },
};

export async function loadStudyGuide(pack) {
  const path = pack.entry.versions[pack.version].studyGuide;
  if (!path) return {};
  try {
    const guide = await readJSON(path);
    if (guide.packageId !== pack.entry.id || guide.version !== pack.version || !guide.items) {
      throw new Error("Panduan belajar tidak sesuai dengan versi paket.");
    }
    return guide.items;
  } catch (error) {
    console.warn("Menggunakan panduan submateri.", error);
    return {};
  }
}

export function studyNote(question, guide) {
  const note = h("dl", { class: "study-note", hidden: true });
  guide.then(items => {
    const item = items[question.id];
    const specific = typeof item?.tip === "string" && item.tip.trim() &&
      typeof item.basics === "string" && item.basics.trim();
    const content = specific ? item : topics[question.topic];
    if (!content) return;
    note.append(
      h("div", {}, h("dt", {}, specific ? "Tips cepat" : "Tips submateri"), h("dd", {}, content.tip)),
      h("div", {}, h("dt", {}, "Materi prasyarat"), h("dd", {}, content.basics)),
    );
    note.hidden = false;
  });
  return note;
}
