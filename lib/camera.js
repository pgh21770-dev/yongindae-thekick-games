/*!
 * 도장 카메라 공용 모듈 · DojangCam 1.0
 * ----------------------------------------------------------------------------
 * 폰 카메라(QR · PeerJS)와 이 PC의 웹캠(스플릿캠/Iriun 가상 카메라)을 한 곳에서 다룬다.
 *
 *  왜 만들었나
 *   - 예전에는 게임 페이지마다 카메라 코드가 따로 있어서, 게임을 바꿀 때마다
 *     폰으로 QR을 다시 찍어야 했다.
 *   - 이 모듈은 폰이 붙은 "방 번호"를 localStorage(dojang.cam.room)에 남겨 두고,
 *     다음 게임 페이지가 열리면 같은 방 번호의 PC 피어(dojang-pc-<방>)를 곧바로
 *     다시 만들어 둔다. 폰의 cam.html은 원래 2.5초마다 같은 방으로 다시 접속을
 *     시도하므로(cam.html 수정 없음), 페이지를 옮겨도 QR 없이 자동으로 이어진다.
 *   - 페이지를 벗어날 때(pagehide) 피어를 즉시 정리해, 다음 페이지가 같은
 *     피어 ID를 바로 잡을 수 있게 한다.
 *
 *  쓰는 법 (게임 페이지)
 *    var cam = DojangCam.create({ page:'run' });
 *    cam.onState = function(st){ ...배지 표시... };   // st.phase 참고
 *    cam.video            // <video> 요소 (숨김). 영상이 흐르면 readyState >= 2
 *    cam.state()          // {phase, room, saved, source, label, message, ready}
 *    cam.init()           // create() 안에서 자동 호출됨 (저장된 방이 있으면 자동 연결)
 *    cam.startPairing({qr, room, addr, msg})  // QR 모달: QR/방번호/주소/안내 요소
 *    cam.closePairing()   // 대기만 그만두고 피어는 살려 둔다(모달 닫기용)
 *    cam.ensureVideo({waitPhone:4000})        // 폰(또는 PC 웹캠) 영상 확보 → Promise
 *    cam.openLocal()      // PC 웹캠/가상 카메라 열기 → Promise<{ok,msg}>
 *    cam.unlink()         // 폰 연결 끊고 저장된 방 지우기
 *    cam.release()        // 페이지 이동 직전 정리(자동으로도 호출됨)
 *
 *  phase 값
 *    'idle'        아직 아무 것도 안 함 (저장된 방 없음)
 *    'connecting'  저장된 방으로 PC 피어를 만드는 중
 *    'waiting'     피어는 준비됨. 폰이 접속하기를 기다리는 중
 *    'linked'      폰 영상이 실제로 들어오고 있음
 *    'lost'        폰 영상이 끊김 → 폰이 스스로 다시 붙기를 기다림
 *    'local'       이 PC의 웹캠을 쓰는 중
 *    'error'       연결 실패(다른 화면이 쓰고 있음 등)
 *
 *  나중에 bomb.html / kick.html 도 이 모듈로 바꾸려면
 *    - 페이지에서 쓰던 startCam()/phoneOpenUi()/phoneUnlink() 자리를
 *      cam.ensureVideo() / cam.startPairing() / cam.unlink() 로 바꾸면 된다.
 *    - 화면 문구(phoneMsg, camMsg)와 QR 모달 DOM은 게임 쪽에 그대로 두고,
 *      startPairing() 에 그 요소들을 넘겨 준다.
 * ----------------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  /* STUN 은 두 개면 충분하다. 서버를 늘리면 ICE 수집이 오히려 길어진다. */
  var ICE = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ],
    /* 후보를 미리 모아 두면 협상이 빨라진다 */
    iceCandidatePoolSize: 2,
    bundlePolicy: 'max-bundle',
    rtcpMuxPolicy: 'require'
  };
  var LIB = {
    peer: { local: 'lib/peerjs.min.js', cdn: 'https://unpkg.com/peerjs@1.5.4/dist/peerjs.min.js' },
    qr: { local: 'lib/qrcode.min.js', cdn: 'https://cdn.jsdelivr.net/npm/qrcodejs@1.0.0/qrcode.min.js' }
  };
  var K_ROOM = 'dojang.cam.room';
  var K_AT = 'dojang.cam.linkedAt';
  var PREFIX = 'dojang-pc-';

  function store(k, v) {
    try {
      if (v === undefined) return localStorage.getItem(k);
      localStorage.setItem(k, v);
      return v;
    } catch (e) { return null; }
  }
  function drop(k) { try { localStorage.removeItem(k); } catch (e) { } }
  function nowMs() { return (global.performance && performance.now) ? performance.now() : Date.now(); }

  function baseUrl() {
    if (location.protocol === 'http:' || location.protocol === 'https:') {
      return location.origin + location.pathname.replace(/[^/]*$/, '');
    }
    return 'https://yongindae-thekick-games.netlify.app/';
  }
  function camUrl(room) { return baseUrl() + 'cam.html?room=' + encodeURIComponent(room); }
  function newRoom() { return String(Math.floor(1000 + Math.random() * 9000)); }

  function camErrMsg(e) {
    var n = e && e.name;
    var fileMode = location.protocol === 'file:';
    if (n === 'NotAllowedError') {
      if (fileMode) return '파일을 그냥 열면 크롬이 카메라를 막아요. 이 폴더의 start-server.bat을 더블클릭해서 열어 주세요.';
      return '카메라 권한이 막혀 있어요. 주소창 오른쪽의 자물쇠나 카메라 아이콘을 눌러 "허용"으로 바꾸고 다시 시작해 주세요.';
    }
    if (n === 'NotFoundError') {
      return '카메라를 찾지 못했어요. SplitCam(또는 아이폰 웹캠 앱)이 켜져 있는지 확인한 뒤, 주소창의 카메라 아이콘에서 카메라를 골라 주세요.';
    }
    if (n === 'NotReadableError') return '카메라를 다른 프로그램이 쓰고 있어요. 줌이나 캠 프로그램을 끄고 다시 해 보세요.';
    if (n === 'OverconstrainedError') return '이 기기에서는 그 화면을 열 수 없어요. 다른 화각으로 다시 해 보세요.';
    if (n === 'SecurityError') return '이 화면에서는 카메라를 켤 수 없어요. 크롬에서 파일을 직접 열었는지 확인해 주세요.';
    if (n === 'NoFramesError') return '카메라가 켜졌지만 화면을 받지 못했어요. 크롬을 다시 열고 한 번 더 시작해 주세요.';
    return '카메라를 켜지 못했어요. (오류 ' + (n || '알 수 없음') + ')';
  }

  function waitForFrames(video, ms) {
    if (video.videoWidth > 0 && video.readyState >= 2) return Promise.resolve(true);
    return new Promise(function (res) {
      var done = false, to = null;
      var evs = ['loadeddata', 'canplay', 'playing', 'timeupdate', 'resize'];
      function check() { if (video.videoWidth > 0 && video.readyState >= 2) fin(true); }
      function fin(ok) {
        if (done) return;
        done = true;
        if (to) clearTimeout(to);
        for (var i = 0; i < evs.length; i++) video.removeEventListener(evs[i], check);
        res(ok);
      }
      for (var i = 0; i < evs.length; i++) video.addEventListener(evs[i], check);
      to = setTimeout(function () { fin(video.videoWidth > 0); }, ms || 1500);
      check();
    });
  }

  /* 다른 프레임(게임 화면)이 이미 띄운 공용 카메라가 있으면 그것을 쓴다.
     → 게임을 바꿔도 PeerJS 를 새로 열지 않고 영상만 그대로 나눠 쓴다. */
  function parentCamRef() {
    try {
      if (global.parent && global.parent !== global && global.parent.__DOJANG_SHARED_CAM__) {
        return global.parent.__DOJANG_SHARED_CAM__;
      }
    } catch (e) { }
    return null;
  }
  function parentFn(name) {
    try {
      if (global.parent && global.parent !== global && typeof global.parent[name] === 'function') {
        return global.parent[name];
      }
    } catch (e) { }
    return null;
  }

  /* 라이브러리는 사이트 안 파일을 먼저 쓰고, 없으면 CDN */
  function loadLib(key) {
    var spec = LIB[key];
    if ((key === 'peer' && typeof global.Peer === 'function') || (key === 'qr' && typeof global.QRCode === 'function')) {
      return Promise.resolve(true);
    }
    return new Promise(function (res) {
      function trySrc(src, next) {
        var s = document.createElement('script');
        s.src = src; s.async = true;
        s.onload = function () { res(true); };
        s.onerror = function () { next(); };
        document.head.appendChild(s);
      }
      trySrc(spec.local, function () { trySrc(spec.cdn, function () { res(false); }); });
    });
  }

  var CAM_LEVELS = [
    { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } },
    { width: { ideal: 960 }, height: { ideal: 540 } },
    { width: { ideal: 640 }, height: { ideal: 480 } },
    {}
  ];

  function Cam(opts) {
    opts = opts || {};
    this.page = opts.page || '';
    this.onState = opts.onState || null;

    this.phase = 'idle';
    this.message = '';
    this.room = String(store(K_ROOM) || '');
    this.saved = !!this.room;
    this.source = 'none';

    this.peer = null;
    this.dconn = null;
    this.call = null;
    this.stream = null;

    this._gen = 0;
    this._idTries = 0;
    this._netTries = 0;
    this._retryT = null;
    this._expectT = null;
    this._pairing = false;
    this._localStream = null;
    this._listeners = [];
    this._t0 = 0;                /* 연결 시작 시각(계측용) */
    this.ms = 0;                 /* 연결에 걸린 시간 */

    this.video = document.createElement('video');
    this.video.autoplay = true;
    this.video.muted = true;
    this.video.playsInline = true;
    this.video.setAttribute('playsinline', '');
    /* DOM 밖의 <video>는 PC 크롬·GPU 환경에서 프레임 디코딩이 멈춰 화면이 까맣게
       나올 수 있다. display:none 도 금지(그리지 않으면 videoWidth 가 0으로 남는다). */
    this.video.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;z-index:-1;';
    document.body.appendChild(this.video);

    var self = this;
    this._onHide = function () { self.release(); };
    global.addEventListener('pagehide', this._onHide);
  }

  Cam.prototype._emit = function () {
    var st = this.state();
    this._listeners.forEach(function (fn) { try { fn(st); } catch (e) { } });
    if (this.onState) { try { this.onState(st); } catch (e) { } }
    return st;
  };

  Cam.prototype.state = function () {
    return {
      phase: this.phase,
      room: this.room,
      saved: this.saved,
      source: this.source,
      ready: this.ready(),
      message: this.message,
      label: this.label(),
      ms: this.ms
    };
  };

  Cam.prototype.label = function () {
    switch (this.phase) {
      case 'linked': return '폰 카메라 연결됨';
      case 'connecting': return '카메라 자동 연결 중…';
      case 'waiting': return this._pairing ? '폰 QR을 기다리는 중' : '카메라 자동 연결 중…';
      case 'lost': return '카메라 다시 연결 중…';
      case 'local': return 'PC 카메라';
      case 'error': return '카메라 확인 필요';
      default: return '카메라 없음';
    }
  };

  Cam.prototype.on = function (fn) {
    if (typeof fn === 'function') this._listeners.push(fn);
    return this;
  };

  Cam.prototype.ready = function () {
    return this.source !== 'none' && this.video.readyState >= 2 && this.video.videoWidth > 0;
  };

  /* ---------- 시작 ---------- */
  Cam.prototype.init = function () {
    /* 저장된 방이 있으면 페이지 진입 즉시(모델 로딩과 같이) 연결을 시작한다 */
    if (this.room) this._autoConnect();
    else { this.phase = 'idle'; this._emit(); }
    return this;
  };

  Cam.prototype._autoConnect = function () {
    if (!this.room) return;
    this.source = 'none';
    this._pairing = false;
    this._openPeer(this.room);
  };

  /* ---------- 피어 ---------- */
  Cam.prototype._openPeer = function (room) {
    var self = this;
    this._closePeer();
    this.room = room;
    this.phase = 'connecting';
    if (!this._t0) this._t0 = nowMs();
    this._emit();

    loadLib('peer').then(function (ok) {
      if (!ok) { self.phase = 'error'; self.message = '연결 프로그램을 불러오지 못했어요. 인터넷을 확인해 주세요.'; self._emit(); return; }
      var p;
      try {
        /* debug 0: 콘솔 로그를 끄면 초기 협상이 조금 빨라진다 */
        p = new global.Peer(PREFIX + room, { config: ICE, debug: 0 });
      } catch (e) {
        self.phase = 'error'; self.message = '연결을 시작하지 못했어요.'; self._emit(); return;
      }
      self.peer = p;
      var gen = self._gen;

      p.on('open', function () {
        if (gen !== self._gen) return;
        self._idTries = 0;
        self._netTries = 0;
        self.phase = 'waiting';
        self.message = self._pairing ? '폰 기본 카메라로 QR을 찍어 주세요' : '폰 카메라를 다시 찾는 중이에요';
        self._emit();
        self._expectPhone(self._pairing ? 60000 : 9000);
      });

      p.on('connection', function (dc) {
        self.dconn = dc;
        try { dc.on('data', function () { }); } catch (e) { }
        dc.on('open', function () {
          /* 영상이 이미 흐르고 있으면 폰에 "연결됨"을 다시 알려 준다
             (영상 송출을 먼저 시작해 메시지를 놓쳤을 때 대비) */
          if (self.source === 'phone' && self.ready()) self._notifyPhone({ t: 'video-ok' });
        });
        dc.on('close', function () { if (self.dconn === dc) self.dconn = null; });
      });

      p.on('call', function (c) {
        self.call = c;
        try { c.answer(); } catch (e) { }
        c.on('stream', function (st) { self._attach(st); });
        c.on('close', function () {
          if (self.call === c) { self.call = null; self._phoneLost(); }
        });
      });

      p.on('error', function (err) {
        var t = (err && err.type) || '';
        if (t === 'unavailable-id') {
          /* 앞 페이지가 아직 피어를 놓지 않았을 수 있다 → 같은 방으로 빠르게 재시도
             (예전 700ms 간격보다 촘촘하게: 250ms) */
          if (self._idTries < 20) {
            self._idTries++;
            clearTimeout(self._retryT);
            self._retryT = setTimeout(function () { self._openPeer(room); }, 250);
            return;
          }
          /* 오래 같은 번호를 못 잡으면 새 번호로 QR을 다시 그린다(연결이 막히지 않게) */
          if (self._pairing) {
            self.room = newRoom();
            self._idTries = 0;
            self.message = '번호를 새로 만들었어요. 폰으로 새 QR을 찍어 주세요.';
            self._emit();
            self._drawQr();
            setTimeout(function () { self._openPeer(self.room); }, 120);
            return;
          }
          self.phase = 'error';
          self.message = '다른 탭이나 화면이 카메라를 쓰고 있어요. 그 화면을 닫고 다시 해 주세요.';
          self._emit();
          return;
        }
        if (t === 'network' || t === 'server-error' || t === 'socket-error' || t === 'socket-closed') {
          self.message = '연결 서버가 잠깐 붐비네요. 곧 스스로 다시 붙습니다.';
          self._emit();
          /* PeerJS 공용 서버가 잠깐 막아도(429 등) 스스로 다시 붙는다 */
          if (gen === self._gen && self._netTries < 15) {
            self._netTries++;
            clearTimeout(self._retryT);
            self._retryT = setTimeout(function () { self._openPeer(room); }, Math.min(12000, 1200 * self._netTries));
          }
          return;
        }
        if (t === 'peer-unavailable') return;
        console.warn('[도장카메라]', err);
      });

      p.on('disconnected', function () {
        try { p.reconnect(); } catch (e) { }
      });
    });
  };

  Cam.prototype._closePeer = function () {
    this._gen++;
    clearTimeout(this._retryT);
    clearTimeout(this._expectT);
    if (this.call) { try { this.call.close(); } catch (e) { } this.call = null; }
    if (this.dconn) { try { this.dconn.close(); } catch (e) { } this.dconn = null; }
    if (this.peer) { try { this.peer.destroy(); } catch (e) { } this.peer = null; }
  };

  Cam.prototype._expectPhone = function (ms) {
    var self = this;
    clearTimeout(this._expectT);
    this._expectT = setTimeout(function () {
      if (self.phase !== 'waiting') return;
      if (self._pairing) return;              /* QR 화면은 폰을 계속 기다린다 */
      self.phase = 'lost';
      self.message = self.saved
        ? '폰 카메라를 아직 못 찾았어요. 폰 화면이 켜져 있는지 확인해 주세요.'
        : '카메라를 찾지 못했어요.';
      self._emit();
    }, ms || 9000);
  };

  Cam.prototype._attach = function (st) {
    var self = this;
    this.stream = st;
    this.video.srcObject = st;
    var p = this.video.play();
    if (p && p.catch) p.catch(function () { });
    try {
      var vt = st.getVideoTracks()[0];
      if (vt) vt.addEventListener('ended', function () { self._phoneLost(); });
    } catch (e) { }

    /* 화면에 "연결됨"을 먼저 띄우고, 실제 프레임이 오는지 뒤에서 확인한다 */
    this.source = 'phone';
    this.phase = 'linked';
    this.message = '폰 카메라로 이어서 하고 있어요';
    clearTimeout(this._expectT);
    this._emit();

    waitForFrames(this.video, 8000).then(function (ok) {
      if (!ok) {
        self._notifyPhone({ t: 'no-video' });
        self.source = 'none';
        self.phase = 'waiting';
        self.message = '폰 영상이 아직 도착하지 않았어요. 폰 화면을 확인해 주세요.';
        self._emit();
        return;
      }
      clearTimeout(self._expectT);
      self.source = 'phone';
      self.phase = 'linked';
      self.message = '폰 카메라로 이어서 하고 있어요';
      self.saved = true;
      if (self._t0) self.ms = Math.round(nowMs() - self._t0);
      store(K_ROOM, self.room);
      store(K_AT, String(Date.now()));
      self._notifyPhone({ t: 'video-ok' });
      try { console.info('[도장카메라] 연결 ' + self.ms + 'ms · 방 ' + self.room); } catch (e) { }
      self._emit();
    });
  };

  Cam.prototype._phoneLost = function () {
    if (this.source !== 'phone' && this.phase !== 'linked') {
      if (this.phase === 'waiting' || this.phase === 'connecting') return;
    }
    this.source = 'none';
    try { this.video.srcObject = null; } catch (e) { }
    this.phase = 'lost';
    this.message = '폰 영상이 끊겼어요. 폰 화면을 그대로 두면 다시 이어집니다.';
    this._emit();
    this._expectPhone(20000);
  };

  Cam.prototype._notifyPhone = function (msg) {
    if (this.dconn && this.dconn.open) { try { this.dconn.send(msg); } catch (e) { } }
  };

  /* ---------- QR 페어링 ---------- */
  Cam.prototype.startPairing = function (els) {
    els = els || {};
    this.el = {
      qr: els.qr || null,
      room: els.room || null,
      addr: els.addr || null,
      msg: els.msg || null
    };
    this._pairing = true;
    if (!this.room) { this.room = newRoom(); this._t0 = 0; }
    this._paintPairing('QR 코드를 만들고 있어요…');
    var self = this;
    return Promise.all([loadLib('peer'), loadLib('qr')]).then(function (res) {
      if (!res[0]) {
        self._paintPairing('연결 프로그램을 불러오지 못했어요. 인터넷을 확인한 뒤 다시 눌러 주세요.', true);
        return;
      }
      self._drawQr();
      if (self.peer && !self.peer.destroyed && self.peer.open && self.room) {
        self.phase = 'waiting';
        self._emit();
      } else {
        self._openPeer(self.room);
      }
    });
  };

  Cam.prototype._paintPairing = function (text, warn) {
    if (this.el.room) this.el.room.textContent = this.room || '----';
    if (this.el.addr) {
      this.el.addr.textContent = location.protocol === 'file:'
        ? 'yongindae-thekick-games.netlify.app/cam.html'
        : (location.host + location.pathname.replace(/[^/]*$/, '') + 'cam.html');
    }
    if (this.el.msg && text) {
      this.el.msg.textContent = text;
      this.el.msg.className = 'msg info' + (warn ? '' : '');
      this.el.msg.classList.remove('hidden');
    }
  };

  Cam.prototype._drawQr = function () {
    var box = this.el.qr;
    if (!box) return;
    box.innerHTML = '';
    if (typeof global.QRCode !== 'function') return;
    try {
      new global.QRCode(box, {
        text: camUrl(this.room),
        width: 560, height: 560,
        colorDark: '#101426', colorLight: '#ffffff',
        correctLevel: global.QRCode.CorrectLevel.M
      });
    } catch (e) { }
    this._paintPairing(this.phase === 'linked' ? '' : '폰 기본 카메라로 위 QR을 찍어 주세요');
  };

  Cam.prototype.closePairing = function () {
    this._pairing = false;
    this._paintPairing('');
    if (this.phase === 'waiting') {
      this.phase = 'lost';
      this.message = '폰 카메라를 아직 못 찾았어요.';
      this._emit();
      this._expectPhone(20000);
    }
  };

  /* ---------- PC 웹캠 ---------- */
  Cam.prototype.openLocal = function (opt) {
    var self = this;
    opt = opt || {};
    this.stopLocal();
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      return Promise.resolve({ ok: false, msg: '이 브라우저에서는 카메라를 쓸 수 없어요. 크롬으로 열어 주세요.' });
    }
    var bases = [{}, { facingMode: 'environment' }];
    if (opt.deviceId) bases = [{ deviceId: { exact: opt.deviceId } }].concat(bases);
    var list = [];
    bases.forEach(function (b) { CAM_LEVELS.forEach(function (lv) { list.push(Object.assign({}, lv, b)); }); });

    var idx = 0, lastErr = null;
    function attempt() {
      if (idx >= list.length) return Promise.resolve({ ok: false, msg: camErrMsg(lastErr) });
      var c = list[idx++];
      return navigator.mediaDevices.getUserMedia({ video: c, audio: false })
        .then(function (st) {
          self.video.srcObject = st;
          var p = self.video.play();
          if (p && p.catch) p.catch(function () { });
          return waitForFrames(self.video, 2000).then(function (ok) {
            if (!ok) {
              try { st.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
              self.video.srcObject = null;
              lastErr = { name: 'NoFramesError' };
              return attempt();
            }
            self._localStream = st;
            self.source = 'local';
            self.phase = 'local';
            self.message = '';
            self._emit();
            return { ok: true, source: 'local' };
          });
        })
        .catch(function (e) {
          lastErr = e;
          var n = e && e.name;
          if (n === 'NotAllowedError' || n === 'NotReadableError' || n === 'SecurityError') {
            return { ok: false, msg: camErrMsg(e) };
          }
          return attempt();
        });
    }
    return attempt();
  };

  Cam.prototype.stopLocal = function () {
    if (this._localStream) {
      try { this._localStream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { }
      this._localStream = null;
    }
    if (this.source === 'local') {
      this.source = 'none';
      this.phase = this.room ? 'waiting' : 'idle';
      try { this.video.srcObject = null; } catch (e) { }
      this._emit();
    }
  };

  /* ---------- 영상 확보 (게임 시작 단추가 부르는 것) ---------- */
  Cam.prototype.ensureVideo = function (opt) {
    var self = this;
    opt = opt || {};
    var waitMs = (opt.waitPhone === undefined) ? 4000 : opt.waitPhone;

    if (this.ready()) return Promise.resolve({ ok: true, source: this.source });

    /* 저장된 방이 있고 폰이 곧 붙을 수 있는 상태면 조금 기다린다 */
    if (this.saved && (this.phase === 'idle')) this._autoConnect();

    if (this.phase === 'connecting' || this.phase === 'waiting' || this.phase === 'lost' || this.phase === 'linked') {
      return this._waitPhone(waitMs).then(function (res) {
        if (res.ok) return res;
        return self.openLocal(opt);
      });
    }
    return this.openLocal(opt);
  };

  Cam.prototype._waitPhone = function (ms) {
    var self = this;
    return new Promise(function (res) {
      if (self.ready()) { res({ ok: true, source: self.source }); return; }
      var done = false;
      var to = setTimeout(function () { fin({ ok: false, msg: '폰 카메라를 찾지 못했어요.' }); }, ms);
      function fin(r) {
        if (done) return; done = true;
        clearTimeout(to);
        var i = self._listeners.indexOf(listener);
        if (i >= 0) self._listeners.splice(i, 1);
        res(r);
      }
      function listener(st) {
        if (st.ready && st.source === 'phone') fin({ ok: true, source: 'phone' });
      }
      self._listeners.push(listener);
      listener(self.state());
    });
  };

  Cam.prototype.retryPhone = function () {
    if (!this.saved) return;
    this._openPeer(this.room);
  };

  Cam.prototype.unlink = function () {
    this._notifyPhone({ t: 'bye' });
    var self = this;
    setTimeout(function () { self._closePeer(); }, 100);
    this.stopLocal();
    drop(K_ROOM);
    drop(K_AT);
    this.room = '';
    this.saved = false;
    this.source = 'none';
    this.phase = 'idle';
    this._t0 = 0;
    this.ms = 0;
    this.message = '폰 연결을 끊었어요.';
    try { this.video.srcObject = null; } catch (e) { }
    this._emit();
  };

  Cam.prototype.release = function () {
    this._closePeer();
    if (this.source === 'phone') { try { this.video.srcObject = null; } catch (e) { } }
    this.stopLocal();
  };

  /* ==========================================================================
     CamProxy · 게임 화면(iframe)이 메뉴 화면의 카메라를 그대로 나눠 쓰는 얇은 껍데기
     --------------------------------------------------------------------------
     PeerJS 를 새로 열지도, ICE 협상을 다시 하지도 않는다. 부모의 MediaStream 을
     이 프레임의 <video> 에 그대로 물려 주기만 하므로 전환에 걸리는 시간은 0ms 다.
     페이지를 벗어나도(release) 부모의 연결은 절대 건드리지 않는다.
     ========================================================================== */
  function CamProxy(pc, opts) {
    opts = opts || {};
    this.shared = true;
    this.page = opts.page || '';
    this.parent = pc;
    this.onState = null;
    this._listeners = [];
    this._v = null;
    this._attached = null;
    this._key = '';
    this._wasReady = false;

    var self = this;
    this._makeVideo();
    this._timer = setInterval(function () { self._sync(false); }, 200);
    this._sync(true);
  }

  Object.defineProperty(CamProxy.prototype, 'video', {
    get: function () { return this._v; },
    set: function (el) {
      this._v = el || null;
      this._attached = null;
      this._attach();
    }
  });

  ['phase', 'room', 'saved', 'source', 'message', 'ms', 'peer', 'dconn', 'call'].forEach(function (k) {
    Object.defineProperty(CamProxy.prototype, k, {
      get: function () { return this.parent[k]; },
      set: function (v) { try { this.parent[k] = v; } catch (e) { } }
    });
  });

  Object.defineProperty(CamProxy.prototype, 'stream', {
    get: function () { return this.parent.stream || null; }
  });

  CamProxy.prototype._makeVideo = function () {
    var v = document.createElement('video');
    v.autoplay = true;
    v.muted = true;
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.style.cssText = 'position:fixed;left:0;top:0;width:2px;height:2px;opacity:0.001;pointer-events:none;z-index:-1;';
    document.body.appendChild(v);
    this._v = v;
  };

  CamProxy.prototype._attach = function () {
    if (!this._v) return;
    var s = this.parent.stream;
    if (!s) {
      if (this._attached) { try { this._v.srcObject = null; } catch (e) { } }
      this._attached = null;
      return;
    }
    if (this._v.srcObject !== s) {
      this._v.srcObject = s;
      this._attached = s;
      var p = this._v.play();
      if (p && p.catch) p.catch(function () { });
    }
  };

  CamProxy.prototype._sync = function (force) {
    var st = this.parent.state();
    if (this.parent.stream !== this._attached) this._attach();
    var r = this.ready();
    var key = [st.phase, st.room, st.source, st.message, st.ms, r ? 1 : 0].join('|');
    if (force || key !== this._key) {
      this._key = key;
      this._wasReady = r;
      this._emit();
    }
  };

  CamProxy.prototype._emit = function () {
    var st = this.state();
    this._listeners.forEach(function (fn) { try { fn(st); } catch (e) { } });
    if (this.onState) { try { this.onState(st); } catch (e) { } }
    return st;
  };

  CamProxy.prototype.on = function (fn) {
    if (typeof fn === 'function') this._listeners.push(fn);
    return this;
  };

  CamProxy.prototype.ready = function () {
    return !!this._v && this._v.readyState >= 2 && this._v.videoWidth > 0;
  };

  CamProxy.prototype.state = function () {
    var st = this.parent.state();
    st.shared = true;
    st.ready = this.ready();
    return st;
  };

  CamProxy.prototype.label = function () { return this.parent.label(); };

  CamProxy.prototype.init = function () {
    this._attach();
    this._sync(true);
    return this;
  };

  CamProxy.prototype.ensureVideo = function (opt) {
    var self = this;
    if (this.ready()) return Promise.resolve({ ok: true, source: this.parent.source });
    return this.parent.ensureVideo(opt).then(function (r) {
      self._attach();
      if (!r.ok) return r;
      return waitForFrames(self._v, 1800).then(function (ok) {
        self._sync(true);
        return ok ? { ok: true, source: self.parent.source } : { ok: false, msg: '카메라 영상이 아직 도착하지 않았어요.' };
      });
    });
  };

  CamProxy.prototype.openLocal = function (opt) {
    var self = this;
    return this.parent.openLocal(opt).then(function (r) {
      self._attach();
      if (!r.ok) return r;
      return waitForFrames(self._v, 1800).then(function (ok) {
        self._sync(true);
        return ok ? r : { ok: false, msg: '카메라 영상이 아직 도착하지 않았어요.' };
      });
    });
  };

  CamProxy.prototype.stopLocal = function () { /* 부모가 관리한다 */ };

  CamProxy.prototype.startPairing = function (els) {
    var open = parentFn('__DOJANG_OPEN_PAIRING__');
    /* 이 게임의 QR 창은 메뉴 화면(부모)의 QR 창과 겹친다 → 게임 쪽 창은 닫아 둔다 */
    try {
      var own = document.getElementById('phoneModal');
      if (own && open) own.classList.add('hidden');
    } catch (e) { }
    if (open) { try { open(); } catch (e) { } return Promise.resolve(true); }
    return this.parent.startPairing(els);
  };

  CamProxy.prototype.closePairing = function () {
    var close = parentFn('__DOJANG_CLOSE_PAIRING__');
    if (close) { try { close(); } catch (e) { } return; }
    this.parent.closePairing();
  };

  CamProxy.prototype.retryPhone = function () { this.parent.retryPhone(); };
  CamProxy.prototype.unlink = function () { this.parent.unlink(); this._sync(true); };

  CamProxy.prototype.release = function () {
    /* 이 프레임만 영상을 떼어 낸다. 부모의 PeerJS·폰 연결은 그대로 둔다. */
    clearInterval(this._timer);
    try { if (this._v) this._v.srcObject = null; } catch (e) { }
    this._attached = null;
  };

  var lastCam = null;
  global.DojangCam = {
    version: '1.2',
    create: function (opts) {
      var p = parentCamRef();
      lastCam = p ? new CamProxy(p, opts) : new Cam(opts);
      return lastCam;
    },
    last: function () { return lastCam; },     /* 디버깅·검사용 */
    hasSaved: function () { return !!store(K_ROOM); },
    savedRoom: function () { return String(store(K_ROOM) || ''); },
    forget: function () { drop(K_ROOM); drop(K_AT); },
    camUrl: camUrl
  };
})(window);
