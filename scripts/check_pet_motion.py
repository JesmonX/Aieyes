"""Check body motion in Aieyes Digimon atlases, independently of the renderer."""
import argparse
import json
from io import BytesIO
from pathlib import Path
from zipfile import ZipFile

from PIL import Image, ImageChops

# Small rim differences can be caused by the glow of a weapon. A repeated
# outline is a review signal, never a measurement of visual quality.
SIMILARITY = 0.96
REUSED_SHARE = 0.75


def similar(a, b):
    union = ImageChops.lighter(a, b).histogram()[255]
    changed = ImageChops.difference(a, b).histogram()[255]
    return union > 0 and changed <= (1 - SIMILARITY) * union


def inspect_stage(m, sheet, minimum=None):
    """Return blocking issues and visual review notes for one packed stage."""
    columns, rows = m["columns"], m["rows"]
    w, h = m["cellWidth"], m["cellHeight"]
    counts = m["rowFrames"]
    end = m["dragRow"]
    if (sheet.size != (w * columns, h * rows) or len(counts) != rows
            or not 9 <= end <= rows - 4):
        raise ValueError("图集尺寸、行数或拖拽起始行不匹配")
    if not counts[1] or not counts[7]:
        raise ValueError("缺少工作主招或工具动作")
    combat = [r for r in (1, 2, *range(9, end)) if counts[r]]
    errors, notes = [], []
    if minimum is not None and len(combat) < minimum:
        errors.append(f"工作技能只有 {len(combat)} 招，已确认的目标为 {minimum} 招")

    # Ignore distant effects, the ground and the tip of the extended weapon.
    # Fractions are relative to the body's anchor, independent of cell size.
    ax, ay = m["anchorX"], m["anchorY"]
    aw, ah = m["anchorWidth"], m["anchorHeight"]
    alpha = sheet.getchannel("A")

    def silhouette(r, i):
        x, y = i * w + ax, r * h + ay
        box = (x + round(.07 * aw), y + round(.08 * ah),
               x + round(.82 * aw), y + round(.91 * ah))
        return alpha.crop(box).point(lambda a: 255 if a >= 128 else 0, mode="1")

    poses = {}
    for r in [*combat, 7]:
        if not 1 <= counts[r] <= columns:
            raise ValueError(f"第 {r} 行帧数错误")
        poses[r] = [silhouette(r, i) for i in range(counts[r])]
        if any(not a.getbbox() for a in poses[r]):
            notes.append(f"第 {r} 行有帧离开本体采样区，需看全幅")
        if len(poses[r]) > 2 and any(
            sum(similar(a, b) for b in poses[r]) >= REUSED_SHARE * len(poses[r])
            for a in poses[r]
        ):
            notes.append(f"第 {r} 行多数帧轮廓近似，复核发力、表情和停顿")

    for r, frames in poses.items():
        for q in combat:
            if r == q:
                continue
            matching = [str(i) for i, a in enumerate(frames, 1)
                        if any(similar(a, b) for b in poses[q])]
            if len(matching) >= REUSED_SHARE * len(frames):
                # Low-motion variants (e.g. single and burst attacks by babies)
                # need visual review. Flag recycled tool clips during packaging.
                target = errors if r == 7 and len(frames) >= 4 else notes
                target.append(f"第 {r} 行有 {len(matching)}/{len(frames)} 帧与第 {q} 行"
                              f"身体轮廓近似，核对第 {','.join(matching)} 帧")
    return errors, notes


def check_pack(path, minimum=None):
    failed = False
    with ZipFile(path) as archive:
        stages = sorted(n for n in archive.namelist() if n.endswith("/stage.json"))
        if not stages:
            raise ValueError(f"{path} 缺少 stage.json")
        for name in stages:
            m = json.loads(archive.read(name))
            sheet = name.removesuffix("stage.json") + "spritesheet.webp"
            with Image.open(BytesIO(archive.read(sheet))) as image:
                errors, notes = inspect_stage(m, image, minimum)
            print(m["stageId"], "需返工" if errors else "未发现工具动作高度复用")
            for issue in errors:
                print("  返工", issue)
            for note in notes:
                print("  目视复核", note)
            failed |= bool(errors)
    return not failed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packs", type=Path, nargs="+")
    parser.add_argument("--min-working", type=int, help="本批次每形态已确认的最少工作招数")
    args = parser.parse_args()
    results = [check_pack(pack, args.min_working) for pack in args.packs]
    raise SystemExit(0 if all(results) else 1)
