# Interface style fonts

Fonts used only by the Windows interface styles (`style-*.css`). Each style loads its faces on
demand, so the default style never downloads them. All are licensed under the SIL Open Font
License 1.1; the license text ships next to each family.

| File | Family | Style | Upstream | License |
|---|---|---|---|---|
| `Nunito-Variable.ttf` | Nunito | 液态玻璃 `glass` (large numerals, brand) | https://github.com/googlefonts/nunito | `OFL-Nunito.txt` |
| `JetBrainsMono-{Regular,Medium,SemiBold,Bold}.ttf` | JetBrains Mono | 指挥中心 `hud` (numerals, labels) | https://github.com/JetBrains/JetBrainsMono | `OFL-JetBrainsMono.txt` |
| `Geist-Variable.woff2`, `GeistMono-Variable.woff2` | Geist, Geist Mono | 控制台 `console` | https://github.com/vercel/geist-font | `OFL-Geist.txt` |
| `InterVariable.ttf` | Inter | 生命体征 `vitals` (Latin text and numerals) | https://github.com/rsms/inter | `OFL-Inter.txt` |

Chinese text in every style stays on the bundled HarmonyOS Sans SC (`../`).
