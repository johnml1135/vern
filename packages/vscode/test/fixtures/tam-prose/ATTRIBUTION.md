# Tamil prose fixture: sources, licences and changes

About 4,900 words of ordinary modern Tamil, for timing and quality checks (issue #338). These files are test data. They
are **not** part of Vern's MIT-licensed code, they are **not** shipped in the extension (`packages/vscode/.vscodeignore`
leaves out everything but the built output, and the package job's `scripts/check-vsix-contents.mjs` lists every file of
the built `.vsix` against what the build wrote, so a stray fixture fails it), and they stay under the licence below: **Creative Commons Attribution-ShareAlike 4.0 International (CC BY-SA 4.0)**,
<https://creativecommons.org/licenses/by-sa/4.0/>. Anyone who copies or changes them must keep this notice and share
alike under the same licence. Rebuild them with `node scripts/fetch-tam-prose.mjs` (`--check` compares a fresh build).

## Sources

| File | Source | Licence | Changes |
|---|---|---|---|
| `ruth.txt` | Book of Ruth (ரூத்), Open Indian Tamil Contemporary Version (`tamtcv`), Biblica, Inc., copyright 2005, 2020, 2022; <https://ebible.org/tamtcv/copyright.htm>; file `09-RUTtamtcv.usfm` of <https://ebible.org/Scriptures/tamtcv_usfm.zip> (sha256 `71d70e98c00e52ecb85c0bc953fe1fccf49300daa3b4919ccafdc1db22010a4d`) | CC BY-SA 4.0 | USFM markers, headings, chapter and verse numbers and footnotes removed; one verse or poetry line per line |
| `jonah.txt` | Book of Jonah (யோனா), same version; file `33-JONtamtcv.usfm` | CC BY-SA 4.0 | same |
| `wiki-thanjavur.txt` | Tamil Wikipedia, "தஞ்சாவூர்", <https://ta.wikipedia.org/wiki/தஞ்சாவூர்>, revision 4758020 | CC BY-SA 4.0 | plain-text extract; headings, lists and sections from "இதனையும் காண்க" on removed; short lines removed |
| `wiki-thiruvalluvar.txt` | Tamil Wikipedia, "திருவள்ளுவர்", <https://ta.wikipedia.org/wiki/திருவள்ளுவர்>, revision 4676591 | CC BY-SA 4.0 | same |
| `wiki-pongal.txt` | Tamil Wikipedia, "தைப்பொங்கல்", <https://ta.wikipedia.org/wiki/தைப்பொங்கல்>, revision 4596466 | CC BY-SA 4.0 | same |

Authors of the Wikipedia articles are listed in each article's history (`?action=history`). Wikipedia's own licence is
CC BY-SA 4.0 (`siteinfo` rightsinfo of ta.wikipedia.org, checked 2026-12-14).

## Biblica trademark

The Biblica text is licensed CC BY-SA 4.0, and its copyright page asks that a copy that is modified drops the Biblica®
trademark. These two files are modified (markers and numbers removed), so they carry no Biblica® mark: the name appears
only here, as the copyright holder, "Biblica, Inc.". The text is the Open Indian Tamil Contemporary Version, not an
official Biblica edition.

## Licence check

Vern's repository is MIT. Shipping a CC BY-SA 4.0 data folder next to MIT code is fine as separate, marked data: the
share-alike condition covers these files (and any adaptation of them), not the code that reads them. For that reason
the folder carries its own notice (this file) and is kept out of the `.vsix`, so `THIRD-PARTY-NOTICES.md` (the list of what ships) does not need it.
