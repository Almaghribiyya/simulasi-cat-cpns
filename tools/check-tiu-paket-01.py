"""Compute Paket 01 numerical keys and enumerate its analytical constraints."""
import argparse
from fractions import Fraction as F
from itertools import combinations, permutations

from validate import NUMERICAL, read_json, require

parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("--version", help="Versi Paket 01 yang diuji. Gunakan versi aktif jika kosong.")
args = parser.parse_args()
entry = next(item for item in read_json("data/paket.json")["packages"] if item["id"] == "paket-01")
version = args.version or entry["current"]
require(version in entry["versions"], f"Versi tidak ditemukan: paket-01@{version}")
questions = {}
for path in entry["versions"][version]["files"]:
    bank = read_json(path)
    require(bank["packageId"] == entry["id"] and bank["version"] == version, f"Identitas bank keliru: {path}")
    for question in bank["questions"]:
        if question["subtest"] == "TIU":
            require(question["id"] not in questions, f"ID ganda: {question['id']}")
            questions[question["id"]] = question
covered = set()


def check(number, expected):
    ident = f"p01-tiu-{number:02d}"
    question = questions[ident]
    matches = [option["id"] for option in question["options"] if option["text"] == expected]
    assert matches == [question["correctId"]], (ident, expected, matches)
    covered.add(ident)


def check_revision():
    orders = {"".join(p) for p in permutations("ABCDEF")
              if p.index("B") == p.index("D") + 1 and p.index("A") < p.index("D")
              and p.index("A") < p.index("E") < p.index("F")
              and abs(p.index("C") - p.index("E")) == 2 and p[0] != "C"}
    assert orders == {"ADBEFC", "AEFCDB"}
    check(9, " atau ".join(sorted({p[4] for p in orders}, reverse=True)))

    # Positions in each tuple correspond to Ari, Bela, Ceri, Deni.
    schedules = [(times, genres) for times in permutations(range(1, 5))
                 for genres in permutations("NPES")
                 if times[genres.index("S")] == 4 and times[1] == times[genres.index("P")] + 1
                 and times[0] < times[2] == 3 and genres[0] not in "PS" and times[3] != 1
                 and times[genres.index("N")] < times[genres.index("E")]]
    assert schedules == [((1, 4, 3, 2), tuple("NSPE"))]
    check(10, "Deni membaca esai pada jam kedua.")
    groups = {"".join(g) for g in combinations("KLMNPRS", 4)
              if ("K" in g) == ("S" in g) and not {"R", "N"}.issubset(g)
              and ("M" not in g or ("L" in g) != ("P" in g)) and ("P" not in g or "R" in g)}
    assert groups == {"KLMS", "KLNS", "KLRS", "KPRS"}
    check(11, str(len(groups)))

    x = (F(3, 4) - F(2, 5)) / F(7, 12) - F(1, 10)
    check(12, str((2*x + 1) / F(3, 5)))
    initial = (234 - 18) / F(4, 5) / F(9, 8)
    check(13, str(initial / 8))
    a = (F("2.75")**2 - F("1.25")**2) / F("0.375")
    b = F(3, 8) * (a + 8)
    check(14, str((a+b)**2 - 4*a*b))

    seq = [11]
    for delta in range(3, 12, 2):
        seq.extend([seq[-1] + delta, seq[-1] + 3*delta])
    assert seq[:7] + seq[8:] == [11, 14, 20, 25, 35, 42, 56, 83, 94, 116]
    check(15, str(seq[7]))
    seq = [4]
    for delta in range(3, 8):
        seq.append(3*seq[-1] + 1)
        seq.append(seq[-1] - delta)
    assert seq[:9] == [4, 13, 10, 31, 27, 82, 77, 232, 226]
    check(16, str(seq[10]))
    seq = [5, 44]
    for n in range(1, 5):
        seq.extend([seq[-2] + 3*n, seq[-1] - 2*n])
    assert seq[:8] == [5, 44, 8, 42, 14, 38, 23, 32]
    check(17, str(sum(seq[-2:])))
    seq = [4, 9]
    while len(seq) < 9:
        seq.append(sum(seq[-2:]) + 2)
    assert seq[:6] + seq[7:] == [4, 9, 15, 26, 43, 71, 189, 307]
    check(18, str(seq[6]))

    delta = 4*(375*F("0.92") + 15) - 1000*F("1.45")
    check(19, str(delta).replace("-", "−"))
    moves = [F(i, 2) for i in range(31)]
    first = min(v for v in moves if (33+v)/48 > (30-v)/36)
    check(20, str(float(first)).replace(".", ",") + " L")
    check(21, str(sum((i-3)*(i-9) < 4-i for i in range(1, 13))))
    boxes = min(n for n in range(12) if n*(18-2) + (11-n)*12 >= 143)
    check(22, f"{boxes} kotak")
    duration = F(20, 15) - F(12, 18) - F(10, 60)
    check(23, f"{8/duration} km/jam")
    syrup = 45*F("0.40")*F(40, 60) + 20*F("0.15")
    check(24, f"{100*syrup/60}%")
    sold = [k for k in range(3, 31) if 12000*(k-3+2) + 8000*(32-k-2) == 288000]
    assert len(sold) == 1
    check(25, f"{sold[0]} kupon")


check_revision()

require(covered == {q["id"] for q in questions.values() if q["topic"] in NUMERICAL | {"Analitis"}},
        "Sesuaikan perhitungan uji dengan butir analitis dan numerik pada rilis ini.")
print(f"TIU paket-01@{version}: 14 kunci numerik dihitung ulang, 3 soal analitis diuji dengan enumerasi.")
