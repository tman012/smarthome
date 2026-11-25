#!/bin/sh
# Subsets static Inter faces to Latin for public/fonts. Needs fonttools and brotli.
#   tools/subset-inter.sh /path/to/dir-with-Inter-*.ttf
set -e
src="${1:?directory with Inter-Regular.ttf, Inter-Medium.ttf, Inter-SemiBold.ttf, Inter-Bold.ttf}"
out="$(dirname "$0")/../public/fonts"
for w in Regular Medium SemiBold Bold; do
  python3 -m fontTools.subset "$src/Inter-$w.ttf" --flavor=woff2 --layout-features='*' \
    --unicodes='U+0020-007E,U+00A0-00FF,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2022,U+2026,U+2212' \
    --output-file="$out/Inter-$w.woff2"
done

# The clock digits use Inter Light (the static set above has no 300 weight); take it from @fontsource/inter:
#   python3 -m fontTools.subset node_modules/@fontsource/inter/files/inter-latin-300-normal.woff2 --flavor=woff2 \
#     --layout-features='*' --unicodes='U+0030-003A' --output-file=public/fonts/Inter-Light-digits.woff2
