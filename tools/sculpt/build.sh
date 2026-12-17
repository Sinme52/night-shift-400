#!/bin/bash
# 全車（または指定した車）を書き出して Blender で作り込み、js/gfx/sculpt/ に置く。
#   tools/sculpt/build.sh [車ID...]
# 先に別の端末で `npm start`。PYTHON に bpy（Blender 5.x）の入った Python を指定する。
set -e
cd "$(dirname "$0")/../.."
PY=${PYTHON:-python3}
TMP=${SCULPT_TMP:-build/sculpt}
IDS=${@:-suzume kazami hayate mikado shirasagi homura ibuki shinonome otori kurogane brawler stahl}
node tools/sculpt/export.cjs "$TMP" $IDS > /dev/null
mkdir -p js/gfx/sculpt
for id in $IDS; do
  "$PY" tools/sculpt/sculpt.py "$TMP/$id.json" "js/gfx/sculpt/$id.js" 2>&1 | grep -E "^$id:|Error|Traceback" || true
done
