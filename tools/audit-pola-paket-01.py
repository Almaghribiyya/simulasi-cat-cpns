"""Bandingkan tebakan berbasis tampilan dengan kunci Paket 01, tanpa data peserta."""
import argparse
import re
from collections import Counter
from fractions import Fraction

from validate import NUMERICAL, read_json, require


def load(entry, version):
    return [q for path in entry["versions"][version]["files"] for q in read_json(path)["questions"]]


def score(q, option):
    if "weights" in q:
        return q["weights"][option["id"]]
    return 5 * (option["id"] == q["correctId"])


def words(text):
    return re.findall(r"\w+", text.casefold())


def features(q):
    # Deskripsi alternatif tidak diperlakukan sebagai teks jawaban visual.
    stem = set(words(q["stem"]))
    terms = [words(o["text"]) for o in q["options"]]
    counts = Counter(word for row in terms for word in set(row))
    anchors = {"dan", "serta", "lalu", "sambil", "sebelum", "setelah", "kemudian"}
    for o, row in zip(q["options"], terms):
        yield {
            "karakter": len(o["text"]),
            "kata": len(row),
            "penghubung": sum(w in anchors for w in row) + o["text"].count(","),
            "irisan soal": len({w for w in row if w in stem and len(w) >= 4}),
            "irisan opsi": sum(counts[w] - 1 for w in set(row)),
            "kata terpanjang": max(map(len, row), default=0),
            "angka berulang": sum(c in other["text"] for c in o["text"] if c.isdigit()
                                  for other in q["options"] if other != o),
        }


def ranked(qs):
    totals = {}
    for q in qs:
        points = [score(q, o) for o in q["options"]]
        rows = list(features(q))
        for key in rows[0]:
            values = [row[key] for row in rows]
            sums = totals.setdefault(key, [Fraction(0)] * 5)
            for index, value in enumerate(sorted(values)):
                tied = [p for p, v in zip(points, values) if v == value]
                sums[index] += Fraction(sum(tied), len(tied))
    return totals


def numeric_ranks(qs):
    ranks = Counter()
    for q in qs:
        if q["topic"] not in NUMERICAL:
            continue
        values = []
        for o in q["options"]:
            match = re.fullmatch(r"([−\d/,]+)(.*)", o["text"])
            require(match, f"{q['id']} perlu satu besaran per pilihan")
            number, unit = match.groups()
            values.append((Fraction(number.replace("−", "-").replace(",", ".")), unit, score(q, o)))
        require(len({u for _, u, _ in values}) == 1, f"Satuan berbeda di {q['id']}")
        require(len({n for n, _, _ in values}) == 5, f"Nilai sama di {q['id']}")
        rank = next(i for i, (_, _, pts) in enumerate(sorted(values), 1) if pts == 5)
        ranks[rank] += 1
    print("Kunci TIU numerik per peringkat kecil ke besar", [ranks[i] for i in range(1, 6)])
    require(max(ranks.values()) <= 4, "Periksa dominasi peringkat nilai numerik")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--version", help="Versi yang ingin diperiksa, bawaan versi aktif")
    args = parser.parse_args()
    entry = next(x for x in read_json("data/paket.json")["packages"] if x["id"] == "paket-01")
    version = args.version or entry["current"]
    bank = load(entry, version)
    prior = {q["id"]: q for q in load(entry, "1.0.1")}
    spec = read_json("data/aturan.json")["versions"][entry["versions"][version]["ruleVersion"]]
    flags = []
    for test, limits in spec["subtests"].items():
        qs = [q for q in bank if q["subtest"] == test]
        text = [q for q in qs if "asset" not in q]
        print(f"{test} {version} - {len(qs)} soal, {len(text)} tekstual")
        if test == "TIU" and version == "1.1.0":
            numeric_ranks(qs)
        letters = [sum(score(q, q["options"][i]) for q in qs) for i in range(5)]
        ids = sorted({o["id"] for q in qs for o in q["options"]})
        by_id = [sum(score(q, o) for q in qs for o in q["options"] if o["id"] == key) for key in ids]
        print("Huruf tetap A-E", letters, "ID tetap", by_id)
        if max(letters + by_id) >= limits["threshold"]:
            flags.append(test + " posisi/ID")
        if version != "1.0.1":
            previous = 0
            for q in qs:
                old = prior[q["id"]]
                k = next(i for i, o in enumerate(old["options"]) if score(old, o) == 5)
                previous += score(q, q["options"][k])
            print("Huruf terbaik 1.0.1", previous)
            if previous >= limits["threshold"]:
                flags.append(test + " kunci lama")
        print("Skor per peringkat rendah ke tinggi, rata-rata untuk nilai seri")
        for name, values in ranked(text).items():
            print(f"  {name:17}", " ".join(f"{float(v):5.1f}" for v in values))
            if max(values) >= limits["threshold"]:
                flags.append(test + " " + name)
    require(not flags, f"Strategi yang mencapai ambang pada butir terukur: {flags}")


if __name__ == "__main__":
    main()
