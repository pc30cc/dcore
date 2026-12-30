#!/usr/bin/env python3
"""Keeps what the panel says today for the next build: the control centre's values and the panel's own words.

    python3 arrange.py <brand folder> [--api https://api.example.com]

Reads the brand's own public configuration (`GET /v1/config`, once for each of its stores and languages) and writes
<brand folder>/arranged.json. The build carries it (app/build.gradle.kts), and a phone that has never heard from the
server starts with it, so the first look is the one the panel has, on the slowest line too. Nothing else is kept: what
belongs to a day (maintenance, the lowest version, offers, festivals, announcements) is only ever said by the server.

Run it before a release is built; without the file the app starts as it is written.
"""
import argparse
import json
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

STORES = ("bazaar", "play")


def answer(api, store, version, locale):
    query = urllib.parse.urlencode({"store": store, "locale": locale})
    # A name of its own: some fronts turn Python's away.
    headers = {"X-Client": f"{store}/{version}", "Accept": "application/json", "User-Agent": "arrange/1"}
    request = urllib.request.Request(f"{api}/v1/config?{query}", headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=20) as response:
            said = json.load(response)
    except (urllib.error.URLError, ValueError) as problem:
        sys.exit(f"arrange: {api} did not answer for {store}, {locale}: {problem}")
    controls, strings = said.get("controls"), said.get("strings", {})
    if not isinstance(controls, dict) or not isinstance(strings, dict) or not all(isinstance(text, str) for text in strings.values()):
        sys.exit(f"arrange: the answer for {store}, {locale} has no control centre in it (an older server?); nothing was written")
    return controls, strings


def main():
    options = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    options.add_argument("folder", type=pathlib.Path, help="the brand's folder, with its brand.json")
    options.add_argument("--api", help="another address of the API than the brand's own")
    asked = options.parse_args()

    brand = json.loads((asked.folder / "brand.json").read_text("utf-8"))
    api = (asked.api or f"https://{brand['domains']['api']}").rstrip("/")
    stores = [store for store in STORES if store in brand.get("stores", STORES)]
    version = brand.get("android", {}).get("versionCode", 1)

    controls, strings = None, {}
    for store in stores:
        for locale in brand.get("locales", ["en", "fa", "tr"]):
            now, said = answer(api, store, version, locale)
            if controls is not None and now != controls:
                sys.exit("arrange: the panel was changed while it was read; run it again")
            controls = now
            strings.setdefault(store, {})[locale] = said

    out = asked.folder / "arranged.json"
    before = json.loads(out.read_text("utf-8")) if out.is_file() else {}
    whole = {"controls": controls, "strings": strings}
    out.write_text(json.dumps(whole, ensure_ascii=False, indent=2, sort_keys=True) + "\n", "utf-8")
    texts = ", ".join(f"{store}/{locale} {len(said)}" for store, all_of in strings.items() for locale, said in all_of.items())
    print(f"arrange: {out} {'is as it was' if before == whole else 'was written'} ({len(controls)} controls; texts: {texts})")


if __name__ == "__main__":
    main()
