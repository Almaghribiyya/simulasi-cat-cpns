import { score } from "./score.js";

export const storagePrefix = "cat-skd-cpns:percobaan:v1:";
const uuid = /^[\da-f-]{36}$/u;

function isMap(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isResult(value) {
  return isMap(value) && Number.isSafeInteger(value.total) && Number.isSafeInteger(value.max) &&
    isMap(value.subtests) && Object.keys(value.subtests).length > 0 &&
    Object.values(value.subtests).every(result =>
      isMap(result) && Number.isSafeInteger(result.points) && Number.isSafeInteger(result.max));
}

function parseRecord(raw, id) {
  const record = JSON.parse(raw);
  if (!isMap(record) || record.id !== id || !uuid.test(id) ||
      (record.rankedAttempt !== undefined && (typeof record.rankedAttempt !== "string" || !uuid.test(record.rankedAttempt))) ||
      !["packageId", "packageVersion", "ruleVersion"].every((key) => typeof record[key] === "string") ||
      !["startedAt", "deadline", "revision", "position"].every((key) => Number.isSafeInteger(record[key])) ||
      record.deadline <= record.startedAt || record.revision < 0 || record.position < 0 ||
      !isMap(record.answers) || !isMap(record.marked) ||
      !Object.values(record.answers).every((choice) => typeof choice === "string") ||
      !Object.values(record.marked).every((mark) => mark === true) ||
      (record.status !== "active" && !(
        record.status === "finished" && Number.isSafeInteger(record.finishedAt) &&
        record.finishedAt >= record.startedAt && record.finishedAt <= record.deadline &&
        ["manual", "expired"].includes(record.finishReason) && isResult(record.result)
      ))) {
    throw new Error("Format catatan tidak valid.");
  }
  return record;
}

export function savedRecords(storage = localStorage) {
  const records = [];
  const corrupt = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (!key?.startsWith(storagePrefix)) continue;
    const raw = storage.getItem(key);
    if (raw === null) continue;
    try {
      records.push(parseRecord(raw, key.slice(storagePrefix.length)));
    } catch {
      corrupt.push({ key, raw });
    }
  }
  return { records: records.sort((a, b) => b.startedAt - a.startedAt), corrupt };
}

export function verifySession(record, pack) {
  const questionMap = new Map(pack.questions.map((entry) => [entry.id, entry]));
  if (record.packageId !== pack.entry.id || record.packageVersion !== pack.version ||
      record.ruleVersion !== pack.ruleVersion || record.historyKey !== pack.entry.historyKey ||
      record.position >= pack.questions.length ||
      record.deadline - record.startedAt !== pack.rule.durationMinutes * 60_000 ||
      Object.keys(record.marked).some((id) => !questionMap.has(id)) ||
      Object.entries(record.answers).some(([id, answer]) =>
        !questionMap.get(id)?.options.some((option) => option.id === answer))) {
    throw new Error("Catatan sesi tidak cocok dengan versi paket. Buka Riwayat untuk mengekspor catatan atau mulai percobaan lain.");
  }
  if (record.status === "finished") {
    const expected = score(pack.questions, record.answers, pack.rule);
    if (JSON.stringify(record.result) !== JSON.stringify(expected)) {
      throw new Error("Skor tersimpan tidak cocok dengan jawaban. Buka Riwayat untuk mengekspor catatan.");
    }
  }
}

export function remaining(record, now = Date.now()) {
  return Math.max(0, record.deadline - now);
}

export function sessionStore({
  storage = localStorage,
  locks = navigator.locks,
  packages = [],
  now = () => Date.now(),
  newId = () => crypto.randomUUID(),
} = {}) {
  const historyKeys = new Map(packages.filter(entry => entry.historyKey).map(entry => [entry.id, entry.historyKey]));

  function atomic(action) {
    if (!locks) throw new Error("Penyimpanan terkunci antartab memerlukan browser modern dan alamat localhost.");
    return locks.request(storagePrefix, action);
  }

  function read(id) {
    const raw = storage.getItem(storagePrefix + id);
    if (raw === null) throw new Error("Catatan percobaan tidak ditemukan.");
    const record = parseRecord(raw, id);
    if (retired(record)) throw new Error("Catatan percobaan ini sudah direset. Mulai latihan baru dari katalog.");
    return record;
  }

  function retired(record) {
    return historyKeys.has(record?.packageId) && historyKeys.get(record.packageId) !== record.historyKey;
  }

  function purgeRetiredHistory(changedKey) {
    if (!historyKeys.size) return;
    return atomic(() => {
      const keys = changedKey === undefined
        ? Array.from({ length: storage.length }, (_, index) => storage.key(index))
        : [changedKey];
      for (const key of keys) {
        if (!key?.startsWith(storagePrefix)) continue;
        const raw = storage.getItem(key);
        if (raw === null) continue;
        let record;
        try { record = JSON.parse(raw); } catch { continue; }
        if (retired(record)) storage.removeItem(key);
      }
    });
  }

  function write(record) {
    storage.setItem(storagePrefix + record.id, JSON.stringify(record));
    return record;
  }

  function start(pack, online) {
    return atomic(() => {
      const startedAt = online?.startedAt ?? now();
      return write({
        id: newId(), packageId: pack.entry.id, packageVersion: pack.version, ruleVersion: pack.ruleVersion,
        ...(pack.entry.historyKey && { historyKey: pack.entry.historyKey }),
        ...(online && { rankedAttempt: online.attempt }),
        startedAt, deadline: startedAt + pack.rule.durationMinutes * 60_000,
        status: "active", revision: 0, position: 0, answers: {}, marked: {},
      });
    });
  }

  function update(id, pack, action = { type: "check" }, expectedRevision) {
    return atomic(() => {
      const record = read(id);
      verifySession(record, pack);
      if (record.status === "finished") return { record };
      const clock = now();
      const expired = remaining(record, clock) === 0;
      if (!expired && action.type === "check") return { record };
      if (!expired && record.revision !== expectedRevision) return { record, stale: true };

      if (expired || action.type === "finish") {
        record.status = "finished";
        record.finishedAt = expired ? record.deadline : Math.max(clock, record.startedAt);
        record.finishReason = expired ? "expired" : "manual";
        record.result = score(pack.questions, record.answers, pack.rule);
      } else {
        const question = pack.questions[record.position];
        switch (action.type) {
          case "answer":
            if (action.value === null) delete record.answers[question.id];
            else if (question.options.some((choice) => choice.id === action.value)) {
              record.answers[question.id] = action.value;
            } else throw new Error("Pilihan jawaban tidak tersedia.");
            break;
          case "position":
            if (!pack.questions[action.value]) throw new Error("Nomor soal tidak tersedia.");
            record.position = action.value;
            break;
          case "mark":
            if (record.marked[question.id]) delete record.marked[question.id];
            else record.marked[question.id] = true;
            break;
          default:
            throw new Error("Tindakan ujian tidak dikenal.");
        }
      }
      record.revision += 1;
      return { record: write(record) };
    });
  }

  function removeSaved(key, raw) {
    return atomic(() => {
      if (!key.startsWith(storagePrefix) || storage.getItem(key) !== raw) {
        throw new Error("Catatan sudah berubah. Buka ulang Riwayat.");
      }
      storage.removeItem(key);
    });
  }

  return { read, start, update, removeSaved, purgeRetiredHistory };
}
