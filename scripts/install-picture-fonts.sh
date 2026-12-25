#!/usr/bin/env bash
# Installs the Tamil fonts the picture jobs draw with (#362): Noto Sans Tamil Regular and Bold and the Supplement,
# fetched at a pinned googlefonts/noto-fonts commit and sha256 checked, into a vern-owned folder
# ($VERN_PICTURE_FONTS, default ~/.cache/vern-picture-fonts) with a fontconfig file there (fonts.conf) that includes the
# system config and rejects the distro's older Noto Sans Tamil and the serif ones. Only the processes that take pictures
# use it (scripts/picture-fonts.mjs sets FONTCONFIG_FILE); nothing under ~/.config or ~/.fonts is touched.
set -euo pipefail
commit=ffebf8c1ee449e544955a7e813c54f9b73848eac
dest="${VERN_PICTURE_FONTS:-$HOME/.cache/vern-picture-fonts}"
mkdir -p "$dest"
while read -r sum dir name; do
  curl -fsSL --retry 4 --retry-delay 2 --retry-all-errors -o "$dest/$name" "https://github.com/googlefonts/noto-fonts/raw/$commit/hinted/ttf/$dir/$name"
  echo "$sum  $dest/$name" | sha256sum -c -
done <<'LIST'
6532db33b8b264abe3a098a40619feb489b5ddf5ab1d2b46e72b51eeb548001b NotoSansTamil NotoSansTamil-Regular.ttf
61ccb56bafc7f8316644b91a91ebb3a878c238238ac14cb6ea2f19fa01e9d504 NotoSansTamil NotoSansTamil-Bold.ttf
e7f5307084847dae76c370f9fcee88a0721924acb5d25ee05c078c0e162656ba NotoSansTamilSupplement NotoSansTamilSupplement-Regular.ttf
2f20d41cb336beaab6491f402311f259d0a09261cd11e4109063cc551c5fd91b NotoSansGrantha NotoSansGrantha-Regular.ttf
LIST
sed "s|@FONT_DIR@|$dest|g" "$(dirname "$0")/../.github/picture-fonts.conf" >"$dest/fonts.conf"
export FONTCONFIG_FILE="$dest/fonts.conf"
fc-cache -f "$dest"
fc-list :lang=ta family style file | sort
fc-match -s "sans-serif:lang=ta" family style file | head -3
