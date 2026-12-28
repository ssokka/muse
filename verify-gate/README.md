# verify_gate.sh — 배포·업로드 기계적 차단 하드 게이트

ai-room, muse-tools를 포함해 **새로 만드는 모든 프로젝트에도
`verify_gate.sh`와 이슈 보고 규칙을 동일하게 적용한다.** 검증이 실화면 캡처
근거를 갖추지 못하면 배포·업로드 단계에서 기계적으로 차단한다.
통과 시 `exit 0`, 실패 시 non-zero.

- 배포·업로드할 때마다 `[pending]` 이슈 보고를 올리고, `verify_gate exit 0`
  결과와 캡처 파일명·해시 요약을 함께 적는다. muse-tools도 동일하다.
  테스트 전용이라 생략할 때는 사전 규칙을 명시한다.

## 통과 조건 (하나라도 어기면 차단)

1. **캡처 존재**: 검증 폴더 안에 실화면 캡처 이미지(png/jpg/jpeg/webp/gif,
   실제 이미지 매직 바이트 검사, 0바이트 불가)가 있다.
   UI 변경 시 `--ui` 인자로 지정한 데스크톱/모바일 해당분 캡처가 각각 있다.
   캡처 파일명에는 `desktop` 또는 `mobile` 을 포함한다. 예: `desktop-home.png`
2. **해시 기록**: 캡처 파일마다 sha256 해시 기록이 있고 실제 해시와 일치한다.
   기록에만 있고 파일이 없는 항목도 차단한다.
3. **금지 문구**: 검증 보고서에 `미시험`, `미확인`, `코드 확인 위주`,
   `캡처 생략`(띄어쓰기 변형 포함) 문구가 있으면 무조건 불합격이다.
4. **1:1 매핑**: 검증 항목(체크리스트 `- [x] ...`)마다 캡처 파일명 근거가
   정확히 1개씩 매핑된다. 근거 없음/2개 이상/같은 캡처 공유/참조 없는 캡처는 차단한다.

## 사용법

```bash
./verify_gate.sh --dir <검증폴더> --report <보고서파일> [--ui desktop|mobile|both|none]
                 [--captures <캡처폴더>] [--hash-file <해시기록파일>]
```

- `--ui` 기본값 `both`. UI 변경이 없을 때만 `none` 을 명시한다.
- 캡처 폴더 기본값: `<검증폴더>/captures` 가 있으면 그 폴더, 없으면 검증 폴더 자체.
- 해시 기록 기본값: `<검증폴더>/capture_hashes.txt`
  (없으면 `sha256sums.txt`, `hashes.sha256` 순으로 탐색).

### 폴더 규약 예시

```
verify/
  report.md
  capture_hashes.txt
  captures/
    desktop-home.png
    mobile-home.png
```

`capture_hashes.txt` (sha256sum 형식, 한 줄에 하나):

```
<64자리 sha256>  desktop-home.png
<64자리 sha256>  mobile-home.png
```

생성: `cd verify/captures && sha256sum *.png > ../capture_hashes.txt`

`report.md` (항목마다 근거 캡처 1개):

```markdown
- [x] 데스크톱 홈 화면 레이아웃 정상 (근거: desktop-home.png)
- [x] 모바일 홈 화면 레이아웃 정상 (근거: mobile-home.png)
```

### 배포·업로드 스크립트에 거는 법

```bash
./verify_gate.sh --dir verify --report verify/report.md --ui both || exit 1
# 여기부터 배포·업로드
```

## 종료 코드

| 코드 | 의미 |
|---|---|
| 0 | 통과 |
| 2 | 사용법·입력 오류 |
| 3 | 캡처 누락 (UI 해당분 포함) |
| 4 | 해시 기록 누락·불일치 |
| 5 | 보고서 금지 문구 발견 |
| 6 | 항목-캡처 1:1 매핑 위반 |

여러 조건이 동시에 어긋나면 전부 출력하고, 종료 코드는 처음 걸린 조건의 코드를 쓴다.

## 시험

```bash
./run_tests.sh
```

정상 케이스 exit 0, 캡처 누락·미시험/미확인 문구·해시 기록 누락·해시 불일치·
매핑 위반 케이스 non-zero 차단을 실제로 실행해 확인한다. 로그는 `test-logs/` 에 남는다.
