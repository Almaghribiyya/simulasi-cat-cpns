"""Validate the catalog paths and question files served to the application."""
import argparse
from collections import Counter
from difflib import SequenceMatcher
from fractions import Fraction
from hashlib import sha256
from itertools import combinations
import json
from pathlib import Path
import re
import sys
import unicodedata
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
FIGURAL = {"Serial", "Analogi gambar", "Penalaran matriks"}
NUMERICAL = {"Berhitung", "Deret angka", "Perbandingan kuantitatif", "Soal cerita"}
SVG = "{http://www.w3.org/2000/svg}svg"
UNIT_SCALE = {
    "": ("skalar", 1), "%": ("skalar", Fraction(1, 100)),
    "mm": ("panjang", Fraction(1, 1000)), "cm": ("panjang", Fraction(1, 100)),
    "m": ("panjang", 1), "km": ("panjang", 1000),
    "mg": ("massa", Fraction(1, 1000)), "g": ("massa", 1), "kg": ("massa", 1000),
    "ml": ("volume", Fraction(1, 1000)), "l": ("volume", 1),
    "detik": ("waktu", 1), "menit": ("waktu", 60), "jam": ("waktu", 3600),
    "m/s": ("laju", 1), "km/jam": ("laju", Fraction(5, 18)),
}


def read_json(path):
    def unique_keys(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"Kunci JSON ganda: {key}")
            result[key] = value
        return result

    return json.loads(local_path(path).read_text(encoding="utf-8"), object_pairs_hook=unique_keys)


def local_path(src):
    if not isinstance(src, str) or not re.fullmatch(r"[-a-zA-Z0-9_./]+", src):
        raise ValueError(f"Jalur tidak valid: {src!r}")
    if src.startswith("/") or ".." in src.split("/"):
        raise ValueError(f"Jalur harus relatif di dalam proyek: {src}")
    result = (ROOT / src).resolve()
    if not result.is_relative_to(ROOT) or not result.is_file():
        raise ValueError(f"Berkas tidak ditemukan: {src}")
    return result


def normalize(value):
    return " ".join(unicodedata.normalize("NFKC", value).casefold().split())


def option_text(value):
    # Capitalization and punctuation can be the subject of an Indonesian-language question.
    return " ".join(unicodedata.normalize("NFC", value).split())


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def require(condition, message):
    if not condition:
        raise ValueError(message)


def asset(value, seen_assets):
    require(isinstance(value, dict) and nonempty(value.get("alt")), "Deskripsi SVG kosong")
    src = value.get("src")
    path = local_path(src)
    figural_directory = src.startswith("assets/figural/") or re.match(
        r"private-packets/paket-(?:0[2-9]|10)/assets/figural/", src)
    require(figural_directory and path.suffix == ".svg", f"Aset harus berupa SVG lokal: {src}")
    root = ET.parse(path).getroot()
    require(root.tag == SVG and root.get("viewBox") == "0 0 360 300" and len(root) > 0, f"SVG tidak valid: {src}")
    for element in root.iter():
        require(element.tag.rsplit("}", 1)[-1] not in {"script", "image", "use", "foreignObject", "style"},
                f"Elemen SVG tidak didukung: {src}")
        for name, value in element.attrib.items():
            require(not name.rsplit("}", 1)[-1].startswith(("on", "href")) and "url(" not in value,
                    f"Referensi SVG eksternal: {src}")
    value = sha256(ET.canonicalize(ET.tostring(root), strip_text=True).encode()).hexdigest()
    require(value not in seen_assets, f"Aset identik: {src}")
    seen_assets.add(value)
    return value


def numeric_value(text):
    # Parse complete quantities using Indonesian decimal and thousands separators.
    text = text.strip().casefold().replace("−", "-")
    match = re.fullmatch(
        r"([+-]?(?:\d{1,3}(?:\.\d{3})+|\d+)(?:,\d+|\s*[/⁄]\s*\d+)?)(?:\s*(%|[a-z/]+))?", text)
    if not match:
        return None
    number, unit = match.groups()
    unit = unit or ""
    if unit not in UNIT_SCALE:
        return None
    dimension, scale = UNIT_SCALE[unit]
    value = re.sub(r"\s+", "", number).replace(".", "").replace(",", ".").replace("⁄", "/")
    try:
        return dimension, Fraction(value) * scale
    except ZeroDivisionError:
        return None


