#!/usr/bin/env bash
# verify_gate.sh 차단 검증 시험.
# 정상 케이스 exit 0, 캡처 누락/미시험 문구 등 실패 케이스 non-zero 를 확인한다.
# 로그는 test-logs/ 에 남긴다.
set -u
cd "$(dirname "$0")"
GATE="./verify_gate.sh"
LOG_DIR="test-logs"
mkdir -p "$LOG_DIR"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

# 1x1 투명 PNG (실제 이미지 매직 바이트를 가진 최소 캡처 대용)
make_png() {
  printf '\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06\x00\x00\x00\x1f\x15\xc4\x89\x00\x00\x00\nIDATx\x9cc\x00\x01\x00\x00\x05\x00\x01\r\n-\xb4\x00\x00\x00\x00IEND\xaeB`\x82' > "$1"
}

# 정상 케이스 재료 만들기: $1=폴더
make_ok_case() {
  local d="$1"
  mkdir -p "$d/captures"
  make_png "$d/captures/desktop-home.png"
  make_png "$d/captures/mobile-home.png"
  (cd "$d/captures" && sha256sum desktop-home.png mobile-home.png) > "$d/capture_hashes.txt"
  cat > "$d/report.md" <<'EOF'
# 검증 보고서
- [x] 데스크톱 홈 화면 레이아웃 정상 (근거: desktop-home.png)
- [x] 모바일 홈 화면 레이아웃 정상 (근거: mobile-home.png)
EOF
}

pass=0; fail=0
run_case() { # $1=이름 $2=기대(exit0|nonzero) $3...=게이트 인자
  local name="$1" expect="$2"; shift 2
  local log="$LOG_DIR/$name.log"
  "$GATE" "$@" > "$log" 2>&1
  local code=$?
  echo "exit=$code" >> "$log"
  if { [ "$expect" = "exit0" ] && [ "$code" -eq 0 ]; } || \
     { [ "$expect" = "nonzero" ] && [ "$code" -ne 0 ]; }; then
    echo "[TEST][PASS] $name (exit=$code, 기대 $expect) — $log"
    pass=$((pass + 1))
  else
    echo "[TEST][FAIL] $name (exit=$code, 기대 $expect) — $log"
    fail=$((fail + 1))
  fi
}

# 1) 정상 케이스 → exit 0
make_ok_case "$WORK/ok"
run_case "01-ok" exit0 --dir "$WORK/ok" --report "$WORK/ok/report.md" --ui both

# 2) 캡처 누락 케이스 (모바일 캡처 삭제) → non-zero 차단
make_ok_case "$WORK/missing"
rm "$WORK/missing/captures/mobile-home.png"
run_case "02-missing-capture" nonzero --dir "$WORK/missing" --report "$WORK/missing/report.md" --ui both

# 3) 미시험 문구 포함 케이스 → non-zero 차단 (캡처·해시·매핑은 정상이어도 무조건 불합격)
make_ok_case "$WORK/forbidden"
printf -- '- [x] 결제 화면은 미시험 상태로 둠 (근거: desktop-home.png)\n' >> "$WORK/forbidden/report.md"
# 위 줄은 매핑 중복으로도 걸리므로, 금지 문구 단독 차단을 보려면 항목이 아닌 줄로도 확인한다
make_ok_case "$WORK/forbidden2"
printf '\n참고: 일부 항목은 미확인 상태입니다.\n' >> "$WORK/forbidden2/report.md"
run_case "03-forbidden-phrase" nonzero --dir "$WORK/forbidden" --report "$WORK/forbidden/report.md" --ui both
run_case "03b-forbidden-phrase-only" nonzero --dir "$WORK/forbidden2" --report "$WORK/forbidden2/report.md" --ui both

# 4) 해시 기록 누락 케이스 → non-zero 차단
make_ok_case "$WORK/nohash"
rm "$WORK/nohash/capture_hashes.txt"
run_case "04-missing-hash" nonzero --dir "$WORK/nohash" --report "$WORK/nohash/report.md" --ui both

# 5) 해시 불일치 케이스 (캡처 교체 후 기록 미갱신) → non-zero 차단
make_ok_case "$WORK/badhash"
printf 'tampered' >> "$WORK/badhash/captures/desktop-home.png"
run_case "05-hash-mismatch" nonzero --dir "$WORK/badhash" --report "$WORK/badhash/report.md" --ui both

# 6) 항목-캡처 매핑 위반 (근거 없는 항목) → non-zero 차단
make_ok_case "$WORK/nomap"
printf -- '- [x] 근거 캡처를 적지 않은 항목\n' >> "$WORK/nomap/report.md"
run_case "06-mapping-missing" nonzero --dir "$WORK/nomap" --report "$WORK/nomap/report.md" --ui both

echo "[TEST] 결과: 통과 $pass / 실패 $fail"
[ "$fail" -eq 0 ]
