#!/usr/bin/env bash
# verify_gate.sh — 배포·업로드 기계적 차단 하드 게이트 (ai-room, muse-tools 공통)
#
# 통과 조건 (하나라도 어기면 non-zero로 차단):
#   1. 검증 폴더 안에 실화면 캡처 이미지 파일이 존재한다.
#      UI 변경 시 --ui 인자로 지정한 데스크톱/모바일 해당분 캡처가 각각 존재한다.
#   2. 캡처 파일마다 sha256 해시 기록이 존재하고 실제 해시와 일치한다.
#   3. 검증 보고서에 미시험·미확인·코드 확인 위주·캡처 생략 문구가 있으면 무조건 불합격.
#   4. 검증 항목(체크리스트)마다 캡처 파일명 근거가 정확히 1개씩 1:1로 매핑된다.
#      (항목에 캡처 근거 없음/2개 이상, 같은 캡처를 여러 항목이 공유,
#       보고서가 참조하지 않은 캡처 파일 존재 → 모두 불합격)
#
# 사용법:
#   verify_gate.sh --dir <검증폴더> --report <보고서파일> [--ui desktop|mobile|both|none]
#                  [--captures <캡처폴더>] [--hash-file <해시기록파일>]
#
# 기본값:
#   --captures   <검증폴더>/captures 가 있으면 그 폴더, 없으면 <검증폴더> 자체
#   --hash-file  <검증폴더>/capture_hashes.txt (없으면 sha256sums.txt, hashes.sha256 순으로 탐색)
#   --ui         both (UI 변경이 없으면 none 을 명시해야 한다)
#
# 캡처 파일 규약:
#   - 확장자 png/jpg/jpeg/webp/gif, 실제 이미지 매직 바이트와 0바이트 아님을 검사한다.
#   - UI 캡처 파일명에는 desktop 또는 mobile 을 포함한다. 예: desktop-home.png
# 해시 기록 규약 (한 줄에 하나, sha256sum 형식):
#   <64자리 sha256>  <캡처 파일명>
# 보고서 규약:
#   - 검증 항목은 체크리스트 줄 "- [x] ..." 또는 "- [ ] ..." 로 적는다.
#   - 각 항목 줄에 근거 캡처 파일명을 정확히 1개 적는다.
#     예: - [x] 홈 화면 레이아웃 정상 (근거: desktop-home.png)
#
# 종료 코드: 0 통과 / 2 사용법·입력 오류 / 3 캡처 누락 / 4 해시 기록 문제
#            5 금지 문구 발견 / 6 항목-캡처 매핑 문제
set -u

VERIFY_DIR=""
REPORT=""
UI="both"
CAPTURES_DIR=""
HASH_FILE=""

usage() {
  sed -n '2,40p' "$0" | sed 's/^# \{0,1\}//'
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dir)       VERIFY_DIR="${2:-}"; shift 2 ;;
    --report)    REPORT="${2:-}"; shift 2 ;;
    --ui)        UI="${2:-}"; shift 2 ;;
    --captures)  CAPTURES_DIR="${2:-}"; shift 2 ;;
    --hash-file) HASH_FILE="${2:-}"; shift 2 ;;
    -h|--help)   usage; exit 0 ;;
    *) echo "[GATE][FAIL] 알 수 없는 인자: $1" >&2; usage >&2; exit 2 ;;
  esac
done

failures=0
fail_code=0
note_fail() { # $1=종료코드 $2=메시지
  echo "[GATE][FAIL] $2"
  failures=$((failures + 1))
  if [ "$fail_code" -eq 0 ]; then fail_code="$1"; fi
}
note_ok() { echo "[GATE][OK] $1"; }

# ---------- 입력 검사 ----------
if [ -z "$VERIFY_DIR" ] || [ -z "$REPORT" ]; then
  echo "[GATE][FAIL] --dir 와 --report 는 필수입니다." >&2
  usage >&2
  exit 2
fi
if [ ! -d "$VERIFY_DIR" ]; then
  echo "[GATE][FAIL] 검증 폴더가 없습니다: $VERIFY_DIR"
  exit 2
fi
if [ ! -f "$REPORT" ]; then
  echo "[GATE][FAIL] 검증 보고서가 없습니다: $REPORT"
  exit 2
fi
case "$UI" in
  desktop|mobile|both|none) ;;
  *) echo "[GATE][FAIL] --ui 값은 desktop|mobile|both|none 중 하나여야 합니다: $UI"; exit 2 ;;
esac

if [ -z "$CAPTURES_DIR" ]; then
  if [ -d "$VERIFY_DIR/captures" ]; then
    CAPTURES_DIR="$VERIFY_DIR/captures"
  else
    CAPTURES_DIR="$VERIFY_DIR"
  fi
fi
if [ ! -d "$CAPTURES_DIR" ]; then
  echo "[GATE][FAIL] 캡처 폴더가 없습니다: $CAPTURES_DIR"
  exit 3
