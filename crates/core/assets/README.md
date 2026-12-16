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
1. `1-koromon` (`koromon` / 滚球兽 / 幼年期Ⅱ) — `150M` tokens
2. `2-agumon` (`agumon` / 亚古兽 / 成长期) — `500M` tokens
3. `3-greymon` (`greymon` / 暴龙兽 / 成熟期) — `1.25B` tokens
4. `4-metalgreymon` (`metalgreymon` / 机械暴龙兽 / 完全体) — `2.75B` tokens
5. `5-wargreymon` (`wargreymon` / 战斗暴龙兽 / 究极体) — `5B` tokens
6. `6-wargreymon-x` (`wargreymon-x` / 战斗暴龙兽X / 究极体) — `7.5B` tokens

`digimon-tailmon.zip` uses the same token milestones and bundles the seven Gatomon line forms. The first-frame design was checked against the Digimon Encyclopedia artwork. The X Antibody form is Mega and unlocks at 7.5B tokens. [Skill effects and status pose preview](../../../docs/pet-design/tailmon-lineup.webp)

| Directory | Form | Working animations | Character artwork |
| --- | --- | --- | --- |
| `0-yukimibotamon` | 雪球兽 | 钻石星辰、钻石星辰（连发） | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=yukimibotamon) |
| `1-nyaromon` | 喵喵兽 | 狐尾、泡泡 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=nyaromon) |
| `2-plotmon` | 小狗兽 | 小狗咆哮、神圣射击、小狗冲撞 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=plotmon) |
| `3-tailmon` | 迪路兽 | 猫眼、猫猫拳、猫尾 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=tailmon) |
| `4-angewomon` | 天女兽 | 神圣之箭、天堂魔力、神圣光环 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=angewomon) |
| `5-holydramon` | 圣龙兽 | 神圣烈焰、天启、隐者迷雾 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=holydramon) |
| `6-holydramon-x` | 圣龙兽（X抗体） | 神圣光辉、神圣烈焰、天启 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=holydramon_x) |

Additional visual references include the animation model sheets for the puppy, cat, and angel forms, the Holy Dragon silhouette drawings, and cards showing both dragons in action. [Animation Chronicle model sheets](https://www.zerochan.net/927679), [Holydramon model sheet](https://pbs.twimg.com/media/FDyR7XGWEA0GJTo?format=jpg&name=large), [Magnadramon BT2-039](https://world.digimoncard.com/images/cardlist/card/BT2-039.png), [Magnadramon (X Antibody) BT9-043](https://world.digimoncard.com/images/cardlist/card/BT9-043.png)

`digimon-gabumon.zip` contains seven Gabumon forms at the shared milestones. Both MetalGarurumon forms are Mega. Each form has two or three Working animations and a dedicated Tool animation. The Baby forms use two distinct acid-bubble patterns. [Skill effects and status pose preview](../../../docs/pet-design/gabumon-lineup.webp)

| Directory | Form | Working animations | Character reference |
| --- | --- | --- | --- |
| `0-punimon` | 布尼兽 | 酸性泡泡、酸性泡泡（连发） | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=punimon) |
| `1-tunomon` | 犄角兽 | 酸性泡泡、酸性泡泡（连发） | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=tunomon) |
| `2-gabumon` | 加布兽 | 爆炎火焰弹、碎裂爪、犄角冲刺 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=gabumon) |
| `3-garurumon` | 加鲁鲁兽 | 妖狐火焰、肩刃冲撞、扑咬 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=garurumon) |
| `4-weregarurumon` | 狼人加鲁鲁兽 | 恺撒锐爪、圆月踢、加鲁鲁踢 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=weregarrumon) |
| `5-metalgarurumon` | 钢铁加鲁鲁兽 | 冰狱冷冻气、加鲁鲁战斧、慈悲交错冷库 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=metalgarurumon) |
| `6-metalgarurumon-x` | 钢铁加鲁鲁兽（X抗体） | 金属风暴、冰狱冷冻气、加鲁鲁爆裂 | [Digimon Encyclopedia](https://digimon.net/reference_zh-CHS/detail.php?directory_name=metalgarurumon_x) |

The frames use original poses. Additional artwork helped check the pelt, shoulder blades, leg equipment and rotary cannon from different angles. [Gabumon EX1-011](https://world.digimoncard.com/images/cardlist/card/EX1-011.png), [Garurumon ST2-06](https://world.digimoncard.com/images/cardlist/card/ST2-06.png), [WereGarurumon ST2-08](https://world.digimoncard.com/images/cardlist/card/ST2-08.png), [MetalGarurumon (X Antibody) BT9-031](https://world.digimoncard.com/images/cardlist/card/BT9-031.png), [MetalGarurumon (X Antibody) EX5-026](https://world.digimoncard.com/images/cardlist/card/EX5-026.png)

Each stage directory contains `stage.json` and a lossless RGBA `spritesheet.webp`. The atlas has eight columns of `528 × 256` cells, with a `192 × 208` body anchor. Working skills rotate through rows 1 and 2, then through rows 9 and above. The core extracts and caches each active stage as an RGBA PNG under the local store's `pets/digimon/` directory.

