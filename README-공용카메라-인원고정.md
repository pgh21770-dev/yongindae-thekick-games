# 공용 카메라 · 인원 고정 (2026-12-08 2차 개선)

## 1. 메뉴 = 영구 카메라 셸
- `index.html`이 `DojangCam`을 **한 번만** 만들어 `window.__DOJANG_SHARED_CAM__`에 둔다.
- 놀이 카드는 페이지 이동 대신 전체 화면 `<iframe>`으로 열린다(`#bomb` 처럼 hash 동기화).
- iframe 안의 `DojangCam.create()`는 `lib/camera.js`의 **CamProxy**가 되어, 부모의
  `MediaStream`만 자기 `<video>`에 물려 쓴다. PeerJS·ICE 협상을 다시 하지 않으므로
  놀이를 바꿔도 끊기지 않는다(전환 시 `peer.destroy` 0회).
- 놀이의 `← 메뉴`는 `parent.__DOJANG_CLOSE_GAME__()`을 불러 iframe만 닫는다
  (직접 `/bomb.html`로 연 단독 실행은 예전과 동일).
- 부모의 QR 창은 `__DOJANG_OPEN_PAIRING__` / `__DOJANG_CLOSE_PAIRING__`으로 연다.

## 2. 연결 속도
- STUN 2개(`stun.l.google.com`, `stun1.l.google.com`), `bundlePolicy: max-bundle`,
  `rtcpMuxPolicy: require`, `iceCandidatePoolSize: 2`.
- 폰 송출은 960×540@30 우선(예전 1280×720).
- 폰(`cam.html`)은 카메라와 피어를 동시에 준비하고, 데이터 연결을 기다리지 않고
  `peer.call`을 바로 보낸다. `video-ok`를 놓쳐도 ICE가 연결되면 스스로 "연결됨"을 표시한다.
- 각 페이지 `<head>`에 `preconnect`/`preload`(PeerJS) 추가.
- 연결 서버(PeerJS 공용)가 429 등으로 잠깐 막아도 1.2초부터 최대 12초 간격으로 스스로 재시도.

## 3. 인원 고정(잠금) — `lib/pose-people.js` + `lib/lock-ui.js`
- 놀이 시작(카운트다운 종료) 뒤 자동으로 지금 잡힌 사람 수를 고정한다.
  화면 오른쪽 위 `🔒 인원 고정` / `🔒 N명 고정됨 · 누르면 해제` 버튼으로 직접 잠그고 풀 수 있다.
- 고정 슬롯마다 ① 몸 높이(키) 비율 ② 머리(피부·머리카락)와 몸통(옷)의 색 분포 지문을 저장한다.
  색 지문은 밝기 변화에 흔들리지 않도록 RGB 비율(색도) 히스토그램으로 계산한다.
- 고정 중에는 크기·지문이 맞는 감지 결과만 기존 슬롯에 붙이고, 맞지 않는 사람은
  새 슬롯을 만들지 않고 무시한다. 한 프레임만 다르면 봐주고 두 프레임 연속 다를 때만 거절한다.
- 아이를 잠깐 놓쳐 목록에서 사라졌다가 다시 나타나면, 0.8초 이상 비어 있던 같은 슬롯에
  다시 붙는다(새 사람으로 세지 않음).
- 한계: 같은 키에 같은 흰 도복을 입은 다른 아이는 색 지문만으로는 구분되지 않는다
  (그때는 위치·키로만 구분). 그래서 `🔓` 버튼을 한 번 눌러 다시 잡는 길을 항상 열어 둔다.

## 테스트
- `tools/dojang2/*.py`: Playwright + 가짜 카메라(캔버스)로 5개 놀이의 잠금 동작,
  iframe 카메라 공유(<40~240ms), 페이지 오류를 검사한다.
