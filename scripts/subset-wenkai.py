# 把霞鹜文楷裁成常用字的 woff2：GB2312 的 6763 个汉字、标点、拉丁字母、假名。
# 用法：python3 -I subset_font.py <LXGWWenKai-Regular.ttf> <out.woff2>
import sys
from fontTools import subset
from fontTools.ttLib import TTFont

src, out = sys.argv[1], sys.argv[2]

chars = set()
# ASCII 与常用西文标点
chars.update(range(0x20, 0x7F))
chars.update(range(0xA0, 0x100))
# 通用标点、省略号、破折号、引号
chars.update(range(0x2010, 0x2028))
chars.update(range(0x2030, 0x205F))
# 中日韩标点、全角形式
chars.update(range(0x3000, 0x3040))
chars.update(range(0xFF00, 0xFFF0))
# 假名（作品原名、台词里的日文）
chars.update(range(0x3040, 0x3100))
# 常用符号：箭头、数学、几何、星与音符
for start, end in ((0x2190, 0x21FF), (0x2200, 0x2270), (0x25A0, 0x2600), (0x2600, 0x2670)):
    chars.update(range(start, end))
# GB2312 两级汉字
for high in range(0xB0, 0xF8):
    for low in range(0xA1, 0xFF):
        try:
            chars.add(ord(bytes([high, low]).decode('gb2312')))
        except UnicodeDecodeError:
            pass
# 常见的 GB2312 之外的字（人名、网络用语、繁体里最常见的几个）
chars.update(map(ord, '啰嗯噢呣唔喵咩嘤嘞哒啾咕叽咔嗷嚯呃喔唷吖囧槑怼撸瞅甭嘚瑟搁杵薅蹭掰忒倆們這個說話時間為來對過還會沒樣麼愛國學開關門見聽讀書寫長東車馬魚鳥龍鳳雲電風飛體頭發點萬與無業區當從後進種動經現實問題機氣'))

options = subset.Options()
options.flavor = 'woff2'
options.hinting = False
options.desubroutinize = True
options.layout_features = ['kern', 'liga', 'calt', 'locl', 'ccmp', 'mark', 'mkmk']
options.name_IDs = ['*']
options.notdef_outline = True
options.drop_tables += ['DSIG', 'vhea', 'vmtx', 'VORG']

font = TTFont(src)
subsetter = subset.Subsetter(options)
subsetter.populate(unicodes=sorted(chars))
subsetter.subset(font)
font.flavor = 'woff2'
font.save(out)
cmap = font.getBestCmap()
print('glyphs', len(font.getGlyphOrder()), 'codepoints', len(cmap))