fi

if [ -z "$HASH_FILE" ]; then
  for cand in "$VERIFY_DIR/capture_hashes.txt" "$VERIFY_DIR/sha256sums.txt" "$VERIFY_DIR/hashes.sha256"; do
    if [ -f "$cand" ]; then HASH_FILE="$cand"; break; fi
  done
fi

echo "[GATE] 검증 폴더: $VERIFY_DIR"
echo "[GATE] 보고서: $REPORT"
echo "[GATE] 캡처 폴더: $CAPTURES_DIR"
echo "[GATE] UI 대상: $UI"

# ---------- 1. 캡처 이미지 존재 ----------
# 캡처 후보 수집 (하위 폴더 포함, 파일명 기준)
mapfile -t CAPTURE_PATHS < <(find "$CAPTURES_DIR" -type f \( -iname '*.png' -o -iname '*.jpg' -o -iname '*.jpeg' -o -iname '*.webp' -o -iname '*.gif' \) | sort)

declare -A CAPTURE_SET=()   # 파일명 -> 경로
VALID_CAPTURES=()
for path in "${CAPTURE_PATHS[@]:-}"; do
  [ -n "$path" ] || continue
  name="$(basename "$path")"
  if [ -n "${CAPTURE_SET[$name]:-}" ]; then
    note_fail 3 "캡처 파일명이 중복됩니다(매핑 모호): $name"
    continue
  fi
  # 0바이트 검사
  if [ ! -s "$path" ]; then
    note_fail 3 "캡처 파일이 비어 있습니다: $name"
    continue
  fi
  # 이미지 매직 바이트 검사 (PNG/JPEG/GIF/WebP)
  magic="$(head -c 12 "$path" | od -An -tx1 | tr -d ' \n')"
  case "$magic" in
    89504e47*) ;;                       # PNG
    ffd8ff*) ;;                         # JPEG
    47494638*) ;;                       # GIF
    52494646????????57454250*) ;;       # WebP (RIFF....WEBP)
    *)
      note_fail 3 "이미지 파일이 아닙니다(매직 바이트 불일치): $name"
      continue
      ;;
  esac
  CAPTURE_SET["$name"]="$path"
  VALID_CAPTURES+=("$name")
done

if [ "${#VALID_CAPTURES[@]}" -eq 0 ]; then
  note_fail 3 "실화면 캡처 이미지 파일이 없습니다: $CAPTURES_DIR"
else
  note_ok "캡처 이미지 ${#VALID_CAPTURES[@]}개 확인: ${VALID_CAPTURES[*]}"
fi

# UI 변경 해당분 (desktop/mobile) 존재 검사
check_ui_target() { # $1=desktop|mobile
  local target="$1" found=0 name lower
  for name in "${VALID_CAPTURES[@]:-}"; do
    [ -n "$name" ] || continue
    lower="$(printf '%s' "$name" | tr '[:upper:]' '[:lower:]')"
    case "$lower" in *"$target"*) found=1 ;; esac
  done
  if [ "$found" -eq 0 ]; then
    note_fail 3 "UI 변경 해당분 캡처가 없습니다: 파일명에 '$target' 포함 캡처 필요"
  else
    note_ok "UI 캡처 존재: $target"
  fi
}
case "$UI" in
  desktop) check_ui_target desktop ;;
  mobile)  check_ui_target mobile ;;
  both)    check_ui_target desktop; check_ui_target mobile ;;
  none)    note_ok "UI 변경 없음(--ui none) — 데스크톱/모바일 캡처 요구 생략" ;;
esac

# ---------- 2. 캡처별 sha256 해시 기록 ----------
declare -A RECORDED_HASH=()
if [ -z "$HASH_FILE" ] || [ ! -f "$HASH_FILE" ]; then
  note_fail 4 "캡처 해시 기록 파일이 없습니다 (capture_hashes.txt 등): $VERIFY_DIR"
else
  echo "[GATE] 해시 기록: $HASH_FILE"
  while IFS= read -r line || [ -n "$line" ]; do
    # 빈 줄/주석 건너뜀
    case "$line" in ''|'#'*) continue ;; esac
    hash="$(printf '%s' "$line" | awk '{print $1}')"
    fname="$(printf '%s' "$line" | awk '{print $2}' | sed 's/^\*//')"
    fname="$(basename "$fname")"
    if ! printf '%s' "$hash" | grep -Eq '^[0-9a-fA-F]{64}$'; then
      note_fail 4 "해시 기록 형식이 잘못됐습니다: $line"
      continue
    fi
    RECORDED_HASH["$fname"]="$(printf '%s' "$hash" | tr '[:upper:]' '[:lower:]')"
  done < "$HASH_FILE"

  for name in "${VALID_CAPTURES[@]:-}"; do
    [ -n "$name" ] || continue
    recorded="${RECORDED_HASH[$name]:-}"
    if [ -z "$recorded" ]; then
      note_fail 4 "캡처 해시 기록이 없습니다: $name"
      continue
    fi
    actual="$(sha256sum "${CAPTURE_SET[$name]}" | awk '{print $1}')"
    if [ "$actual" != "$recorded" ]; then
      note_fail 4 "캡처 해시가 기록과 다릅니다: $name (기록 $recorded / 실제 $actual)"
    else
      note_ok "해시 일치: $name $actual"
    fi
  done
  # 기록에만 있고 실제 캡처가 없는 항목도 차단 (기록 위조/누락 방지)
  for name in "${!RECORDED_HASH[@]}"; do
    if [ -z "${CAPTURE_SET[$name]:-}" ]; then
      note_fail 4 "해시 기록에만 있고 캡처 파일이 없습니다: $name"
    fi
  done
