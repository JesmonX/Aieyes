# Default desktop pet

`yuexinmiao1.codex-pet.zip` contains the original `pet.json` and `spritesheet.webp`
served by https://codex-pet.org/zh/pets/yuexinmiao1/ (creator: **kiffin**).
The sheet SHA-256 is `4fd7d2ed00b9cce321acba7953ecb25290a78391046e94308c2b8947763c4bcd`.

The application imports this package on first use through the public file importer.
Renderers only use the imported PNG cache. They never load this archive directly.
The original character and artwork remain attributed to their creator.

# Experimental Digimon desktop pet

`digimon-agumon.zip` bundles the 7 evolution stages of the experimental Agumon evolution line:

0. `0-botamon` (`botamon` / 黑球兽 / 幼年期Ⅰ) — `0` tokens
1. `1-koromon` (`koromon` / 滚球兽 / 幼年期Ⅱ) — `300M` tokens
2. `2-agumon` (`agumon` / 亚古兽 / 成长期) — `1B` tokens
3. `3-greymon` (`greymon` / 暴龙兽 / 成熟期) — `2.5B` tokens
4. `4-metalgreymon` (`metalgreymon` / 机械暴龙兽 / 完全体) — `5.5B` tokens
5. `5-wargreymon` (`wargreymon` / 战斗暴龙兽 / 究极体) — `10B` tokens
6. `6-wargreymon-x` (`wargreymon-x` / 战斗暴龙兽X / 究极体·X) — `15B` tokens

Each stage directory contains `stage.json` (cell geometry, anchor box, per-row frame counts, and per-row frame durations) and `spritesheet.webp` (`8 × N` grid with `N >= 9`, `528 × 256` RGBA wide cells anchored on `192 × 208`; extra rows `9, 10, ...` extend Working skill rotation without an upper cap). On enablement, `crates/core/src/digimon.rs` lazily extracts and caches the active stage as an RGBA PNG under the local store's `pets/digimon/` directory.

