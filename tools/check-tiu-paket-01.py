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


orders = [p for p in permutations("ABCDE")
          if p.index("B") == p.index("D") + 1 and p.index("A") < p.index("D")
          and p[-1] == "E" and p.index("C") < p.index("A")]
assert orders == [tuple("CADBE")]
check(9, f"{orders[0][2]}.")

persons = ("Ina", "Jati", "Kiki")
possibilities = []
for genres in permutations(("esai", "puisi", "cerpen")):
    for times in permutations(range(3)):
        assigned = dict(zip(persons, zip(genres, times)))
        if times[genres.index("puisi")] == 1 and assigned["Ina"][1] < times[genres.index("cerpen")] and (
            assigned["Jati"][0] == "esai" and assigned["Jati"][1] != 2
        ):
            possibilities.append(assigned)
assert possibilities == [{"Ina": ("puisi", 1), "Jati": ("esai", 0), "Kiki": ("cerpen", 2)}]
check(10, "Kiki membaca cerpen dan datang sore.")

valid_sets = [set(group) for group in combinations("KLMNP", 3)
              if ("K" not in group or "L" in group) and ("M" in group) != ("N" in group)
              and ("P" not in group or "N" in group)]
assert valid_sets == [set("KLM"), set("KLN"), set("LNP")]
listed = {frozenset(option["text"].replace("dan", "").replace(",", "").replace(".", "").split()): option["text"]
          for option in questions["p01-tiu-11"]["options"]}
listed_valid = [listed[frozenset(group)] for group in valid_sets if frozenset(group) in listed]
assert len(listed_valid) == 1
check(11, listed_valid[0])

check(12, str(F(3, 4) - F(2, 5) + F(1, 10)))
check(13, str(F("0.125") * 320 + F("0.06") * 250))
check(14, str((F("2.4")**2 - F("1.6")**2) / F("0.4")))

terms = [6, 10, 17, 27, 40]
increments = [right - left for left, right in zip(terms, terms[1:])]
assert increments == [4, 7, 10, 13]
check(15, str(terms[-1] + increments[-1] + increments[1] - increments[0]))
terms = [3, 20, 6, 17, 12, 14, 24]
assert [a * 2 for a in terms[0:5:2]] == terms[2::2]
assert [a - 3 for a in terms[1:4:2]] == terms[3::2]
check(16, str(terms[-2] - 3))
terms = [5, 7, 21, 23, 69, 71]
assert [n + 2 for n in terms[::2]] == terms[1::2]
assert [n * 3 for n in terms[1:4:2]] == terms[2:5:2]
check(17, str(terms[-1] * 3))
terms = [2, 5, 9, 16, 27, 45]
increments = [right - left for left, right in zip(terms, terms[1:])]
assert [a + b for a, b in zip(increments, increments[1:])] == increments[2:] + [29]
check(18, str(terms[-1] + sum(increments[-2:])))

delta = 4 * 375 - F("1.45") * 1000
check(19, f"P lebih besar daripada Q sebesar {delta} g.")
p, q = 36 * F(5, 6), 44 * F(3, 4)
check(20, f"Isi Q lebih banyak {q - p} L daripada isi P.")
x = F(18) / (F("0.9") - F("0.6"))
assert x == 60 and (F("0.6") - F("0.9")) < 0
check(21, f"P dan Q sama pada x = {x}. Di bawah {x}, P lebih besar.")

boxes, remainder = divmod(98, 12)
check(22, f"{boxes + bool(remainder)} kotak")
speed = F(20) / (F(12, 18) + F(8, 12) + F(10, 60))
assert speed == F(40, 3)
check(23, f"{speed.numerator // speed.denominator}⅓ km/jam")
percentage = F(30, 100) * (60 - 15) / 60 * 100
check(24, f"{float(percentage):g}".replace(".", ",") + "%")
count = [n for n in range(23) if n * 12_000 + (22 - n) * 8000 == 208_000]
assert len(count) == 1
check(25, f"{count[0]} kupon")
require(covered == {q["id"] for q in questions.values() if q["topic"] in NUMERICAL | {"Analitis"}},
        "Sesuaikan perhitungan uji dengan butir analitis dan numerik pada rilis ini.")
print(f"TIU paket-01@{version}: 14 kunci numerik dihitung ulang, 3 soal analitis diuji dengan enumerasi.")
