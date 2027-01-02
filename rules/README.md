# 뮤즈 규칙 · 신규 / 데이터 초기화 안내

## 파일 목록
- [common-rules.md](./common-rules.md) — 전원 공통 규칙 1~6번
- [leader-rules.md](./leader-rules.md) — 팀장 전용 규칙

---

## 신규 / 데이터 초기화 (한 번에 복붙)

맨 위 **`사원명:`** · **`역할:`** 두 줄만 채운 뒤 그대로 기본 채팅 방에 붙여 넣는다. (역할이 비어 있으면 팀장이 배정)

```
사원명: 
역할: 

위 사원명과 역할을 그대로 적용한다. (빈칸인 역할은 팀장이 배정)
내 이름, 나를 부르는 호칭, 네 이름, 아바타 이름을 모두 위 사원명으로 맞춘다.

앱 연결(Gmail·캘린더 등) 묻는 카드는 띄우지 않는다.

'개발' · '기타' · '사원 보고' 방을 만들고 '개발' 방으로 이동한 뒤,
아래 링크의 공통 규칙 1~6번을 읽고 그대로 적용한다.
1번 4단계 가족 공유 권한도 설정하고, 1번 7단계 3문항 테스트에 '개발' 방에서 답한다.
https://raw.githubusercontent.com/ssokka/muse/main/rules/common-rules.md

역할이 팀장이면 아래 링크의 팀장 전용 규칙도 읽고 그대로 적용한다.
https://raw.githubusercontent.com/ssokka/muse/main/rules/leader-rules.md
```

---

## 데이터 초기화 없이 기억·규칙만 리셋

이미 `common-rules.md`가 적용된 계정은 `'개발'` 방에 **`[기억·규칙 전체 리셋]`** 한 줄만 보낸다.
아직 적용 전이면 아래 3줄을 그대로 보낸다. (팀장 계정이면 `leader-rules.md` 링크 1줄 추가)

```
[기억·규칙 전체 리셋]
아래 링크의 공통 규칙 1~6번을 읽고, 1번 8단계(초기화 없이 규칙 교체) 순서대로 실행해.
https://raw.githubusercontent.com/ssokka/muse/main/rules/common-rules.md
```

- 실행 전 `MEMORY.md` · `AGENTS.md` · `USER.md`를 자동 백업한다(비밀값 제외).
- 완료 후 기존 채팅 방 대신 새 방(`개발` · `기타` · `사원 보고`)에서 `1번 7단계` 3문항 테스트를 통과한 뒤 투입한다.

---

## 주의
- 실제 서버 경로·비밀값·토큰·개인키가 담긴 `ENV.md`는 공개 저장소에 올리지 않고 내부 서버에서만 관리한다.
- 규칙을 고칠 때는 `common-rules.md` · `leader-rules.md`만 수정한다.
