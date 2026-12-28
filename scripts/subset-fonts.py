"""把字型縮成只含介面用到的字，輸出 woff2。介面新增中文字後需要重跑。

用法：python scripts/subset-fonts.py <jf-openhuninn-2.1.ttf> [Fredoka-Variable.ttf]
Fredoka 只有英文和數字，不會因為新增中文字而改變，可以省略。
需要：pip install fonttools brotli
"""

import pathlib
import sys

from fontTools import subset
from fontTools.ttLib import TTFont

root = pathlib.Path(__file__).resolve().parent.parent
# 遊戲實驗室（lab.html）用系統字型，它的文字不必放進來
LAB = {"lab.ts", "lab-link.ts", "lab-number.ts", "lab-thinking.ts", "numbered.ts", "referee.ts", "thinking.ts"}
sources = [p for p in (root / "src").rglob("*.ts") if p.name not in LAB]
text = "".join(p.read_text(encoding="utf-8") for p in sources)
latin = "".join(map(chr, range(0x20, 0x7F))) + "×–"


def build(source: str, chars: str, target: str, rename: str | None = None) -> None:
    options = subset.Options(flavor="woff2", layout_features=["*"], name_IDs=["*"])
    font = TTFont(source)
    subsetter = subset.Subsetter(options)
    subsetter.populate(text=chars)
    subsetter.subset(font)
    if rename:  # OFL 保留字型名稱：修改版必須改名
        for record in font["name"].names:
            if record.nameID in (1, 3, 4, 16):
                record.string = rename
            elif record.nameID == 6:
                record.string = rename.replace(" ", "")
    font.flavor = "woff2"
    out = root / "src" / "assets" / target
    font.save(out)
    print(target, out.stat().st_size // 1024, "KB")


build(sys.argv[1], "".join(sorted({c for c in text if ord(c) > 0x7F})), "hue-round-tc.woff2", "Hue Round TC")
if len(sys.argv) > 2:
    build(sys.argv[2], latin, "fredoka.woff2")
