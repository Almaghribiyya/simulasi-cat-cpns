export async function readJSON(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error(`Gagal memuat ${path} (HTTP ${response.status}).`);
  return response.json();
}

export async function setup(read = readJSON) {
  const [rules, catalog] = await Promise.all([
    read("data/aturan.json"), read("data/paket.json"),
  ]);
  return { rules, catalog };
}

export async function loadPackage(config, packageId, version, read = readJSON) {
  const entry = config.catalog.packages.find((item) => item.id === packageId);
  const release = entry?.versions?.[version];
  const rule = config.rules.versions[release?.ruleVersion];
  if (!rule) throw new Error("Versi paket atau aturan ujian tidak ditemukan.");

  const files = await Promise.all(release.files.map(read));
  const questions = files.flatMap((file) => {
    if (file.packageId !== packageId || file.version !== version || !Array.isArray(file.questions)) {
      throw new Error("Identitas berkas soal tidak sesuai dengan versi paket.");
    }
    return file.questions;
  });
  const ids = new Set(questions.map((question) => question.id));
  if (ids.size !== rule.questionCount || questions.length !== rule.questionCount ||
      Object.entries(rule.subtests).some(([id, subtest]) =>
        questions.filter((question) => question.subtest === id).length !== subtest.count)) {
    throw new Error("Jumlah atau ID soal pada berkas paket tidak sesuai dengan aturan.");
  }
  return { entry, version, rule, ruleVersion: release.ruleVersion, questions };
}
