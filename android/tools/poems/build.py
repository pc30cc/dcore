#!/usr/bin/env python3
"""Writes the poems the app carries (app/src/main/assets/poems) out of the Ganjoor corpus.

    python3 build.py <corpus.csv>

The corpus: https://huggingface.co/datasets/mabidan/ganjoor (train.csv, CC BY 4.0; columns id, poem, poet, cat, text).
hafez.txt: the 495 ghazals in the order of the Qazvini and Ghani edition, one to a line, its half-lines apart by a tab.
couplets.txt: poet, first and second half of the couplets named in CHOSEN, apart by tabs. Two phones choose the same
couplet for a match out of this file, so a line in it is never changed or taken away; new ones may be added.
"""
import csv
import pathlib
import re
import sys

OUT = pathlib.Path(__file__).resolve().parents[2] / "app/src/main/assets/poems"

CHOSEN = """
حافظ|در ازل پرتو حسنت ز تجلی دم زد
حافظ|گفتم غم تو دارم
حافظ|هرگز نمیرد آن که دلش زنده شد به عشق
حافظ|از صدای سخن عشق ندیدم
حافظ|درخت دوستی بنشان
حافظ|یک قصه بیش نیست غم عشق
حافظ|خوش است خلوت اگر یار
حافظ|روی خوبت آیتی از لطف
حافظ|دل می رود ز دستم
حافظ|صبا به لطف بگو
حافظ|آسایش دو گیتی
حافظ|رسید مژده که ایام غم
حافظ|نفس باد صبا مشک فشان
حافظ|اگر آن ترک شیرازی
حافظ|حسنت به اتفاق
حافظ|خیال روی تو در هر طریق
حافظ|دوش در حلقه ما قصه
حافظ|منم که شهره شهرم
حافظ|وفا کنیم و ملامت
حافظ|سحرم دولت بیدار به بالین
حافظ|روشن از پرتو رویت
حافظ|تاب بنفشه می دهد
حافظ|جمالت آفتاب هر نظر باد
سعدی|به جهان خرم از آنم
سعدی|هزار جهد بکردم
سعدی|وقتی دل سودایی
سعدی|گفته بودم چو بیایی
سعدی|شب عاشقان بی دل
سعدی|بگذار تا مقابل روی تو
سعدی|تو از هر در که
سعدی|من بی مایه که باشم
سعدی|هر که سودای تو دارد
سعدی|از هر چه می رود سخن دوست
سعدی|خوشتر از دوران عشق
سعدی|سخن عشق تو بی
سعدی|ای نفس خرم باد صبا
سعدی|دیدار یار غایب
سعدی|مرا تو غایت مقصودی
مولانا|بنمای رخ که باغ
مولانا|مرده بدم زنده شدم
مولانا|بیا بیا دلدار من
مولانا|بی همگان به سر شود
مولانا|خنک آن دم که نشینیم
مولانا|تو مرا جان و جهانی
مولانا|پس زبان محرمی
مولانا|یار مرا غار مرا
مولانا|از محبت تلخ ها شیرین
مولانا|دلا نزد کسی بنشین
مولانا|امروز خندانیم
مولانا|در این خاک در این خاک
مولانا|عاشق شده ای ای دل
مولانا|زهی عشق زهی عشق
مولانا|آب زنید راه را
مولانا|عید آمد و عید آمد
باباطاهر|چه خوش بی مهربانی
باباطاهر|به صحرا بنگرم
باباطاهر|دلی دیرم خریدار
باباطاهر|خوش آن ساعت که
باباطاهر|نسیمی کز بن
خیام|این قافله عمر
خیام|برخیز و مخور غم
خیام|بر چهره گل نسیم
"""

# The corpus joins or parts a few words its other lines write properly.
SPELLING = {
    "تلخها": "تلخ\u200cها", "مسها": "مس\u200cها", "شده ای ای دل": "شده\u200cای ای دل", "می کنم": "می\u200cکنم",
    "آنساعت": "آن ساعت", "روح پرور": "روح\u200cپرور", "چهرۀ": "چهرهٔ", "یکسر مهربانی": "یک سر مهربانی",
}


def clean(line: str) -> str:
    line = re.sub(r"\s+", " ", line.replace("\u00a0", " ")).strip()
    # A half space beside a space is a slip; the space is what was meant («چه خوش بی مهربانی»).
    return re.sub("\u200c* +\u200c*", " ", line)


def bare(line: str) -> str:
    """The letters alone, so a couplet is found however it is vowelled or spaced."""
    line = re.sub("[\u064b-\u065f\u0670\u200c]", "", line)
    return re.sub("[^\u0621-\u06cc]", "", line.translate(str.maketrans("آأإئؤۀيك", "ااایوهیک")))


def main(source: str) -> None:
    csv.field_size_limit(10**9)
    poems = []
    with open(source, encoding="utf-8", newline="") as file:
        for row in csv.DictReader(file):
            lines = [clean(x) for x in row["text"].split("\n") if x.strip()]
            poems.append((int(row["id"]), row["poet"], row["cat"], lines))
    poems.sort()

    ghazals = [lines for _, poet, cat, lines in poems if poet == "حافظ" and cat == "غزلیات"]
    assert len(ghazals) == 495 and all(len(g) % 2 == 0 for g in ghazals)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "hafez.txt").write_text("".join("\t".join(g) + "\n" for g in ghazals), encoding="utf-8")

    found = []
    for wish in CHOSEN.strip().split("\n"):
        poet, start = wish.split("|")
        pairs = ((x[i], x[i + 1]) for _, p, _, x in poems if p == poet for i in range(0, len(x) - 1, 2))
        first, second = next((pair for pair in pairs if bare(pair[0]).startswith(bare(start))), (None, None))
        if first is None:
            sys.exit(f"not found: {wish}")
        for wrong, right in SPELLING.items():
            first, second = first.replace(wrong, right), second.replace(wrong, right)
        found.append(f"{poet}\t{first}\t{second}\n")
    (OUT / "couplets.txt").write_text("".join(found), encoding="utf-8")
    print(len(ghazals), "ghazals,", len(found), "couplets")


if __name__ == "__main__":
    main(sys.argv[1])
