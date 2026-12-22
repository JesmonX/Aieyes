"""Encode the rendered canvases as lossless WebP and check frame boundaries."""
import json
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from PIL import Image

from check_pet_motion import check_pack

assets = Path("crates/core/assets/digimon-omegamon.zip")
sheets = sorted(Path(".build/omega").glob("[012]-omegamon*/sheet.png"))
assert len(sheets) == 3
with TemporaryDirectory(dir=assets.parent) as directory:
    candidate = Path(directory) / assets.name
    with ZipFile(candidate, "w") as archive:
        for sheet in sheets:
            manifest = sheet.with_name("stage.json")
            data = json.loads(manifest.read_text())
            with Image.open(sheet) as im:
                alpha = im.getchannel("A")
                for row, count in enumerate(data["rowFrames"]):
                    for frame in range(count):
                        x, y = frame * 528, row * 256
                        a, b, c, d = alpha.crop((x, y, x + 528, y + 256)).getbbox()
                        assert min(a, b, 528-c, 256-d) > 0, (sheet, row, frame)
                        if row in (0, data["dragRow"], data["alternateDragRow"]):
                            assert b >= 48 and c <= 192, (sheet, row, frame, a, b, c, d)
                buffer = BytesIO()
                im.save(buffer, "WEBP", lossless=True, exact=True, method=4)
                archive.writestr(sheet.parent.name + "/spritesheet.webp", buffer.getvalue())
                archive.write(manifest, sheet.parent.name + "/stage.json")
    if not check_pack(candidate, minimum=4):
        raise SystemExit("动作检查未通过，保留原有资源包")
    candidate.replace(assets)
