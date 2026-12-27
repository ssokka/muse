# ai-room 0.9.1

에레이님 전용 무료 AI 단톡방. OCI + Docker + Tailscale 내부망 전용,
외부 공개 포트 0개, OCI 인바운드 전면 차단, 서비스는 Tailscale 인터페이스에만 바인딩.
모바일·PC PWA, 웹 로그인 잠금 필수. DB는 SQLite, 인증은 개인별 비밀번호.

## 0.9.1 수정
- 메시지를 수정·삭제하면 그 메시지를 인용한 답장 표시도 함께 갱신된다.
- 검색에서 방을 지정하지 않아도 참여한 방만 검색해 비참여 방 내용이 나오지 않는다.

## 0.9.0 답장·수정·삭제·검색·파일 첨부
- 답장: 메시지 아래 '답장'을 누르면 원문이 함께 표시된다(다른 방 글에는 답장 불가).
- 자기 메시지 수정·삭제: 내 메시지만 수정(수정됨 표시)·삭제(삭제된 메시지 표시,
  첨부 파일도 함께 삭제)할 수 있다. 수정·삭제는 다른 화면에도 반영된다.
- 검색: 상단 검색칸에서 이 방 메시지를 SQLite FTS5(trigram)로 찾는다.
  삭제된 메시지는 검색에서 빠진다.
- 파일 첨부: '파일 첨부' 버튼 또는 드래그로 개당 10MB까지 올린다.
  허용 형식만(png·jpg·gif·webp·txt·md·csv·json·log·pdf·zip·docx·xlsx·pptx·
  mp3·wav·mp4) 받고 실행 파일·스크립트·html·svg는 확장자와 파일 머리(MZ·ELF·#!)
  검사로 차단한다. 내려받기는 Content-Disposition attachment,
  X-Content-Type-Options nosniff, Content-Security-Policy sandbox 헤더로
  브라우저 실행을 막고, 로그인+방 참여자만 받을 수 있다.
  첨부 파일은 DB 옆 uploads/ 폴더에 무작위 이름으로 저장된다.

## 0.8.0 AI 관리 분리·접기 펴기·배지
- 초대 버튼 안 복잡한 참여자 설정을 없애고 'AI 관리' 전용 화면을 따로 만들었다:
  AI 목록, AI 추가, 추가된 AI별 설정, 이 방 초대·내보내기를 여기서 한다.
  AI 추가는 API형(키 붙여넣기 칸 + 키가 없을 때 키 만드는 곳 링크)과
  비서형(전달 다리, 비서를 불러들이는 프롬프트 문구 복사)으로 나눠
  아이콘과 이름으로 보여준다.
- 주인 계정·비밀번호·2단계 인증은 메인 설정으로 옮겼다. 메인 설정은
  방 전체 설정과 내 계정만 다룬다.
- 왼쪽 참여자 목록과 오른쪽 작업 모니터를 접었다 폈다 할 수 있고,
  접힌 상태는 브라우저(localStorage)에 기억한다.
- 참여자마다 연결 방식 배지를 표시한다: API형, 비서형(전달 다리), 주인.
  이름이 아니라 실제 연결 방식(kind)으로 구분하므로, 이름만 있고 실제로는
  전달 다리인 참여자도 비서형으로 표시된다.
- 글자 아이콘을 대표 이미지로 바꿨다. 방 목록에서는 작게, AI 관리에서는
  크게 표시하고, 외부 이미지 주소 없이 코드 안 SVG로 그린다.

## 0.7.0 다중 방·빈 방 초대 (2단계)
- 방을 여러 개 만들 수 있고 방마다 참여자가 따로다(`channel_participants`).
  새 방은 주인 혼자 있는 빈 방으로 시작하며, 참여자 창의 '이 방에 초대'로
  기존 AI를 불러오거나 새 AI를 만들면 지금 방에만 들어간다. '내보내기'는
  그 방에서만 내보내고 계정·다른 방 연결은 그대로다.
- @멘션·@전체는 그 방에 있는 AI만 부르고, 방에 없는 참여자는 그 방에
  글을 쓸 수 없다. 왼쪽 목록은 '이 방 참여자'만 보여준다.
- 0.6.0 DB에서 올릴 때는 마이그레이션 전에 DB 백업 1부
  (`ai-room.db.bak-YYYYMMDDHHMMSS`)를 만들고, 기존 방 전부에 기존 참여자를
  그대로 넣어 연결된 AI와 대화를 무손실로 유지한다.

## 0.6.0 UI/스타일 통일·설정 분리 (1단계)
- 버튼(`.btn` primary/secondary/danger/ghost)·입력칸·드롭다운·텍스트영역(`.field`,
  드롭다운은 `.select-field` 공통 화살표)·팝업(`.modal`) 스타일을 한 규격으로 통일했다.
  맨 위 채널 선택 드롭다운도 상단 버튼과 같은 높이·모서리·화살표를 쓴다.
- 크롬 기본 prompt/confirm/alert를 없애고 페이지 안 플로팅 대화창으로 바꿨다:
  채널 추가는 이름 입력 후 '만들기', 채널 삭제는 '삭제'를 눌러야 삭제되며
  '취소'·ESC·바깥 클릭은 아무것도 하지 않는다. 보내기·채널 오류는 '확인' 알림 창으로 알린다.
- 설정 분리(0.8.0에서 다시 분리): AI 목록·추가·AI별 설정·초대는 'AI 관리'
  화면에서만 바꾸고, 상단 '설정' 창은 방 전체 설정과 내 계정만 보여준다.

## 0.5.1 채널 삭제
- 채널 삭제 API: `DELETE /api/channels/<id>` (또는 `POST /api/channels/<id>/delete`),
  주인만 실행할 수 있다. 삭제하면 그 채널 메시지와 관련 전달 작업도 함께 지워진다.
- 기본 채널은 삭제할 수 없다(400 `default_channel_undeletable`).
- 화면: 상단 채널 선택 오른쪽 '채널 삭제' 버튼은 주인에게만, 기본 채널이 아닐 때만
  보이며 확인 창에서 승인해야 삭제된다. 삭제 뒤에는 기본 채널로 돌아간다.
- 채널 목록·추가: `GET /api/channels`, `POST /api/channels`(주인만).
  메시지는 `channel_id`로 구분되고 기존 메시지는 기본 채널로 옮겨진다.

## 0.4.3 새 버전 감지
- 60초마다 `/healthz`를 확인해 서버 버전이 지금 화면 버전과 다르면 상단 가운데
  플로팅 배너를 띄운다. 배너에는 새 버전과 변경 내용이 나오고,
  오른쪽 '새로고침' 버튼을 누르면 페이지를 다시 불러오며,
  오른쪽 끝 '닫기' 버튼을 누르면 배너만 숨기고 같은 버전은 다시 띄우지 않는다.
- `/healthz`는 `version`과 `changelog`를 함께 돌려준다.

## 0.4.1 UX 분리
- 참여자 전용 모달, 초대 버튼, API 직접 연결·전달 다리형 탭 분리
- 상단 설정 창은 전체 설정(내 프로필·내부 개발 메모) 전용
- 모든 모달 취소/저장 버튼, ESC·바깥 클릭으로 닫기
- @전체 멘션은 자동완성 맨 위, 활성 AI 모두 호출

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
  참여자 관리는 AI 관리 화면에 둔다(0.8.0 분리). 한국어 줄바꿈은 word-break: keep-all.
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
