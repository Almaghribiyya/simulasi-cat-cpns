"""Validate the catalog paths and question files served to the application."""
import argparse
from collections import Counter
import json
from pathlib import Path
import re
import sys
import unicodedata
from urllib.parse import urlsplit
import xml.etree.ElementTree as ET

ROOT = Path(__file__).resolve().parents[1]
FIGURAL = {"Serial", "Analogi gambar", "Penalaran matriks"}
SVG = "{http://www.w3.org/2000/svg}svg"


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


def nonempty(value):
    return isinstance(value, str) and bool(value.strip())


def require(condition, message):
    if not condition:
        raise ValueError(message)


def asset(value, seen_assets):
    require(isinstance(value, dict) and nonempty(value.get("alt")), "Deskripsi SVG kosong")
    src = value.get("src")
    path = local_path(src)
    require(src.startswith("assets/figural/") and path.suffix == ".svg", f"Aset harus berupa SVG lokal: {src}")
    root = ET.parse(path).getroot()
    require(root.tag == SVG and root.get("viewBox") == "0 0 360 300" and len(root) > 0, f"SVG tidak valid: {src}")
    for element in root.iter():
        require(element.tag.rsplit("}", 1)[-1] not in {"script", "image", "use", "foreignObject", "style"},
                f"Elemen SVG tidak didukung: {src}")
        for name, value in element.attrib.items():
            require(not name.rsplit("}", 1)[-1].startswith(("on", "href")) and "url(" not in value,
                    f"Referensi SVG eksternal: {src}")
    value = ET.tostring(root)
    require(value not in seen_assets, f"Aset identik: {src}")
    seen_assets.add(value)


def check_question(question, rule, seen_ids, seen_text, seen_assets):
    qid = question["id"]
    require(re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)+", qid) and qid not in seen_ids, "ID soal ganda atau tidak valid")
    seen_ids.add(qid)
    require(question.get("difficulty") in {"mudah", "sedang", "sukar"}, "Tingkat kesulitan tidak valid")
    require(nonempty(question.get("stem")) and nonempty(question.get("explanation")), "Stimulus atau pembahasan kosong")
    spec = rule["subtests"][question["subtest"]]
    require(question.get("topic") in spec["topics"], "Submateri tidak sesuai")
    options = question["options"]
    require(isinstance(options, list) and len(options) == 5, "Soal harus memiliki lima opsi")
    ids = {option.get("id") for option in options}
    require(len(ids) == 5 and all(isinstance(key, str) and re.fullmatch(r"[a-z0-9-]+", key) for key in ids),
            "ID opsi ganda atau tidak valid")
    require(all(nonempty(option.get("text")) and nonempty(option.get("reason")) for option in options),
            "Teks opsi atau alasan kosong")
    require(len({normalize(option["text"]) for option in options}) == 5, "Teks opsi ganda")
    require(len({normalize(option["reason"]) for option in options}) == 5, "Alasan opsi ganda")
    fingerprint = normalize(question["stem"])
    require(fingerprint not in seen_text, "Stimulus identik")
    seen_text.add(fingerprint)
    if spec["scoring"] == "weighted":
        weights = question.get("weights")
        require(isinstance(weights, dict) and set(weights) == ids and "correctId" not in question and
                all(type(weight) is int for weight in weights.values()) and sorted(weights.values()) == [1, 2, 3, 4, 5],
                "Bobot TKP harus memuat 1–5 masing-masing sekali")
    else:
        require(question.get("correctId") in ids and "weights" not in question, "Kunci tunggal tidak valid")
    if question["topic"] in FIGURAL:
        asset(question.get("asset"), seen_assets)
        for option in options:
            asset(option.get("asset"), seen_assets)
    else:
        require("asset" not in question and all("asset" not in option for option in options), "Aset pada soal nonfigural")
    for source in question.get("sources", []):
        url = urlsplit(source["url"])
        require(url.scheme == "https" and url.netloc and nonempty(source.get("label")), "Rujukan tidak valid")


def validate_release(entry, version, release, rulebook):
    rule = rulebook["versions"][release["ruleVersion"]]
    require(sum(spec["count"] for spec in rule["subtests"].values()) == rule["questionCount"], "Total aturan tidak konsisten")
    require(sum(spec["max"] for spec in rule["subtests"].values()) == rule["maxScore"], "Skor maksimum tidak konsisten")
    require(len(set(release["files"])) == len(release["files"]) > 0, "Daftar berkas paket ganda atau kosong")
    questions = []
    for path in release["files"]:
        file = read_json(path)
        require(file["packageId"] == entry["id"] and file["version"] == version, f"Identitas berkas keliru: {path}")
        questions.extend(file["questions"])
    ids, stems, assets = set(), set(), set()
    actual = {test: Counter() for test in rule["subtests"]}
    for question in questions:
        try:
            check_question(question, rule, ids, stems, assets)
            actual[question["subtest"]][question["topic"]] += 1
        except (ValueError, TypeError, KeyError, ET.ParseError) as error:
            raise ValueError(f"{question.get('id', '?')}: {error}") from error
    require(len(questions) == rule["questionCount"], "Jumlah total berbeda dari aturan")
    print(f"{entry['title']} {version} [{entry['status']}]: {len(questions)} soal, {len(assets)} SVG unik")
    for test, spec in rule["subtests"].items():
        require(dict(actual[test]) == spec["topics"] and sum(actual[test].values()) == spec["count"],
                f"Distribusi {test} keliru: {dict(actual[test])}")
        print(f"  {test} {sum(actual[test].values())}: " + ", ".join(f"{topic} {actual[test][topic]}" for topic in spec["topics"]))
    return stems


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--draft", help="Sertakan ID satu paket draf dalam validasi.")
    args = parser.parse_args()
    rulebook = read_json("data/aturan.json")
    require(rulebook["current"] in rulebook["versions"], "Versi aturan aktif tidak ditemukan")
    packages = read_json("data/paket.json")["packages"]
    require([entry["id"] for entry in packages] == [f"paket-{n:02d}" for n in range(1, 11)], "Katalog harus berisi slot berurutan 01–10")
    if args.draft:
        require(any(entry["id"] == args.draft and entry["status"] == "draft" for entry in packages),
                f"Draf tidak ditemukan: {args.draft}")
    stems = set()
    active = 0
    for entry in packages:
        status = entry["status"]
        require(status in {"active", "draft", "unavailable"}, "Status katalog tidak valid")
        if status == "unavailable":
            require("current" not in entry and "versions" not in entry, f"Slot kosong memuat rujukan bank: {entry['id']}")
            continue
        if status == "draft" and entry["id"] != args.draft:
            continue
        active += status == "active"
        require(entry["current"] in entry["versions"], "Versi aktif paket tidak ditemukan")
        for version, release in entry["versions"].items():
            version_stems = validate_release(entry, version, release, rulebook)
            if version == entry["current"]:
                require(not stems.intersection(version_stems), f"Stimulus identik dengan paket lain: {entry['id']}")
                stems.update(version_stems)
    require(active or args.draft, "Tidak ada paket yang diperiksa")
    print(f"Katalog valid: {active} paket aktif dari {len(packages)} slot.")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, TypeError, KeyError, ET.ParseError, OSError) as error:
        sys.exit(f"Validasi gagal: {error}")
