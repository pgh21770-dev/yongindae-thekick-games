/*! DojangRound 1.0 — 도장 게임 시간(라운드 길이) 3단 선택기
 *
 *  30초 / 1분 / 1분30초 중 하나를 고른다. 고른 값은 localStorage('dojang.round')에
 *  남겨 페이지를 옮겨 다니거나 새로고침해도 그대로 쓰고, 주소에 ?t=30|60|90 이 있으면
 *  그 값을 먼저 쓴다.
 *
 *  쓰는 법 (게임 스크립트 안에서)
 *    var sec = DojangRound.get();                 // 지금 고른 값(초)
 *    DojangRound.mount({ bottom:'64px', right:'12px' });   // 화면에 3단 버튼 붙이기
 *    DojangRound.onChange(function(sec){ ... });  // 바뀔 때마다 (놀이 중이면 즉시 반영)
 */
(function (global) {
  'use strict';

  var KEY = 'dojang.round';
  var OPTS = [30, 60, 90];
  var LABEL = { 30: '30초', 60: '1분', 90: '1분30초' };

  function norm(v) {
    v = parseInt(v, 10);
    return OPTS.indexOf(v) >= 0 ? v : 0;
  }
  function fromStore() {
    try { return norm(localStorage.getItem(KEY)); } catch (e) { return 0; }
  }
  function toStore(v) {
    try { localStorage.setItem(KEY, String(v)); } catch (e) { }
  }
  function fromUrl() {
    try {
      var q = new URLSearchParams(global.location.search);
      return norm(q.get('t')) || norm(q.get('time'));
    } catch (e) { return 0; }
  }

  var urlSec = fromUrl();
  var cur = urlSec || fromStore() || 60;
  if (urlSec) toStore(urlSec);

  var listeners = [];
  var wrap = null, btnEls = {};

  function label(v) { return LABEL[v] || (v + '초'); }

  function paint() {
    for (var i = 0; i < OPTS.length; i++) {
      var b = btnEls[OPTS[i]];
      if (!b) continue;
      var on = OPTS[i] === cur;
      b.className = on ? 'on' : '';
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function fire() {
    for (var i = 0; i < listeners.length; i++) {
      try { listeners[i](cur); } catch (e) { if (global.console) console.error('[시간 설정]', e); }
    }
  }

  function set(v) {
    v = norm(v);
    if (!v || v === cur) { paint(); return cur; }
    cur = v;
    toStore(v);
    paint();
    fire();
    return cur;
  }

  var CSS = [
    '.drt-wrap{position:absolute;z-index:45;display:flex;flex-direction:column;align-items:flex-end;gap:2px;',
    '  font-family:"Jua","Malgun Gothic","맑은 고딕","Apple SD Gothic Neo",system-ui,sans-serif;',
    '  touch-action:manipulation;-webkit-tap-highlight-color:transparent;',
    '  opacity:.42;transition:opacity .18s ease;}',
    '.drt-wrap:hover,.drt-wrap:focus-within,.drt-wrap.touch{opacity:1;}',
    '.drt-wrap.tl{align-items:flex-start;}',
    '.drt-cap{font-size:clamp(9px,1.15vh,12px);line-height:1.2;color:#3d4a70;background:rgba(255,255,255,.7);',
    '  padding:.1em .5em;border-radius:999px;letter-spacing:.02em;}',
    '.drt-seg{display:flex;gap:2px;background:rgba(255,255,255,.8);border-radius:999px;padding:2px;',
    '  box-shadow:0 2px 8px rgba(20,30,60,.16), inset 0 0 0 1px rgba(120,150,200,.25);}',
    '.drt-seg button{font:inherit;border:0;cursor:pointer;background:transparent;color:#43537c;',
    '  font-size:clamp(10px,1.4vh,15px);line-height:1;padding:.3em .55em;border-radius:999px;',
    '  min-width:0;min-height:clamp(24px,3.2vh,32px);',
    '  display:inline-flex;align-items:center;justify-content:center;',
    '  transition:background .12s ease,color .12s ease,transform .08s ease,opacity .12s ease;}',
    '.drt-seg button:active{transform:scale(.95);}',
    '.drt-seg button.on{background:linear-gradient(180deg,#7a4bff,#5a2fd8);color:#fff;',
    '  box-shadow:0 2px 0 rgba(58,30,160,.45), 0 3px 8px rgba(90,47,216,.28);}',
    '.drt-seg button:not(.on){opacity:.62;}',
    '.drt-seg button:not(.on):hover{opacity:1;background:rgba(122,75,255,.13);}',
    '.drt-wrap.dark .drt-cap{color:#dfe8ff;background:rgba(12,16,34,.75);}',
    '.drt-wrap.dark .drt-seg{background:rgba(16,20,40,.88);box-shadow:0 6px 18px rgba(0,0,0,.4), inset 0 0 0 2px rgba(122,75,255,.45);}',
    '.drt-wrap.dark .drt-seg button{color:#c8d5f5;}',
    '.drt-wrap.dark .drt-seg button:not(.on):hover{background:rgba(122,75,255,.28);}',
    '@media (max-width:560px), (orientation:portrait){',
    '  .drt-wrap{opacity:.35;gap:0;}',
    '  .drt-cap{display:none;}',
    '  .drt-seg{padding:2px;gap:1px;}',
    '  .drt-seg button{font-size:10px;padding:.22em .42em;min-height:22px;}',
    '}'
  ].join('\n');

  function mount(opt) {
    opt = opt || {};
    if (wrap) return wrap;
    if (!document.getElementById('drt-css')) {
      var st = document.createElement('style');
      st.id = 'drt-css';
      st.textContent = CSS;
      document.head.appendChild(st);
    }
    wrap = document.createElement('div');
    wrap.className = 'drt-wrap' + (opt.dark ? ' dark' : '') + (opt.left ? ' tl' : '');
    if (opt.top) wrap.style.top = typeof opt.top === 'number' ? opt.top + 'px' : opt.top;
    if (opt.bottom) wrap.style.bottom = typeof opt.bottom === 'number' ? opt.bottom + 'px' : opt.bottom;
    if (opt.left) wrap.style.left = typeof opt.left === 'number' ? opt.left + 'px' : opt.left;
    if (opt.right) wrap.style.right = typeof opt.right === 'number' ? opt.right + 'px' : opt.right;
    if (!opt.top && !opt.bottom) wrap.style.bottom = '12px';
    if (!opt.left && !opt.right) wrap.style.right = '12px';

    var cap = document.createElement('div');
    cap.className = 'drt-cap';
    cap.textContent = '게임 시간';
    wrap.appendChild(cap);

    var seg = document.createElement('div');
    seg.className = 'drt-seg';
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '게임 시간');

    OPTS.forEach(function (v) {
      var b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-sec', String(v));
      b.textContent = label(v);
      b.addEventListener('click', function (e) {
        e.preventDefault();
        e.stopPropagation();
        set(v);
        /* 누른 뒤에는 잠시 진하게 보여 주고 다시 흐리게 */
        if (wrap) {
          wrap.classList.add('touch');
          clearTimeout(wrap._drtT);
          wrap._drtT = setTimeout(function () { wrap.classList.remove('touch'); }, 2200);
        }
      });
      btnEls[v] = b;
      seg.appendChild(b);
    });
    wrap.appendChild(seg);

    var host = document.getElementById('stage') || document.body;
    host.appendChild(wrap);
    paint();
    return wrap;
  }

  var api = {
    get: function () { return cur; },
    set: set,
    label: label,
    options: OPTS.slice(),
    onChange: function (fn) { if (typeof fn === 'function') { listeners.push(fn); } return api; },
    mount: mount,
    KEY: KEY
  };
  global.DojangRound = api;
})(window);
