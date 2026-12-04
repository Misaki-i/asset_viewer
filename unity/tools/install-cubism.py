"""Import the official BiRP Cubism SDK runtime into this Unity 2022 project.
Usage: python unity/tools/install-cubism.py <official SDK .unitypackage>
Samples and Editor tooling are omitted; licenses and native plug-in metadata remain.
"""
import hashlib
import json
import sys
import tarfile
from pathlib import Path

archive = Path(sys.argv[1]).resolve()
project = (Path(__file__).parent / "../AssetViewerUnity").resolve()
with tarfile.open(archive, "r:gz") as source:
    members = {item.name: item for item in source.getmembers()}
    for name, item in members.items():
        if not name.endswith("/pathname"):
            continue
        asset_path = source.extractfile(item).read().decode("utf-8").strip()
        if not asset_path.startswith("Assets/Live2D/") or "/Samples/" in asset_path or "/Editor/" in asset_path:
            continue
        destination = (project / asset_path).resolve()
        if not destination.is_relative_to(project):
            raise ValueError("SDK path escaped the project")
        for leaf, suffix in (("asset", ""), ("asset.meta", ".meta")):
            member = members.get(name[:-8] + leaf)
            if member is not None and member.isfile():
                target = Path(str(destination) + suffix)
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(source.extractfile(member).read())
record = {"package": archive.name, "sha256": hashlib.file_digest(archive.open("rb"), "sha256").hexdigest(),
          "source": "https://www.live2d.com/en/sdk/download/unity/", "renderer": "BiRP", "samplesIncluded": False}
(Path(__file__).parent / "cubism-source.json").write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
print("Imported official Cubism runtime; configure the project in Unity 2022.3.62f3 next.")
