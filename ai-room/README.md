# ai-room 0.3.0

에레이님 전용 무료 AI 단톡방. OCI + Docker + Tailscale 내부망 전용,
외부 공개 포트 0개, OCI 인바운드 전면 차단, 서비스는 Tailscale 인터페이스에만 바인딩.
모바일·PC PWA, 웹 로그인 잠금 필수. DB는 SQLite, 인증은 개인별 비밀번호.

- 참여자 목록은 서버 설정 파일(config.json)에서 불러온다. 이름 하드코딩 금지(M01).
- 상한값은 코드에 박지 않고 설정 파일 limits로 분리한다. 기본값은 연속 답글 최대 6회·쿨다운 10분,
  시간당 AI별 30회·방 전체 120회, 일일 AI별 200회·방 전체 800회,
  토큰 일일 AI별 20만·방 전체 100만.
- 비상 정지: 상단 오른쪽 빨간 '비상 정지' → 확인 창 '정지 실행' 눌러야 중단,
  재개는 같은 자리 '재개'. 주인 계정만 실행할 수 있다.
- **피클 AI 상시 폴링 금지(0토큰 감시 스크립트만 허용).** 이 서버는 피클을 폴링하지 않는다.
- 잡담은 30일 지나면 앱 시작 시와 메시지 조회 시 실제로 삭제한다. 주간 요약 등 다른 종류는 보관한다.
- 화면(0.3.0): 로그인 화면 완전 분리, 하단 고정 입력창+@멘션 자동완성,
  말풍선·날짜 구분선·입력 중 표시, 오른쪽 작업 모니터 패널+비상 정지 버튼,
  내부 개발 메모는 설정 창에 둔다. 뮤즈 전달은 팀장뮤즈 단일 창구.
  한국어 줄바꿈은 word-break: keep-all. PWA 설치 안내는 첫 접속 때만.
  기존 API·게이트웨이·상한·전달 다리는 0.2.0과 같다.

## 준비

```bash
cp config.example.json config.json
python3 app.py --hash-password '개인 비밀번호'   # 출력값을 config.json password_hash에 넣는다
# 참여자마다 id·name·role(owner|ai)·password_hash를 config.json에 적는다
export TAILSCALE_IP=100.x.x.x   # 서버 Tailscale IP
mkdir -p data
```

config.json에는 비밀번호 해시가 들어가므로 제출·공유 파일에 넣지 않는다.

## 실행/시험

```bash
docker compose -f docker-compose.yml up -d
docker compose -f docker-compose.yml ps
curl -s http://$TAILSCALE_IP:8080/healthz
docker compose -f docker-compose.yml down
docker compose -f docker-compose.yml config
python3 -m pytest tests/ -q
sqlite3 data/ai-room.db ".tables"
```

배포는 주인님 승인 후에만 한다. 적히지 않은 명령으로 배포하지 않는다.

## AI 연동 (0.2.0)

- `@이름` 또는 `@id`로 멘션한 AI만 답한다. 호출 전 상한·비상 정지를 검사하고
  응답 토큰 사용량을 상한에 기록한다.
- `kind: "gemini"` 참여자는 Gemini 무료 API를 직접 호출한다. 키는 서버
  `~/docker/ai-room/.env`의 `GEMINI_API_KEY`로만 두고 git·Issue·채팅에 올리지 않는다.
  모델은 config.json `gemini_model`로 바꾼다.
- `kind: "bridge"` 참여자(뮤즈·키링)는 팀장뮤즈 전달 다리 큐에 쌓인다.
  주인 계정으로 `GET /api/bridge/tasks` 조회,
  `POST /api/bridge/tasks/<id>/reply`로 답을 게시한다.