fi

# ---------- 3. 보고서 금지 문구 (무조건 불합격) ----------
# 미시험 / 미확인 / 코드 확인 위주 / 캡처 생략 (+ 띄어쓰기 변형)
FORBIDDEN_RE='미시험|미확인|코드[[:space:]]*확인[[:space:]]*위주|캡처[[:space:]]*생략|스크린샷[[:space:]]*생략'
if grep -En "$FORBIDDEN_RE" "$REPORT" > /tmp/.verify_gate_forbidden.$$ 2>/dev/null; then
  while IFS= read -r hit; do
    note_fail 5 "보고서 금지 문구 발견(무조건 불합격): $hit"
  done < /tmp/.verify_gate_forbidden.$$
else
  note_ok "보고서 금지 문구 없음 (미시험/미확인/코드 확인 위주/캡처 생략)"
fi
rm -f /tmp/.verify_gate_forbidden.$$

# ---------- 4. 검증 항목 ↔ 캡처 파일명 1:1 매핑 ----------
declare -A CAPTURE_USED_BY=()  # 캡처 파일명 -> 항목 줄 번호
item_count=0
line_no=0
while IFS= read -r line || [ -n "$line" ]; do
  line_no=$((line_no + 1))
  # 체크리스트 항목만 검증 항목으로 본다: - [x] / - [ ] / * [x] 등
  if ! printf '%s' "$line" | grep -Eq '^[[:space:]]*[-*][[:space:]]+\[[ xX]\]'; then
    continue
  fi
  item_count=$((item_count + 1))

  # 이 항목 줄에서 캡처 파일명 후보 추출
  mapfile -t refs < <(printf '%s' "$line" | grep -Eo '[A-Za-z0-9._-]+\.(png|jpg|jpeg|webp|gif)' | sort -u)
  ref_count=0
  for r in "${refs[@]:-}"; do [ -n "$r" ] && ref_count=$((ref_count + 1)); done

  if [ "$ref_count" -eq 0 ]; then
    note_fail 6 "검증 항목에 캡처 파일명 근거가 없습니다 (보고서 ${line_no}행): $line"
    continue
  fi
  if [ "$ref_count" -gt 1 ]; then
    note_fail 6 "검증 항목에 캡처 근거가 ${ref_count}개입니다(1:1 위반, 보고서 ${line_no}행): $line"
    continue
  fi
  ref="${refs[0]}"
  if [ -z "${CAPTURE_SET[$ref]:-}" ]; then
    note_fail 6 "검증 항목이 참조한 캡처 파일이 없습니다 (보고서 ${line_no}행): $ref"
    continue
  fi
  if [ -n "${CAPTURE_USED_BY[$ref]:-}" ]; then
    note_fail 6 "캡처를 여러 검증 항목이 공유합니다(1:1 위반): $ref (보고서 ${CAPTURE_USED_BY[$ref]}행, ${line_no}행)"
    continue
  fi
  CAPTURE_USED_BY["$ref"]="$line_no"
  note_ok "항목-캡처 매핑: 보고서 ${line_no}행 ↔ $ref"
done < "$REPORT"

if [ "$item_count" -eq 0 ]; then
  note_fail 6 "보고서에 검증 항목(체크리스트)이 없습니다: $REPORT"
fi
# 어떤 항목도 참조하지 않은 캡처는 근거 없는 파일로 차단
for name in "${VALID_CAPTURES[@]:-}"; do
  [ -n "$name" ] || continue
  if [ -z "${CAPTURE_USED_BY[$name]:-}" ]; then
    note_fail 6 "어떤 검증 항목도 참조하지 않은 캡처 파일입니다(1:1 위반): $name"
  fi
done

# ---------- 판정 ----------
if [ "$failures" -gt 0 ]; then
  echo "[GATE][BLOCKED] 불합격 ${failures}건 — 배포·업로드 차단 (exit $fail_code)"
  exit "$fail_code"
fi
echo "[GATE][PASS] 모든 조건 통과 — 배포·업로드 허용 (exit 0)"
exit 0
