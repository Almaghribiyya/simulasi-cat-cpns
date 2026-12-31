"""Exercise validator diagnostics without editing any live package."""
from contextlib import redirect_stdout
from copy import deepcopy
from io import StringIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

import validate


class ValidatorTest(unittest.TestCase):
    def setUp(self):
        temporary = TemporaryDirectory(prefix="cat-skd-validator-")
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        (self.root / "data").mkdir()
        catalog = validate.read_json("data/paket.json")
        package = next(entry for entry in catalog["packages"] if entry["id"] == "paket-01")
        release = package["versions"][package["current"]]
        self.figural = next(question for path in release["files"]
                            for question in validate.read_json(path)["questions"]
                            if question.get("asset"))
        self.figural["topic"] = "Serial"
        rule = {"questionCount": 2, "maxScore": 10,
                "subtests": {"TIU": {"count": 2, "max": 10, "scoring": "keyed",
                                     "topics": {"Berhitung": 1, "Serial": 1}}}}
        self.write("data/aturan.json", {"current": "v1", "versions": {"v1": rule}})
        packages = [{"id": f"paket-{number:02d}", "title": f"Paket {number:02d}", "status": "unavailable"}
                    for number in range(1, 11)]
        self.banks = {}
        for index, status in enumerate(("active", "draft")):
            entry = packages[index]
            key = entry["id"]
            path = f"data/{key}.json"
            entry.update(status=status, current="v1", versions={"v1": {"ruleVersion": "v1", "files": [path]}})
            figure = deepcopy(self.figural)
            figure.update(id=f"{key}-figural", stem=f" stimulus figural pada paket ke {index + 1} ")
            for item in (figure, *figure["options"]):
                source = validate.ROOT / item["asset"]["src"]
                asset_path = f"assets/figural/{key}/{source.name}"
                destination = self.root / asset_path
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(source.read_bytes())
                item["asset"]["src"] = asset_path
            plain = {"id": f"{key}-hitung", "subtest": "TIU", "topic": "Berhitung",
                     "difficulty": "mudah", "stem": f"Hitung jumlah dari {3 + index} buku dan {5 + index} lembar arsip.",
                     "explanation": "Tambahkan kedua kuantitas untuk mendapatkan jumlah.",
                     "options": [{"id": str(n), "text": str(n), "reason": f"Alasan opsi {n}"}
                                 for n in range(1, 6)], "correctId": "3"}
            self.banks[key] = {"packageId": key, "version": "v1", "questions": [plain, figure]}
            self.write(path, self.banks[key])
        self.write("data/paket.json", {"packages": packages})

    def write(self, path, value):
        (self.root / path).write_text(json.dumps(value), encoding="utf-8")

    def run_validator(self, args, expect_error=False):
        output = StringIO()
        with patch.object(validate, "ROOT", self.root), patch("sys.argv", ["validate.py", *args]), redirect_stdout(output):
            if expect_error:
                with self.assertRaises(ValueError) as failure:
                    validate.main()
                return output.getvalue() + str(failure.exception)
            validate.main()
        return output.getvalue()

    def test_study_guide_matches_release_and_questions(self):
        catalog = json.loads((self.root / "data/paket.json").read_text(encoding="utf-8"))
        path = "data/panduan.json"
        catalog["packages"][0]["versions"]["v1"]["studyGuide"] = path
        self.write("data/paket.json", catalog)
        items = {q["id"]: {"tip": "Uji langkahnya", "basics": q["topic"]}
                 for q in self.banks["paket-01"]["questions"]}
        guide = {"packageId": "paket-01", "version": "v1", "items": items}
        self.write(path, guide)
        self.assertIn("Katalog valid", self.run_validator([]))
        self.write(path, dict(guide, version="v2"))
        self.assertIn("Identitas panduan", self.run_validator([], expect_error=True))
        items["paket-01-hitung"]["basics"] = " "
        self.write(path, guide)
        self.assertIn("materi prasyarat kosong", self.run_validator([], expect_error=True))
        del items["paket-01-hitung"]
        self.write(path, guide)
        self.assertIn("ID panduan belajar", self.run_validator([], expect_error=True))

    def test_progress_and_strict_quota(self):
        bank = self.banks["paket-02"]
        bank["questions"].pop()
        self.write("data/paket-02.json", bank)
        self.assertIn("Serial 0/1, kurang 1", self.run_validator(["--progress", "paket-02"]))
        self.assertIn("Kuota TIU / Serial: 0/1", self.run_validator(["--draft", "paket-02"], expect_error=True))

    def test_missing_asset_reports_question_and_path(self):
        path = self.banks["paket-02"]["questions"][1]["asset"]["src"]
        (self.root / path).unlink()
        self.assertIn("Katalog valid", self.run_validator([]))
        evidence = self.run_validator(["--draft", "paket-02"], expect_error=True)
        self.assertIn(f"paket-02-figural: Berkas tidak ditemukan: {path}", evidence)

    def test_candidate_pairs_and_unrelated_items(self):
        bank = self.banks["paket-02"]
        plain = bank["questions"][0]
        plain["stem"] = "Hitung jumlah dari 4 buku baru dan 6 lembar arsip."
        neighbor = deepcopy(plain)
        neighbor.update(id="paket-02-metode", stem="Pilih buku dan lembar arsip dengan satuan massa, lalu tulis alasan.")
        bank["questions"].append(neighbor)
        self.write("data/paket-02.json", bank)
        evidence = self.run_validator(["--progress", "paket-02"])
        self.assertIn("Berhitung 2/1, lebih 1", evidence)
        self.assertIn("Telaah stimulus mirip: paket-01@v1/paket-01-hitung dan paket-02@v1/paket-02-hitung", evidence)
        self.assertIn("Telaah stimulus SVG identik: paket-01@v1/paket-01-figural dan paket-02@v1/paket-02-figural", evidence)
        self.assertIn("Telaah set opsi SVG identik: paket-01@v1/paket-01-figural dan paket-02@v1/paket-02-figural", evidence)
        self.assertNotIn("Telaah stimulus mirip: paket-02@v1/paket-02-hitung dan paket-02@v1/paket-02-metode", evidence)

    def test_cross_package_stimulus_and_reordered_options(self):
        bank = self.banks["paket-02"]
        bank["questions"][0]["stem"] = self.banks["paket-01"]["questions"][0]["stem"]
        bank["questions"][0]["options"].reverse()
        self.write("data/paket-02.json", bank)
        evidence = self.run_validator(["--draft", "paket-02"], expect_error=True)
        pair = "paket-01@v1/paket-01-hitung dan paket-02@v1/paket-02-hitung"
        self.assertIn(f"Stimulus identik: {pair}", evidence)
        self.assertIn(f"Telaah set opsi teks identik: {pair}", evidence)

    def test_equivalent_quantities_and_punctuation(self):
        bank = self.banks["paket-02"]
        options = bank["questions"][0]["options"]
        for left, right in (("1,5 kg", "1.500 g"), ("1/2", "50%")):
            options[0]["text"], options[1]["text"] = left, right
            self.write("data/paket-02.json", bank)
            self.assertIn("paket-02-hitung: Nilai opsi ekuivalen: 1 dan 2",
                          self.run_validator(["--draft", "paket-02"], expect_error=True))
        options[0]["text"], options[1]["text"], options[2]["text"] = "Kota, desa.", "Kota desa.", "kota desa."
        self.write("data/paket-02.json", bank)
        self.assertIn("Katalog valid", self.run_validator(["--draft", "paket-02"]))

    def test_period_with_partial_repeat(self):
        self.assertEqual(validate.repeated_period(list("ABCDE" * 2 + "ABC")), 5)

    def test_period_blocks_release_but_progress_reports_it(self):
        bank = self.banks["paket-02"]
        item = bank["questions"][0]
        pattern = "ABCECDDAECCEABABDEBD"
        sequence = pattern + pattern[:10]
        questions = []
        for n, letter in enumerate(sequence):
            question = deepcopy(item)
            question.update(id=f"paket-02-uji-{n}", stem=f"Soal siklus nomor {n}",
                            correctId=str("ABCDE".index(letter) + 1))
            for option in question["options"]:
                option["text"] += f" untuk butir {n}"
            questions.append(question)
        bank["questions"] = questions
        self.write("data/paket-02.json", bank)
        rules_path = self.root / "data/aturan.json"
        rulebook = json.loads(rules_path.read_text(encoding="utf-8"))
        rulebook["versions"]["v2"] = {
            "questionCount": 30, "maxScore": 150,
            "subtests": {"TIU": {"count": 30, "max": 150, "scoring": "keyed", "topics": {"Berhitung": 30}}},
        }
        self.write("data/aturan.json", rulebook)
        catalog = json.loads((self.root / "data/paket.json").read_text(encoding="utf-8"))
        catalog["packages"][1]["versions"]["v1"]["ruleVersion"] = "v2"
        self.write("data/paket.json", catalog)
        message = "Telaah posisi TIU: urutan berulang setiap 20 butir."
        self.assertIn(message, self.run_validator(["--progress", "paket-02"]))
        self.assertIn(f"paket-02@v1 · {message}", self.run_validator(["--draft", "paket-02"], expect_error=True))
        questions[-1]["correctId"] = "1"
        self.write("data/paket-02.json", bank)
        self.assertNotIn(message, self.run_validator(["--draft", "paket-02"]))


if __name__ == "__main__":
    unittest.main()
