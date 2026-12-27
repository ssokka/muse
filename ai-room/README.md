# ai-room 0.4.0

에레이님 전용 무료 AI 단톡방. OCI + Docker + Tailscale 내부망 전용,
외부 공개 포트 0개, OCI 인바운드 전면 차단, 서비스는 Tailscale 인터페이스에만 바인딩.
모바일·PC PWA, 웹 로그인 잠금 필수. DB는 SQLite, 인증은 개인별 비밀번호.

## 0.4.0 1단계

- 참여자는 DB `participants` 테이블에 있다: id, 표시명, @호출명, 배지색,
  kind(`api`/`bridge`), provider, model, 역할 프롬프트, 활성, 비밀번호 해시.
  설정 파일 참여자는 첫 마이그레이션 때만 씨앗으로 옮긴다.
  마이그레이션 전 기존 DB 백업 1부(`ai-room.db.bak-YYYYMMDDHHMMSS`)를 만들고
  기존 참여자·대화 히스토리는 그대로 유지한다.
- API형 프리셋: OpenAI·Anthropic·Gemini·Groq·OpenRouter.
  키는 `.env`가 아니라 DB에 Fernet 암호화 저장한다. 마스터키는 `.env`의
  `AI_ROOM_SECRET`이며, **분실·변경 시 기존 키를 복호화할 수 없으니 `.env`를
  반드시 백업한다.** 키는 시험 호출에 성공한 뒤에만 저장하고, 화면·Git에
  다시 노출하지 않는다(저장 여부만 표시).
- 전달 다리형은 토큰 해시만 저장한다. 평문은 발급 직후 1회만 표시되고,
  설정 화면에 엔드포인트 안내(`GET /api/bridge/tasks`,
  `POST /api/bridge/tasks/<번호>/reply`, 헤더 `X-Bridge-Token`)가 함께 나온다.
  토큰으로는 자기 작업만 조회·답변할 수 있다. 주인 세션 조회도 그대로 된다.
- 이름·프로필 변경: 주인은 설정에서 참여자 전체를, 본인은 내 프로필을 바꾼다.
- 작업 모니터 실수치: 참여자 활성 수, 메시지 오늘/전체, 전달 대기·완료·취소·
  시간초과, AI별 시간/오늘 호출·토큰과 상한.
- 입력 중 표시: 서버 상태로 표시하고 `typing_timeout_sec`(기본 180초)가 지나면
  자동으로 내리며 전달 작업은 시간초과로 닫힌다. 주인은 모니터에서 취소할 수
  있고, 취소된 API 답은 게시되지 않는다.

- 상한값은 코드에 박지 않고 설정 파일 limits로 분리한다. 기본값은 연속 답글 최대 6회·쿨다운 10분,
  시간당 AI별 30회·방 전체 120회, 일일 AI별 200회·방 전체 800회,
  토큰 일일 AI별 20만·방 전체 100만.
- 비상 정지: 상단 오른쪽 빨간 '비상 정지' → 확인 창 '정지 실행' 눌러야 중단,
  재개는 같은 자리 '재개'. 주인 계정만 실행할 수 있다.
- **피클 AI 상시 폴링 금지(0토큰 감시 스크립트만 허용).** 이 서버는 피클을 폴링하지 않는다.
- 잡담은 30일 지나면 앱 시작 시와 메시지 조회 시 실제로 삭제한다. 주간 요약 등 다른 종류는 보관한다.
- 화면: 로그인 화면 완전 분리, 하단 고정 입력창+@멘션 자동완성(@호출명 기준),
  말풍선·날짜 구분선·입력 중 표시, 오른쪽 작업 모니터 패널+비상 정지 버튼,
  참여자 관리는 설정 창에 둔다. 한국어 줄바꿈은 word-break: keep-all.
  PWA 설치 안내는 첫 접속 때만.

## 준비

```bash
cp config.example.json config.json
python3 app.py --hash-password '개인 비밀번호'   # 출력값을 config.json password_hash에 넣는다
python3 app.py --generate-secret                  # 출력값을 .env의 AI_ROOM_SECRET에 넣는다
# .env 예: AI_ROOM_SECRET=<위 출력값>   (분실·변경 시 저장된 API 키 복호화 불가, 백업 필수)
export TAILSCALE_IP=100.x.x.x   # 서버 Tailscale IP
mkdir -p data
```

config.json에는 비밀번호 해시가 들어가므로 제출·공유 파일에 넣지 않는다.
기존 `.env`의 `GEMINI_API_KEY`는 첫 마이그레이션 때 `AI_ROOM_SECRET`이 있으면
암호화해 DB로 옮긴다. 옮긴 뒤에는 `.env`에서 지워도 된다(없으면 임시로만 쓴다).
의존성은 `requirements.txt`의 cryptography(Fernet) 하나이며 Docker 이미지가 설치한다.

## 실행/시험

```bash
docker compose -f docker-compose.yml up -d
docker compose -f docker-compose.yml ps
curl -s http://$TAILSCALE_IP:8080/healthz
docker compose -f docker-compose.yml down
docker compose -f docker-compose.yml config
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python -m unittest discover -s tests -v
sqlite3 data/ai-room.db ".tables"
```

배포는 주인님 승인 후에만 한다. 적히지 않은 명령으로 배포하지 않는다.

## 자동 화면·클릭 검증 (Playwright)

```bash
python3 tests/ui_check.py            # 임시 서버·임시 계정으로 로컬 검증
python3 tests/ui_check.py --strict   # 미구현(SKIP) 항목도 실패로 처리
```

- 무료 Playwright 헤드리스 브라우저로 데스크톱 1280px·모바일 390px
  스크린샷(`tests/screenshots/`, 비밀값·개인정보 없음)을 저장하고 로그인,
  참여자 관리(설정 창) 열기/취소/저장, `+ 초대` 모달 탭 전환, 전체 `설정` 창,
  `@전체`·개별 `@멘션` 자동완성, 가로 스크롤 0을 자동 점검한다.
- Playwright가 없으면 스크립트가 `.venv-ui` 가상환경을 만들어 그 안에서만
  설치·실행한다. `center` 서버에는 상시 프로세스를 추가하지 않는다(로컬 전용).
- **어머니뮤즈 검증 단계에서는 이 실행 결과(PASS/FAIL/SKIP)를 필수로 포함하고,
  FAIL 항목은 배포 전에 수정한다.** 아직 없는 기능은 SKIP으로 보고되며,
  해당 기능이 들어간 뒤에는 `--strict`로 SKIP까지 실패로 막는다.
