/*!
 * 도장 인원 고정 버튼 · DojangLock 1.0
 * ----------------------------------------------------------------------------
 * lib/pose-people.js 의 DojangPeople.lock() 을 놀이 화면 위에 붙이는 얇은 껍데기.
 *
 *  - 놀이가 시작되면(사범님이 시작을 누르고 카운트다운이 끝날 때) 화면에 잡힌
 *    아이들을 자동으로 고정한다.  그 뒤 갑자기 들어온 사람은 인식되지 않는다.
 *  - 화면 위쪽 가운데의 작은 단추로 직접 고정/해제할 수도 있다.
 *
 *  쓰는 법 (놀이 페이지)
 *    var lockUi = DojangLock.create({
 *      players: function(){ return G.players; },   // 지금 잡힌 사람 배열
 *      video:   function(){ return video; },       // 카메라 <video>
 *      shouldAuto: function(){ return !G.demo; }   // 연습(데모) 모드에선 자동 고정 안 함
 *    });
 *    lockUi.auto(3600);            // 시작 직후 3.6초(카운트다운) 뒤 자동 고정
 *    lockUi.match(p, det)          // 감지 결과를 이 사람에게 붙여도 되나?
 *    lockUi.canAdd()               // 새 사람을 받아도 되나?
 *    lockUi.adopt(p)               // 고정 직후 들어온 아이를 슬롯에 추가
 *    lockUi.release()              // 메뉴로 돌아갈 때
 * ----------------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  var STYLE_ID = 'dojangLockStyle';

  function injectStyle() {
    if (document.getElementById(STYLE_ID)) return;
    var s = document.createElement('style');
    s.id = STYLE_ID;
    s.textContent = [
      '#lockBtn{',
      '  position:absolute;top:10px;right:212px;z-index:26;',
      '  font-family:inherit;font-size:clamp(11px,1.35vh,17px);font-weight:700;line-height:1;',
      '  color:#2b3a67;background:rgba(255,255,255,.95);border:2px solid rgba(43,58,103,.14);',
      '  border-radius:999px;padding:.55em .95em;cursor:pointer;white-space:nowrap;',
      '  box-shadow:0 4px 14px rgba(20,30,60,.16);transition:background .15s ease,color .15s ease;',
      '}',
      '#lockBtn:active{transform:translateY(2px);}',
      '#lockBtn.on{background:#fff3c4;border-color:#e8c33a;color:#6a5200;}',
      '#lockBtn.off{opacity:.9;}',
      '@media (max-width:900px){ #lockBtn{right:12px;top:auto;bottom:12px;} }',
      '#dojangLockToast{',
      '  position:absolute;right:212px;top:48px;z-index:27;max-width:60vw;',
      '  background:rgba(18,28,52,.93);color:#fff;font-family:inherit;font-weight:700;',
      '  font-size:clamp(12px,1.6vh,20px);padding:.55em 1.1em;border-radius:999px;',
      '  white-space:nowrap;opacity:0;pointer-events:none;transition:opacity .2s ease,transform .2s ease;',
      '  box-shadow:0 8px 22px rgba(0,0,0,.28);transform:translateY(-6px);',
      '}',
      '#dojangLockToast.show{opacity:1;transform:translateY(0);}'
    ].join('\n');
    document.head.appendChild(s);
  }

  function create(opts) {
    opts = opts || {};
    injectStyle();

    var now = function () { return (global.performance && performance.now) ? performance.now() : Date.now(); };
    var playersFn = opts.players || function () { return []; };
    var videoFn = opts.video || function () { return null; };
    var shouldAuto = opts.shouldAuto || function () { return true; };
    var minPlayers = opts.minPlayers === undefined ? 1 : opts.minPlayers;
    /* 1명 모드(솔로)에서는 사람이 처음부터 끝까지 1번 하나뿐이라 인원 고정이 필요 없다.
       신호 대결처럼 일부러 다인원으로 돌리는 놀이는 opts.solo:false 로 넘긴다. */
    var solo = (opts.solo === undefined)
      ? !!(global.DojangPeople && global.DojangPeople.soloOn && global.DojangPeople.soloOn())
      : !!opts.solo;

    var lock = global.DojangPeople.lock({ onChange: paint });

    var btn = document.createElement('button');
    btn.id = 'lockBtn';
    btn.type = 'button';
    btn.className = 'off';
    btn.textContent = '🔒 인원 고정';
    btn.title = '지금 화면에 있는 사람 수로 고정합니다';
    document.body.appendChild(btn);
    if (solo) btn.style.display = 'none';

    var toast = document.createElement('div');
    toast.id = 'dojangLockToast';
    document.body.appendChild(toast);
    var toastT = null;

    function say(text, ms) {
      toast.textContent = text;
      toast.classList.add('show');
      clearTimeout(toastT);
      toastT = setTimeout(function () { toast.classList.remove('show'); }, ms || 2600);
    }

    var api = {
      lock: lock,
      say: say,
      engagedAt: 0
    };

    function paint() {
      var info = lock.info();
      if (info.on) {
        btn.className = 'on';
        btn.textContent = '🔒 ' + info.count + '명 고정됨 · 누르면 해제';
        btn.title = '새로 들어온 사람은 인식하지 않습니다. 누르면 다시 잡습니다.';
      } else {
        btn.className = 'off';
        btn.textContent = '🔒 인원 고정';
        btn.title = '지금 화면에 있는 사람 수로 고정합니다';
      }
      if (api.onState) { try { api.onState(info); } catch (e) { } }
      return info;
    }

    /* 지금 잡힌 사람들로 고정 */
    api.engage = function (quiet) {
      if (solo) { paint(); return 1; }
      var n = lock.capture(playersFn(), videoFn());
      clearTimeout(api._retryT);
      if (!n) {
        paint();
        if (!quiet) say('아직 사람이 안 잡혔어요. 카메라 앞에 서 주세요.');
        return 0;
      }
      api.engagedAt = now();
      paint();
      if (!quiet) say(n + '명 고정! 새로 들어온 사람은 잡지 않아요', 3000);
      return n;
    };

    api.release = function (quiet) {
      clearTimeout(api._retryT);
      clearTimeout(api._autoT);
      if (!lock.on) { paint(); return; }
      lock.release();
      if (!quiet) say('인원 고정을 풀었어요. 다시 모든 사람을 잡습니다', 2400);
    };

    api.toggle = function () {
      if (lock.on) api.release();
      else api.engage();
    };

    /* 놀이 시작 → delay 뒤 자동 고정. 그때 아무도 안 보이면 사람이 잡힐 때까지 다시 본다. */
    api.auto = function (delay, tries) {
      clearTimeout(api._autoT);
      clearTimeout(api._retryT);
      if (solo) return;                     /* 1명 모드는 고정할 것이 없다 */
      var left = (tries === undefined) ? 40 : tries;      /* 0.5초 × 40 = 20초 */
      api._autoT = setTimeout(function () {
        if (!shouldAuto()) return;
        if (lock.on) return;
        (function tryOnce() {
          if (!shouldAuto() || lock.on) return;
          var list = playersFn() || [];
          var n = list.length >= minPlayers ? lock.capture(list, videoFn()) : 0;
          if (n) { api.engagedAt = now(); paint(); say(n + '명 고정! 새로 들어온 사람은 잡지 않아요', 3000); return; }
          if (left-- <= 0) return;
          api._retryT = setTimeout(tryOnce, 500);
        })();
      }, delay === undefined ? 3600 : delay);
    };

    api.isOn = function () { return solo ? false : lock.on; };
    api.info = function () { return solo ? { on: false, count: 1, grace: false, stats: {}, opts: {} } : lock.info(); };
    api.canAdd = function (det) { return solo ? true : lock.allows(det, videoFn()); };
    api.match = function (player, det) { return solo ? true : lock.match(player, det, videoFn()); };
    api.dist = function (player, det) { return solo ? 0 : lock.dist(player, det, videoFn()); };
    api.adopt = function (player, det) { if (!solo) lock.adopt(player, det, videoFn()); };
    api.solo = solo;
    api.paint = paint;
    api.btn = btn;

    btn.addEventListener('click', function (e) {
      e.preventDefault();
      if (opts.onClick) { try { opts.onClick(api); } catch (err) { } }
      api.toggle();
    });

    paint();
    return api;
  }

  global.DojangLock = { version: '1.0', create: create };
})(window);
