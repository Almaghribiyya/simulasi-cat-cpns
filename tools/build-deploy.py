"""Prepare the static files served by Cloudflare Workers."""

import json
from pathlib import Path
from shutil import copyfile, rmtree
from tempfile import TemporaryDirectory

from validate import ROOT, local_path, read_json


def main():
    catalog = read_json("data/paket.json")
    files = {"index.html", "styles.css", "data/aturan.json"}
    files.update(path.relative_to(ROOT).as_posix() for path in (ROOT / "js").rglob("*.js"))
    for entry in catalog["packages"]:
        if entry["status"] != "active":
            for field in ("current", "versions"):
                entry.pop(field, None)
            continue

        for release in entry["versions"].values():
            for path in release["files"]:
                files.add(path)
                for question in read_json(path)["questions"]:
                    for item in (question, *question["options"]):
                        if asset := item.get("asset"):
                            files.add(asset["src"])

    output = ROOT / "dist"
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
