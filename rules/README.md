# 뮤즈 규칙 · 신규/데이터 초기화 안내

## 파일 목록
- [common-rules.md](./common-rules.md) — 전원 공통 규칙 1~6번
- [leader-rules.md](./leader-rules.md) — 팀장 전용 규칙

---

## 신규 / 데이터 초기화 순서

### 1. 기본 채팅 방 — 이름 물어볼 때
`<사원명>`만 실제 호칭으로 바꾼다. (최초 팀장 전용 계정은 `팀장`)

```
내 이름은 <사원명>이다.
나를 <사원명>이라고 불러라.
네 이름도 <사원명>이다.
아바타 이름도 <사원명>이다.
```

### 2. 앱 연결(Gmail·캘린더 등) 묻는 카드가 뜨면
```
나중에
```

### 3. 바로 다음 줄 — 방 생성 + 자동 이동
```
'개발' · '기타' · '사원 보고' 방 만들고 '개발' 방으로 이동해.
```

### 4. `'개발'` 방 도착 후 — 규칙·권한·테스트 한 번에
```
아래 링크의 공통 규칙 1~6번을 읽고 그대로 적용해.
4단계 가족 공유 권한도 설정하고, 7단계 3문항 테스트에 답해.
https://raw.githubusercontent.com/ssokka/muse/main/rules/common-rules.md
```

팀장 계정이면 아래 1줄을 추가한다.
```
https://raw.githubusercontent.com/ssokka/muse/main/rules/leader-rules.md
```

---

## 주의
- 실제 서버 경로·비밀값·토큰·개인키가 담긴 `ENV.md`는 공개 저장소에 올리지 않고 내부 서버에서만 관리한다.
- 규칙을 고칠 때는 `common-rules.md` · `leader-rules.md`만 수정한다.
