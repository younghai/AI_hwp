#!/usr/bin/env bash
# 서버에 결정적 샘플을 보내고 생성된 HWPX의 내용 품질을 검사한다.
# 검증 환경과 기존 생성 파일을 분리하려면 scripts/run-golden-isolated.sh를 사용한다.
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
CASES_DIR="$ROOT/testdata/golden"
SERVER_URL="${SERVER_URL:-http://127.0.0.1:8792}"
FILTER="${1:-}"
FAILED=0
TOTAL=0
PASSED=0

run_case() {
    local case_dir="$1"
    local name
    name="$(basename "$case_dir")"
    if [ -n "$FILTER" ] && [ "$name" != "$FILTER" ]; then return; fi
    local input_json="$case_dir/input.json"
    if [ ! -f "$input_json" ]; then return; fi

    local requires_converter
    requires_converter=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); print("1" if d["request"].get("requiresConverter") else "")' "$input_json")
    if [ -n "$requires_converter" ] && { [ ! -f "$ROOT/vendor/hwpconverter/hwpConverter.jar" ] || ! java -version >/dev/null 2>&1; }; then
        echo "  ⊘ $name — converter 없음, 스킵"
        return
    fi

    TOTAL=$((TOTAL + 1))
    echo "── case: $name ──"
    local tmp
    tmp="$(mktemp -d)"

    local title toc sections diagrams template doctype docfields
    title=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["request"]["title"])' "$input_json")
    toc=$(python3 -c 'import json,sys; print("\n".join(json.load(open(sys.argv[1]))["request"]["toc"]))' "$input_json")
    sections=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["request"]["sections"], ensure_ascii=False))' "$input_json")
    diagrams=$(python3 -c 'import json,sys; print(json.dumps(json.load(open(sys.argv[1]))["request"].get("diagrams", []), ensure_ascii=False))' "$input_json")
    template=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["request"]["templateRelPath"])' "$input_json")
    doctype=$(python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["request"].get("docType", ""))' "$input_json")
    docfields=$(python3 -c 'import json,sys; v=json.load(open(sys.argv[1]))["request"].get("docFields"); print(json.dumps(v, ensure_ascii=False) if v else "")' "$input_json")

    local extra_args=()
    [ -n "$doctype" ] && extra_args+=(-F "docType=$doctype")
    [ -n "$docfields" ] && extra_args+=(-F "docFields=$docfields")
    for png in "$case_dir"/diagram-*.png; do
        if [ -f "$png" ]; then
            local filename
            filename="$(basename "$png")"
            extra_args+=(-F "diagramImages=@$png;filename=$filename;type=image/png")
        fi
    done

    if ! curl --fail-with-body -sS -X POST "$SERVER_URL/api/export-hwpx" \
        -F "title=$title" -F "toc=$toc" -F "sections=$sections" \
        -F "diagrams=$diagrams" -F "sourceMode=hwpx-template" \
        ${extra_args[@]+"${extra_args[@]}"} -F "sourceFile=@$ROOT/$template" > "$tmp/resp.json"; then
        echo "  ✗ API 요청 실패 ($tmp)"
        cat "$tmp/resp.json"
        FAILED=$((FAILED + 1))
        return
    fi

    local url
    if ! url=$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1])); assert d.get("ok"); print(d["downloadUrl"])' "$tmp/resp.json"); then
        echo "  ✗ API 응답 실패 ($tmp)"
        FAILED=$((FAILED + 1))
        return
    fi
    if ! curl -fsS "$SERVER_URL$url" -o "$tmp/out.hwpx"; then
        echo "  ✗ 다운로드 실패 ($tmp)"
        FAILED=$((FAILED + 1))
        return
    fi
    if python3 "$ROOT/testdata/grade_hwpx.py" "$input_json" "$tmp/resp.json" "$tmp/out.hwpx"; then
        PASSED=$((PASSED + 1))
    else
        FAILED=$((FAILED + 1))
        echo "  재현 자료: $tmp"
    fi
}

echo "=== Golden document quality ==="
echo "server: $SERVER_URL"
for case_dir in "$CASES_DIR"/*/; do
    [ -d "$case_dir" ] && run_case "$case_dir"
done

echo "실행 ${TOTAL}건, 통과 ${PASSED}건, 실패 ${FAILED}건"
if [ "$TOTAL" -eq 0 ] || [ "$FAILED" -ne 0 ]; then exit 1; fi