def check_question(question, rule, seen_ids, seen_assets):
    qid = question["id"]
    require(re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)+", qid) and qid not in seen_ids, "ID soal ganda atau tidak valid")
    seen_ids.add(qid)
    require(question.get("difficulty") in {"mudah", "sedang", "sukar"}, "Tingkat kesulitan tidak valid")
    require(nonempty(question.get("stem")) and nonempty(question.get("explanation")), "Stimulus atau pembahasan kosong")
    spec = rule["subtests"][question["subtest"]]
    require(question.get("topic") in spec["topics"], "Submateri tidak sesuai")
    options = question["options"]
    require(isinstance(options, list) and len(options) == 5, "Soal harus memiliki lima opsi")
    require(all(isinstance(option, dict) for option in options), "Format opsi bukan objek")
    ids = {option.get("id") for option in options}
    require(len(ids) == 5 and all(isinstance(key, str) and re.fullmatch(r"[a-z0-9-]+", key) for key in ids),
            "ID opsi ganda atau tidak valid")
    require(all(nonempty(option.get("text")) and nonempty(option.get("reason")) for option in options),
            "Teks opsi atau alasan kosong")
    for a, b in combinations(options, 2):
        pair = f"{a['id']} dan {b['id']}"
        require(option_text(a["text"]) != option_text(b["text"]), f"Teks opsi ganda: {pair}")
        require(normalize(a["reason"]) != normalize(b["reason"]), f"Alasan opsi ganda: {pair}")
    if question["subtest"] == "TIU" and question["topic"] in NUMERICAL:
        values = {}
        for option in options:
            value = numeric_value(option["text"])
            if value is not None:
                require(value not in values, f"Nilai opsi ekuivalen: {values.get(value)} dan {option['id']}")
                values[value] = option["id"]
    if spec["scoring"] == "weighted":
        weights = question.get("weights")
        require(isinstance(weights, dict) and set(weights) == ids and "correctId" not in question and
                all(type(weight) is int for weight in weights.values()) and sorted(weights.values()) == [1, 2, 3, 4, 5],
                "Bobot TKP harus memuat 1–5 masing-masing sekali")
    else:
        require(question.get("correctId") in ids and "weights" not in question, "Kunci tunggal tidak valid")
    image = None
    if question["topic"] in FIGURAL:
        stimulus = asset(question.get("asset"), seen_assets)
        choices = frozenset(asset(option.get("asset"), seen_assets) for option in options)
        image = (stimulus, choices)
    else:
        require("asset" not in question and all("asset" not in option for option in options), "Aset pada soal nonfigural")
    for source in question.get("sources", []):
        url = urlsplit(source["url"])
        require(url.scheme == "https" and url.netloc and nonempty(source.get("label")), "Rujukan tidak valid")
    preferred = max(weights, key=weights.get) if spec["scoring"] == "weighted" else question["correctId"]
    position = next(index for index, option in enumerate(options) if option["id"] == preferred)
    options_signature = frozenset(normalize(option["text"]) for option in options)
    return normalize(question["stem"]), "ABCDE"[position], preferred, image, options_signature


