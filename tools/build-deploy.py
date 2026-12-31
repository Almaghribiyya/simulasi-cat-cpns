"""Prepare the public files served by Cloudflare Workers."""

import argparse
import json
from pathlib import Path
from shutil import copyfile, rmtree
from tempfile import TemporaryDirectory

from validate import ROOT, local_path, read_json, require


def public_bank_files(catalog):
    files = set()
    for entry in catalog["packages"]:
        entry["access"] = "free" if entry["id"] == "paket-01" else "plus"
        if entry["status"] == "draft":
            entry["status"] = "unavailable"
        if entry["status"] != "active" or entry["access"] == "plus":
            entry.pop("current", None)
            entry.pop("versions", None)
            continue

        version = entry["current"]
        release = entry["versions"][version]
        entry["versions"] = {version: release}
        if guide := release.get("studyGuide"):
            require(guide.startswith("data/paket-01-"), f"Panduan di luar jalur publik: {guide}")
            files.add(guide)
        for path in release["files"]:
            require(path.startswith("data/paket-01-"), f"Bank Paket 01 di luar jalur publik: {path}")
            files.add(path)
            for question in read_json(path)["questions"]:
                for item in (question, *question["options"]):
                    if asset := item.get("asset"):
                        require(asset["src"].startswith("assets/figural/p01-"),
                                f"Aset Paket 01 di luar jalur publik: {asset['src']}")
                        files.add(asset["src"])
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--online", action="store_true", help="Siapkan frontend untuk Worker staging dengan login.")
    args = parser.parse_args()
    catalog = read_json("data/paket.json")
    catalog["online"] = args.online
    files = {"index.html", "styles.css", "data/aturan.json"} | public_bank_files(catalog)
    files.update(path.relative_to(ROOT).as_posix() for path in (ROOT / "js").rglob("*.js"))

    output = ROOT / ("dist-online" if args.online else "dist")
    if output.resolve() != output or output.is_symlink():
        raise ValueError(f"Folder keluaran harus berada di dalam proyek: {output}")

    with TemporaryDirectory(dir=ROOT) as temporary:
        staging = Path(temporary) / "dist"
        for path in sorted(files):
            source = local_path(path)
            target = staging / path
            target.parent.mkdir(parents=True, exist_ok=True)
            copyfile(source, target)

        (staging / "data/paket.json").write_text(
            json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        if output.exists():
            rmtree(output)
        staging.rename(output)

    print(f"{len(files) + 1} berkas siap di {output}")


if __name__ == "__main__":
    main()