def repeated_period(positions):
    overlap = min(10, len(positions) // 2)
    if overlap < 2:
        return None
    return next((size for size in range(1, len(positions) - overlap + 1)
                 if positions[size:] == positions[:-size]), None)


def validate_release(entry, version, release, rulebook, progress=False, strict_positions=False):
    rule = rulebook["versions"][release["ruleVersion"]]
    require(sum(spec["count"] for spec in rule["subtests"].values()) == rule["questionCount"], "Total aturan tidak konsisten")
    require(sum(spec["max"] for spec in rule["subtests"].values()) == rule["maxScore"], "Skor maksimum tidak konsisten")
    require(len(set(release["files"])) == len(release["files"]) > 0, "Daftar berkas paket ganda atau kosong")
    questions = []
    errors = []
    for path in release["files"]:
        try:
            file = read_json(path)
            require(file["packageId"] == entry["id"] and file["version"] == version, "Identitas berkas keliru")
            require(isinstance(file["questions"], list), "Daftar soal bukan array")
            questions.extend(file["questions"])
        except (ValueError, TypeError, KeyError, OSError) as error:
            errors.append(f"{path}: {error}")
    ids, assets = set(), set()
    stems = {}
    actual = {test: Counter() for test in rule["subtests"]}
    positions = {test: [] for test in rule["subtests"]}
    preferred_ids = {test: set() for test in rule["subtests"]}
    reviewed = []
    for question in questions:
        try:
            require(isinstance(question, dict), "Format butir bukan objek")
            actual[question["subtest"]][question["topic"]] += 1
            stem, position, preferred, image, options = check_question(question, rule, ids, assets)
            require(stem not in stems, f"Stimulus identik dengan {stems.get(stem)}")
            stems[stem] = question["id"]
            positions[question["subtest"]].append(position)
            preferred_ids[question["subtest"]].add(preferred)
            reviewed.append((question["id"], stem, image, options))
        except (ValueError, TypeError, KeyError, ET.ParseError, OSError) as error:
            ident = question.get("id", "?") if isinstance(question, dict) else "?"
            errors.append(f"{ident}: {error}")
    if "studyGuide" in release:
        try:
            guide = read_json(release["studyGuide"])
            require(guide["packageId"] == entry["id"] and guide["version"] == version,
                    "Identitas panduan belajar tidak sesuai dengan versi paket")
            items = guide["items"]
            require(isinstance(items, dict) and set(items) == ids, "ID panduan belajar tidak cocok dengan bank soal")
            for ident, item in items.items():
                require(isinstance(item, dict) and nonempty(item.get("tip")) and nonempty(item.get("basics")),
                        f"{ident}: Tips atau materi prasyarat kosong")
                require(item["tip"].strip() != item["basics"].strip(), f"{ident}: Tips sama dengan materi prasyarat")
        except (ValueError, TypeError, KeyError, OSError) as error:
            errors.append(f"{release['studyGuide']}: {error}")
    status = entry["status"]
    if entry["current"] != version:
        status = "kandidat" if strict_positions else "arsip"
    print(f"{entry['title']} {version} [{status}]: {len(questions)} soal, {len(assets)} SVG unik")
    for test, spec in rule["subtests"].items():
        print(f"  {test} {sum(actual[test].values())}/{spec['count']}")
        for topic, target in spec["topics"].items():
            current = actual[test][topic]
            gap = f", kurang {target - current}" if current < target else f", lebih {current - target}" if current > target else ""
            print(f"    {topic} {current}/{target}{gap}")
            if gap and not progress:
                errors.append(f"Kuota {test} / {topic}: {current}/{target}")
        distribution = Counter(positions[test])
        print(f"    Posisi kunci/bobot 5: " + " ".join(f"{letter}={distribution[letter]}" for letter in "ABCDE"))
        period = repeated_period(positions[test])
        if period:
            message = f"Telaah posisi {test}: urutan berulang setiap {period} butir."
            print(f"    {message}")
            if strict_positions and len(positions[test]) == spec["count"]:
                errors.append(message)
        if len(positions[test]) >= 10 and len(preferred_ids[test]) == 1:
            print(f"    Telaah ID opsi {test}: semua opsi terbaik memakai ID yang sama.")
    if len(questions) != rule["questionCount"] and not progress:
        errors.append(f"Total butir: {len(questions)}/{rule['questionCount']}")
    return reviewed, errors, positions


def stem_signature(stem):
    tokens = re.findall(r"[\w]+", re.sub(r"\d+(?:[.,]\d+)*", " 0 ", stem))
    return " ".join(tokens), set(tokens)


def compare_questions(releases):
    rows = [(package, ident, stem, image, options, *stem_signature(stem))
            for package, questions in releases for ident, stem, image, options in questions]
    errors = []
    for a, b in combinations(rows, 2):
        package, ident, stem, image, options, pattern, terms = a
        other_pack, other_id, other_stem, other_image, other_options, other_pattern, other_terms = b
        pair = f"{package}/{ident} dan {other_pack}/{other_id}"
        if stem == other_stem:
            errors.append(f"Stimulus identik: {pair}")
        elif len(terms) >= 6 and len(other_terms) >= 6:
            common = len(terms & other_terms) / len(terms | other_terms)
            if pattern == other_pattern or (common >= .72 and
                    SequenceMatcher(None, pattern, other_pattern, autojunk=False).ratio() >= .78):
                print(f"  Telaah stimulus mirip: {pair}")
        if options == other_options:
            print(f"  Telaah set opsi teks identik: {pair}")
        if package != other_pack and image and other_image:
            if image[0] == other_image[0]:
                print(f"  Telaah stimulus SVG identik: {pair}")
            if image[1] == other_image[1]:
                print(f"  Telaah set opsi SVG identik: {pair}")
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--draft", help="Validasi rilis lengkap untuk satu paket draf.")
    modes.add_argument("--progress", help="Laporkan kemajuan satu paket draf dan butir yang perlu diperbaiki.")
    modes.add_argument("--paket", help="Periksa paket aktif atau kandidat revisinya secara ketat.")
    parser.add_argument("--version", help="Versi yang diuji dengan --paket.")
    args = parser.parse_args()
    if args.version and not args.paket:
        parser.error("--version memerlukan --paket")
    rulebook = read_json("data/aturan.json")
    require(rulebook["current"] in rulebook["versions"], "Versi aturan aktif tidak ditemukan")
    packages = read_json("data/paket.json")["packages"]
    require([entry["id"] for entry in packages] == [f"paket-{n:02d}" for n in range(1, 11)], "Katalog harus berisi slot berurutan 01–10")
    target = args.draft or args.progress or args.paket
    if target:
        status = "active" if args.paket else "draft"
        require(any(entry["id"] == target and entry["status"] == status for entry in packages),
                f"Paket berstatus {status} tidak ditemukan: {target}")
    releases = []
    orders = []
    errors = []
    active = 0
    for entry in packages:
        status = entry["status"]
        require(status in {"active", "draft", "unavailable"}, "Status katalog tidak valid")
        if status == "unavailable":
            require("current" not in entry and "versions" not in entry, f"Slot kosong memuat rujukan bank: {entry['id']}")
            continue
        if status == "draft" and entry["id"] != target:
            continue
        active += status == "active"
        require(entry["current"] in entry["versions"], "Versi aktif paket tidak ditemukan")
        selected_version = args.version if entry["id"] == args.paket and args.version else entry["current"]
        require(selected_version in entry["versions"], f"Versi tidak ditemukan: {entry['id']}@{selected_version}")
        for version, release in entry["versions"].items():
            ident = f"{entry['id']}@{version}"
            is_selected = version == selected_version
            progress = is_selected and entry["id"] == args.progress
            # The published 1.0.0 has a documented cycle. An explicit release check still rejects it.
            strict = is_selected and not progress and (ident != "paket-01@1.0.0" or entry["id"] == args.paket)
            questions, issues, positions = validate_release(entry, version, release, rulebook, progress, strict)
            errors.extend(f"{ident} · {issue}" for issue in issues)
            if is_selected:
                releases.append((ident, questions))
                orders.append((ident, positions))
    require(active or target, "Tidak ada paket yang diperiksa")
    errors.extend(compare_questions(releases))
    for (ident, positions), (other, other_positions) in combinations(orders, 2):
        for subtest, sequence in positions.items():
            other_sequence = other_positions.get(subtest, [])
            common = SequenceMatcher(None, sequence, other_sequence, autojunk=False).find_longest_match()
            if common.size >= 10:
                print(f"  Telaah blok posisi {subtest} identik ({common.size} butir): "
                      f"{ident} mulai {common.a + 1} dan {other} mulai {common.b + 1}")
    require(not errors, "\n" + "\n".join(errors))
    outcome = "Laporan kemajuan" if args.progress else "Katalog valid"
    print(f"{outcome}: {active} paket aktif dari {len(packages)} slot.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, KeyError, ET.ParseError, OSError) as error:
        sys.exit(f"Validasi gagal: {error}")
