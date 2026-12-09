/*!
 * 도장 사람 인식 공용 모듈 · DojangPeople 1.0
 * ----------------------------------------------------------------------------
 * 다섯 놀이(bomb·kick·pose·run·duel)가 같은 기준으로 "사람"을 인정한다.
 *
 *  왜 만들었나
 *   - 놀이마다 MediaPipe 설정이 조금씩 달랐고 임계값이 낮았다(0.4~0.45).
 *     그래서 배경 사물이 사람으로 잡히고, 여러 아이가 한 사람으로 합쳐졌다.
 *   - 이 모듈은 ① 모델 설정(정확도 우선, 느린 PC는 자동으로 lite) ② 한 포즈를
 *     사람으로 인정하는 조건 ③ 같은 사람 중복 제거를 한 곳에 모은다.
 *
 *  쓰는 법 (놀이 페이지)
 *    DojangPeople.load()                      // PoseLandmarker 준비 → {lm, kind}
 *    var people = DojangPeople.screen(res.landmarks, { map: toNormPoint });
 *    // people[i] = { lm, x, y, w, h, cx, cy, shX, shY, hipY, keyVis, avgVis, hits }
 *    if (DojangPeople.noteCost(cost) === 'lite') → 놀이 쪽에서 다시 load()
 *
 *  인정 조건 (기본값, CONFIG 참고)
 *   ① 코·양어깨·양엉덩이 중 3곳 이상이 visibility 0.6 이상이고 양어깨가 0.55 이상
 *   ② 몸 박스 높이가 화면 높이의 22% 이상 (도장에서 아이는 화면에 크게 잡힌다)
 *   ③ 가로/세로 비율 0.14~1.5 (서 있거나 숙인 사람 범위)
 *   ④ 핵심 랜드마크 평균 visibility 0.5 이상
 *   ⑤ 같은 사람 중복은 IoU 0.65 이상이고 중심거리가 박스 폭의 0.25 이내일 때만 합친다
 *      → 옆에 선 두 사람은 절대 하나로 합치지 않는다.
 * ----------------------------------------------------------------------------
 */
(function (global) {
  'use strict';

  var BUNDLE = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
  var WASM = BUNDLE + '/wasm';

  var MODELS = {
    lite: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task',
    full: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_full/float16/1/pose_landmarker_full.task',
    heavy: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_heavy/float16/1/pose_landmarker_heavy.task'
  };

  var CONFIG = {
    /* MediaPipe PoseLandmarker */
    numPoses: 8,                        /* 여러 명을 각각 잡는다(예전 4~6) */
    minPoseDetectionConfidence: 0.6,    /* 예전 0.4~0.45 → 사물 오검출 감소 */
    minPosePresenceConfidence: 0.6,
    minTrackingConfidence: 0.55,
    model: 'full',                      /* 'full'(modelComplexity 2급) → 느리면 'lite'로 자동 전환 */

    /* 사람 인정 조건 */
    minKeyVis: 0.6,                     /* 코·어깨·엉덩이 visibility 기준 */
    minKeyHits: 3,                      /* 코+어깨2+엉덩이2 중 3곳 이상 */
    minShoulderVis: 0.55,               /* 어깨는 둘 다 이 값 이상이어야 한다 */
    minBoxH: 0.22,                      /* 몸 박스 높이 / 화면 높이 */
    minBoxHPartial: 0.30,               /* 발이 화면 밖으로 잘린 사람은 더 크게 요구 */
    minAspect: 0.14,                    /* 박스 가로/세로 */
    maxAspect: 1.5,
    minAvgVis: 0.5,                     /* 핵심 랜드마크 평균 visibility */

    /* 유지 조건(이미 잡힌 사람) — 진입 조건보다 훨씬 관대하다.
       도장은 빔 프로젝터 때문에 어둡고 아이 뒤에서 빛이 와서, 같은 아이도
       프레임마다 어깨·엉덩이 visibility 가 크게 흔들린다. 진입은 엄격하게,
       유지는 관대하게 두어야 "잡혔다 놓쳤다"가 사라진다. */
    keepMinKeyVis: 0.30,
    keepMinKeyHits: 2,
    keepMinShoulderVis: 0.26,
    keepMinAvgVis: 0.26,
    keepMinBoxH: 0.12,
    keepMinBoxHPartial: 0.16,
    keepMinAspect: 0.10,
    keepMaxAspect: 1.90,
    holdMs: 2200,               /* 마지막으로 본 뒤 이만큼은 자리를 비우지 않는다 */
    holdMaxDrift: 0.34,         /* 유지 중 예측이 흘러갈 수 있는 최대 거리(박스 높이 대비) */
    matchRadius: 0.60,          /* 예측 중심 ↔ 후보 중심 허용 거리(박스 높이 대비) */
    sizeRatioMin: 0.55,         /* 같은 사람으로 볼 키(박스 높이) 비율 */
    sizeRatioMax: 1.80,

    /* 중복 제거 */
    mergeIoU: 0.65,
    mergeCenterRatio: 0.25,

    /* 움직임 감지 폴백(자세 인식이 아직 준비 안 됐을 때만) */
    motionMinH: 0.28,                   /* 움직임 덩어리를 사람으로 볼 최소 높이 */
    motionMinAspect: 0.16,
    motionMaxAspect: 1.25,

    /* 느린 PC 자동 전환 */
    slowMs: 150,                        /* full 모델 1프레임이 이보다 오래 걸리면 */
    slowSamples: 10,                     /* 이만큼 재 본 뒤 한 번만 lite로 내린다 */

    /* 저조도 보정(어두운 도장 + 빔 화면) */
    preDarkLum: 110,                    /* 프레임 밝기(중간값)가 이보다 어두울 때 보정 */
    preWorkMax: 640,                    /* 보정·추론에 쓰는 작업 해상도(긴 변 px) */
    preWorkMin: 512,                    /* 추론이 80ms를 넘으면 여기까지 내린다 */
    preGamma: 2.0,                      /* 어두울수록 세지는 감마 업(최대) */
    preLocal: 0.7,                      /* 국소 밝기 정규화 세기 0~1 */
    preTarget: 105,                     /* 국소 정규화가 맞추려는 블록 평균 밝기 */
    preGainMin: 0.82,                   /* 블록별 밝기 보정 하한·상한(과보정 방지) */
    preGainMax: 2.0,
    preSat: 1.06,                       /* 채도(색 번짐으로 인한 흐림 방지) */
    preUnsharp: 0.35,                   /* 언샤프 마스크 강도(3×3, 윤곽 살리기) */
    preDenoiseLum: 70,                  /* 이보다 어두우면 직전 프레임과 섞어 잡음을 줄인다 */
    preCostLimit: 30,                   /* 보정 비용이 이(ms)를 넘으면 자동으로 한 단계 약하게 */

    /* ── 1명 모드(솔로) ─────────────────────────────────────────────
       도장 수업은 한 명씩 한다. 사람 칸을 하나만 쓰고(id=1), 놓쳐도 지우지 않는다. */
    soloHoldMs: 5500,                   /* 놓친 뒤 이만큼은 마지막 위치로 버틴다 */
    soloHoldDarkMs: 6000,               /* 어두운 장면에서는 6초까지 버틴다 */
    soloEnterMs: 300,                   /* 새 사람으로 인정하려면 이만큼 같은 자리에 계속 잡혀야 */
    soloReacqMs: 150,                   /* 재획득 확인 시간(2프레임 ≈ 150ms) — 움직이는 아이도 바로 잡는다 */
    soloReacqHits: 2,                   /* 재획득으로 인정하는 연속 프레임 수 */
    soloReacqTolX: 0.25,                /* 재획득 안정 판정 허용폭(화면 가로 비율) */
    soloReacqTolY: 0.28,                /* 재획득 안정 판정 허용폭(화면 세로 비율) */
    soloSwitchMs: 1200,                 /* 이만큼 완전히 사라지기 전에는 다른 사람으로 바꾸지 않는다 */
    soloReacqRadius: 2.0,               /* 재획득 때 허용하는 예측중심 거리(박스 높이 대비) */
    soloSizeMin: 0.45,                  /* 재획득 때 허용하는 키 비율 */
    soloSizeMax: 2.20,
    /* 사람이 아직 없을 때만 쓰는 완화된 진입 조건(사물 오검출은 0.3초 지속으로 막는다) */
    soloEntry: {
      minKeyVis: 0.42, minKeyHits: 2, minShoulderVis: 0.34, minAvgVis: 0.32,
      minBoxH: 0.15, minBoxHPartial: 0.20, minAspect: 0.10
    },
    /* 어두운 장면(lum<90)에서는 한 단계 더 완화 — 관절 visibility 가 더 흔들리기 때문 */
    soloEntryDark: {
      minKeyVis: 0.36, minKeyHits: 2, minShoulderVis: 0.28, minAvgVis: 0.28,
      minBoxH: 0.13, minBoxHPartial: 0.18, minAspect: 0.10
    },

    /* ROI 확대 재탐지 — 놓친 사람을 마지막 자리 주변 2.2배로 잘라 다시 찾는다 */
    roiExpand: 2.4,
    roiWorkMax: 640,                    /* 잘라 낸 영역을 이 급으로 키워서 넣는다 */
    roiEvery: 2,                        /* 몇 프레임에 한 번(부하 제한) */
    roiBurstMs: 600,                    /* 완전히 놓친 직후 이 시간은 매 프레임 재탐지 */
    roiMinConf: 0.30,

    /* 1-euro 필터(박스 떨림 제거, 점프·숙임은 100ms 안에 반응) */
    filterMin: 2.2,                     /* 최소 차단 주파수(Hz) — 클수록 덜 부드럽고 빠릿하다 */
    filterBeta: 0.02,                   /* 빠르게 움직일 때 자동으로 빨라지는 정도 */
    filterD: 1.0                        /* 속도 추정 저역 통과(Hz) */
  };

  var KEY_IDS = [0, 11, 12, 23, 24];    /* 코, 양어깨, 양엉덩이 */

  function vis(p) {
    if (!p) return 0;
    if (typeof p.visibility === 'number') return p.visibility;
    return 1;                            /* visibility 가 없는 입력(테스트)은 보이는 것으로 본다 */
  }

  function mean(a) {
    var s = 0, n = 0;
    for (var i = 0; i < a.length; i++) { if (typeof a[i] === 'number') { s += a[i]; n++; } }
    return n ? s / n : 0;
  }

  function cfg(over) {
    if (!over) return CONFIG;
    var o = {}, k;
    for (k in CONFIG) if (CONFIG.hasOwnProperty(k)) o[k] = CONFIG[k];
    for (k in over) if (over.hasOwnProperty(k) && over[k] !== undefined) o[k] = over[k];
    return o;
  }

  /* ---------- 모델 고르기 ---------- */
  var FORCED = null;

  function urlModel() {
    try {
      var q = new URLSearchParams(global.location.search).get('pose');
      if (q && MODELS[q]) return q;
    } catch (e) { }
    return null;
  }
  function storedModel() {
    try {
      var v = global.localStorage.getItem('dojang.pose.model');
      if (v && MODELS[v]) return v;
    } catch (e) { }
    return null;
  }
  function modelKind() { return FORCED || urlModel() || storedModel() || CONFIG.model; }
  function setModelKind(k) {
    if (!MODELS[k]) return modelKind();
    FORCED = k;
    return FORCED;
  }
  function modelUrl(k) { return MODELS[k || modelKind()]; }

  function landmarkerOptions(over) {
    var c = cfg(over || {});
    if (!over) c.numPoses = soloOn() ? 1 : c.numPoses;   /* 1명 모드 = 단일 인물 경로 */
    return {
      baseOptions: { modelAssetPath: modelUrl(c.model), delegate: 'GPU' },
      runningMode: 'VIDEO',
      /* 1명 모드에서는 단일 인물 경로(numPoses 1)가 더 정확하고 빠르다 */
      numPoses: c.numPoses,
      minPoseDetectionConfidence: c.minPoseDetectionConfidence,
      minPosePresenceConfidence: c.minPosePresenceConfidence,
      minTrackingConfidence: c.minTrackingConfidence
    };
  }

  /* ---------- 1명 모드 / 여러 명 모드 ----------
     기본값은 1명 모드. 메뉴의 토글이 localStorage('dojang.solo')에 남기고,
     주소에 ?solo=1 / ?solo=0 이 있으면 그것이 우선한다. */
  var MODE = null;

  function soloOn() {
    if (MODE === null) {
      var q = null;
      try { q = new URLSearchParams(global.location.search).get('solo'); } catch (e) { }
      var v = null;
      if (q === '0' || q === '1') v = q;
      else { try { v = global.localStorage.getItem('dojang.solo'); } catch (e) { } }
      MODE = !(v === '0');
    }
    return MODE;
  }

  function setSolo(on) {
    MODE = !!on;
    try { global.localStorage.setItem('dojang.solo', on ? '1' : '0'); } catch (e) { }
    return MODE;
  }

  function flag(name, key) {
    /* 켜고 끄기: ?pre=0 처럼 주소에 쓰거나 localStorage 에 남긴다 */
    try {
      if (new URLSearchParams(global.location.search).get(name) === '0') return false;
      if (global.localStorage && localStorage.getItem(key) === '0') return false;
    } catch (e) { }
    return true;
  }
  function roiOn() { return flag('roi', 'dojang.roi'); }
  function filterOn() { return flag('filt', 'dojang.filt'); }

  /* ---------- 모델 준비 (한 번만) ---------- */
  var bundleP = null;
  var loads = {};

  function bundle() {
    if (!bundleP) bundleP = import(BUNDLE + '/vision_bundle.mjs');
    return bundleP;
  }

  function load(opt) { return loadFor(opt || {}); }

  /* key 를 주면 같은 모델로 별도 인스턴스를 만든다(ROI 재탐지용 단일 인물 인스턴스). */
  function loadFor(opt) {
    opt = opt || {};
    var kind = opt.kind || modelKind();
    /* cfg(over) 는 over 가 없으면 CONFIG 자체를 돌려준다 → 여기서는 반드시 복사본을 쓴다
       (아래에서 numPoses 를 바꿔도 전역 CONFIG 가 오염되지 않게) */
    var c = cfg(opt.cfg || {});
    c.model = kind;
    if (!opt.cfg) c.numPoses = soloOn() ? 1 : c.numPoses;   /* 1명 모드 = 단일 인물 경로 */
    var key = opt.key || kind;
    if (loads[key] && loads[key].lm) return Promise.resolve(loads[key]);
    if (loads[key] && loads[key].promise) return loads[key].promise;

    var entry = { kind: kind, key: key, lm: null, mod: null, promise: null };
    loads[key] = entry;
    entry.promise = bundle().then(function (mod) {
      entry.mod = mod;
      return mod.FilesetResolver.forVisionTasks(WASM).then(function (fileset) {
        var opts = landmarkerOptions(c);
        return mod.PoseLandmarker.createFromOptions(fileset, opts)['catch'](function (e) {
          /* GPU를 못 쓰는 PC면 CPU로 한 번 더 */
          var opts2 = JSON.parse(JSON.stringify(opts));
          opts2.baseOptions.delegate = 'CPU';
          return mod.PoseLandmarker.createFromOptions(fileset, opts2);
        });
      });
    }).then(function (lm) {
      entry.lm = lm;
      entry.promise = null;
      return entry;
    })['catch'](function (e) {
      delete loads[key];
      throw e;
    });
    return entry.promise;
  }

  function reset(kind) {
    if (kind) { delete loads[kind]; return; }
    loads = {};
  }

  /* ---------- 한 포즈의 품질 ---------- */
  function quality(lm, o) {
    o = cfg(o);
    var hits = 0, vals = [], i, id, v;
    var shL = lm && lm[11], shR = lm && lm[12];
    for (i = 0; i < KEY_IDS.length; i++) {
      id = KEY_IDS[i];
      v = vis(lm[id]);
      vals.push(lm[id] ? v : 0);
      if (lm[id] && v >= o.minKeyVis) hits++;
    }
    var avg = mean(vals);
    /* 옆으로 돌면 먼 쪽 어깨 visibility 가 똑 떨어진다. 기본은 양쪽 모두 기준 이상,
       minFarShoulderVis 를 낮게 주면 옆모습도 사람으로 인정한다. */
    var vL = vis(shL), vR = vis(shR);
    var near = Math.max(vL, vR), far = Math.min(vL, vR);
    var farMin = (o.minFarShoulderVis === undefined) ? o.minShoulderVis : o.minFarShoulderVis;
    var shOK = near >= o.minShoulderVis && far >= farMin;
    return { hits: hits, avgVis: avg, shoulders: shOK, ok: hits >= o.minKeyHits && shOK && avg >= o.minAvgVis };
  }

  /* ---------- 랜드마크 → 사람 박스 (화면 비율) ----------
     map(p) 는 영상 정규좌표를 놀이 화면 정규좌표로 옮기는 함수
     (놀이마다 화면 채우기·좌우 거울 방식이 달라서 넘겨받는다). */
  function boxOf(lm, map, o) {
    o = cfg(o);
    if (!lm || lm.length < 29) return null;
    if (!map) map = function (p) { return { x: p.x, y: p.y }; };
    var sL = lm[11], sR = lm[12];
    if (!sL || !sR) return null;
    var a = map(sL), b = map(sR);
    var sW = Math.abs(b.x - a.x);
    if (!(sW > 0.012)) return null;
    var shX = (a.x + b.x) / 2, shY = (a.y + b.y) / 2;

    var hasHips = lm[23] && lm[24] && vis(lm[23]) >= 0.4 && vis(lm[24]) >= 0.4;
    var hL, hR;
    if (hasHips) { hL = map(lm[23]); hR = map(lm[24]); }
    else {
      /* 다리가 가려져도 사람을 놓치지 않게: 어깨폭으로 몸통 길이를 어림한다 */
      hL = { x: a.x, y: shY + sW * 1.35 };
      hR = { x: b.x, y: shY + sW * 1.35 };
    }
    var hW = Math.abs(hR.x - hL.x);
    var hipY = (hL.y + hR.y) / 2;
    var torso = Math.abs(hipY - shY);
    if (!(torso > 0.02)) torso = Math.max(0.05, sW * 1.35);

    var cx = (a.x + b.x + hL.x + hR.x) / 4;
    var top = shY - torso * 0.95;
    if (lm[0] && vis(lm[0]) >= 0.5) {
      var nose = map(lm[0]).y;
      var nt = nose - torso * 0.42;
      if (nt < shY) top = Math.min(top, nt);
    }
    var bottom = hipY + torso * 1.55;
    var feet = -1;
    if (lm[27] && vis(lm[27]) >= 0.35) feet = map(lm[27]).y;
    if (lm[28] && vis(lm[28]) >= 0.35) { var f2 = map(lm[28]).y; feet = (feet < 0) ? f2 : Math.max(feet, f2); }
    if (feet > bottom) bottom = feet + torso * 0.10;

    var w = Math.max(sW, hW) * 1.55;
    if (w < 0.05) w = 0.05;
    var h = bottom - top;
    if (h < 0.06) h = 0.06;
    return {
      x: cx - w / 2, y: top, w: w, h: h,
      cx: cx, cy: (top + bottom) / 2,
      shX: shX, shY: shY, hipY: hipY, torso: torso,
      feetCut: bottom >= 0.985
    };
  }

  function iou(a, b) {
    var x0 = Math.max(a.x, b.x), y0 = Math.max(a.y, b.y);
    var x1 = Math.min(a.x + a.w, b.x + b.w), y1 = Math.min(a.y + a.h, b.y + b.h);
    if (x1 <= x0 || y1 <= y0) return 0;
    var inter = (x1 - x0) * (y1 - y0);
    return inter / (a.w * a.h + b.w * b.h - inter);
  }

  /* 같은 사람(중복 검출)만 합친다. 옆 사람은 합치지 않는다. */
  function dedupe(list, o) {
    o = cfg(o);
    var out = [], i, j, keep;
    list.sort(function (p, q) { return (q.w * q.h) - (p.w * p.h); });
    for (i = 0; i < list.length; i++) {
      keep = true;
      for (j = 0; j < out.length; j++) {
        var p = list[i], q = out[j];
        var dc = Math.abs(p.cx - q.cx);
        var dy = Math.abs(p.cy - q.cy);
        var lim = o.mergeCenterRatio * Math.min(p.w, q.w);
        if (iou(p, q) >= o.mergeIoU && dc <= lim && dy <= q.h * 0.2) { keep = false; break; }
      }
      if (keep) out.push(list[i]);
    }
    return out;
  }

  /* ---------- 한 프레임 → 사람 목록 ---------- */
  function screen(list, opt) {
    opt = opt || {};
    var o = cfg(opt.cfg);
    var map = opt.map || null;
    var out = [], i, lm, box, q;
    if (!list) return out;
    for (i = 0; i < list.length; i++) {
      lm = list[i];
      if (!lm) continue;
      q = quality(lm, o);
      if (!q.ok) continue;
      box = boxOf(lm, map, o);
      if (!box) continue;
      var minH = box.feetCut ? o.minBoxHPartial : o.minBoxH;
      if (opt.minBoxH !== undefined) minH = opt.minBoxH;
      if (box.h < minH) continue;
      var ar = box.w / box.h;
      if (ar < o.minAspect || ar > o.maxAspect) continue;
      out.push({
        lm: lm, x: box.x, y: box.y, w: box.w, h: box.h,
        cx: box.cx, cy: box.cy, shX: box.shX, shY: box.shY, hipY: box.hipY,
        torso: box.torso, feetCut: box.feetCut,
        keyVis: q.hits, avgVis: q.avgVis
      });
    }
    out = dedupe(out, o);
    out.sort(function (p, q2) { return p.cx - q2.cx; });
    var max = opt.maxPeople || o.numPoses;
    return out.slice(0, max);
  }

  function accept(lm, map, opt) {
    var r = screen([lm], { map: map, cfg: (opt && opt.cfg) });
    return r.length ? r[0] : null;
  }

  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function nowMs() { return (global.performance && performance.now) ? performance.now() : Date.now(); }

  /* ==========================================================================
     저조도 보정 (빔 프로젝터 때문에 어두운 도장)
     --------------------------------------------------------------------------
     도장은 빔 화면을 보려고 앞쪽 불을 끄고, 뒤쪽 불 하나만 켜 둔다. 그래서 폰
     카메라는 ① 화면 전체가 어둡고 ② 아이 뒤에서 오는 빛 때문에 아이가 실루엣처럼
     뭉개진 장면을 본다. MediaPipe 는 이때 어깨·엉덩이 visibility 를 크게 낮춰
     잡았다 놓았다 한다.

     그래서 모델에 넣기 전에 프레임을 작업 해상도(긴 변 CONFIG.preWorkMax)로 줄여
       · 감마 업       — 어두운 영역만 크게 올린다(밝은 빔 화면은 그대로)
       · 국소 밝기 정규화 — 32px 블록 평균과 견줘 어두운 곳을 올린다(역광 실루엣 보강)
       · 채도 살짝 강조   — 저조도에서 뭉개진 색 경계를 살린다
     를 적용한다. 밝은 장면(평균 밝기 preDarkLum 이상)은 보정하지 않고 원본 video 를
     그대로 넘겨 CPU 를 쓰지 않는다.

     쓰는 법:  pose.lm.detectForVideo(DojangPeople.frame(video), nowMs)
     ========================================================================== */
  var PRE = null;

  /* 보정이 느린 PC에서는 보정 단계를 하나씩 줄인다(2 → 1 → 0).
     0 이 되어도 감마·국소 보정은 그대로 하고, 윤곽(언샤프)만 끈다. */
  var WORK = { max: 0 };

  function workMax() {
    if (!WORK.max) WORK.max = CONFIG.preWorkMax;
    return WORK.max;
  }

  function preEnabled() { return flag('pre', 'dojang.pre'); }

  function denoiseOn() { return flag('denoise', 'dojang.denoise'); }

  function preState() {
    if (!PRE) {
      PRE = {
        on: preEnabled(), canvas: null, ctx: null, w: 0, h: 0,
        st: null, stx: null, cost: 0, frames: 0, applied: 0, level: 3, prev: null, prevOk: false, prevW: 0, prevH: 0,
        last: { lum: 0, gain: 1, gamma: 1, apply: 0 }
      };
    }
    return PRE;
  }

  function preCanvas(P, w, h) {
    if (!P.canvas) {
      P.canvas = document.createElement('canvas');
      P.ctx = P.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (P.w !== w || P.h !== h) {
      P.canvas.width = w; P.canvas.height = h;
      P.w = w; P.h = h;
    }
    return P.ctx;
  }

  /* 영상 프레임 → 모델에 넣을 소스(보정된 캔버스 또는 원본 video) */
  function frame(video) {
    var P = preState();
    var vw0 = video && (video.videoWidth || video.width);
    var vh0 = video && (video.videoHeight || video.height);
    if (!P.on || !video || !vw0 || !vh0) return video;
    if (!document.createElement) return video;
    var t0 = nowMs();
    try {
      var vw = vw0, vh = vh0;

      /* 1) 아주 작은 캔버스로 장면 밝기부터 본다 (밝으면 손대지 않는다) */
      if (!P.st) {
        P.st = document.createElement('canvas');
        P.st.width = 32; P.st.height = 18;
        P.stx = P.st.getContext('2d', { willReadFrequently: true });
      }
      P.stx.drawImage(video, 0, 0, 32, 18);
      var sd = P.stx.getImageData(0, 0, 32, 18).data;
      var lum = 0, n = 0, bright = 0, darkN = 0;
      var histo = new Uint32Array(32);
      for (var i = 0; i < sd.length; i += 4) {
        var l = sd[i] * 0.299 + sd[i + 1] * 0.587 + sd[i + 2] * 0.114;
        lum += l; n++;
        if (l > 200) bright++;
        if (l < 45) darkN++;
        histo[Math.min(31, (l / 8) | 0)]++;
      }
      lum = n ? lum / n : 0;
      /* 빔 화면처럼 밝은 부분이 커도 사람이 어두우면 보정해야 하므로
         중간값(median)과 어두운 화소 비율로 판단한다. */
      var acc = 0, med = 255;
      for (var hi = 0; hi < 32; hi++) { acc += histo[hi]; if (acc >= n / 2) { med = hi * 8 + 4; break; } }
      var darkFrac = n ? darkN / n : 0;
      var o = CONFIG;
      if (med >= o.preDarkLum && darkFrac < 0.45) {
        P.last = { lum: Math.round(med), mean: Math.round(lum), gain: 1, gamma: 1, apply: 0, bright: bright / Math.max(1, n) };
        return video;
      }

      /* 2) 작업 해상도로 그린다 */
      var sc = Math.min(1, workMax() / Math.max(vw, vh));
      var w = Math.max(160, Math.round(vw * sc / 2) * 2);
      var h = Math.max(90, Math.round(vh * sc / 2) * 2);
      var ctx = preCanvas(P, w, h);
      ctx.drawImage(video, 0, 0, w, h);
      var img = ctx.getImageData(0, 0, w, h);
      var d = img.data;

      /* 3) 블록 평균 밝기 (국소 정규화용) + 채널 평균(화이트밸런스용) */
      var BW = 32, gw = Math.ceil(w / BW), gh = Math.ceil(h / BW);
      var blk = new Float32Array(gw * gh), cnt = new Float32Array(gw * gh);
      var x, y, k, bx, by, p, rr, gg, bb;
      var sumR = 0, sumG = 0, sumB = 0, sumN = 0;
      for (y = 0; y < h; y += 2) {
        by = (y / BW) | 0;
        for (x = 0; x < w; x += 2) {
          p = (y * w + x) * 4;
          bx = (x / BW) | 0;
          k = by * gw + bx;
          rr = d[p]; gg = d[p + 1]; bb = d[p + 2];
          blk[k] += rr * 0.299 + gg * 0.587 + bb * 0.114;
          cnt[k]++;
          sumR += rr; sumG += gg; sumB += bb; sumN++;
        }
      }
      for (k = 0; k < blk.length; k++) blk[k] = cnt[k] ? blk[k] / cnt[k] : 0;
      /* 이웃 블록과 섞어 블록 경계가 보이지 않게 */
      var sm = new Float32Array(gw * gh);
      for (by = 0; by < gh; by++) {
        for (bx = 0; bx < gw; bx++) {
          var s = 0, c = 0;
          for (var oy = -1; oy <= 1; oy++) {
            var yy = by + oy; if (yy < 0 || yy >= gh) continue;
            for (var ox = -1; ox <= 1; ox++) {
              var xx = bx + ox; if (xx < 0 || xx >= gw) continue;
              s += blk[yy * gw + xx]; c++;
            }
          }
          sm[by * gw + bx] = c ? s / c : 0;
        }
      }

      /* 4) 감마 LUT — 어두울수록 강하게 */
      var dark = clamp((o.preDarkLum - med) / o.preDarkLum, 0, 1);
      if (darkFrac > 0.45 && dark < 0.35) dark = 0.35;   /* 빔 화면이 시야에 걸린 장면 */
      var gam = 1 + (o.preGamma - 1) * dark;
      var LUT = new Uint8ClampedArray(256);
      for (k = 0; k < 256; k++) LUT[k] = 255 * Math.pow(k / 255, 1 / gam);

      /* 5) 픽셀 보정 */
      var lvl = (P.level === undefined) ? 2 : P.level;
      var loc = o.preLocal * dark * (lvl >= 2 ? 1 : (lvl >= 1 ? 0.85 : 0.6));
      var target = o.preTarget;
      var sat = o.preSat + (lvl >= 3 ? -0.02 : 0);

      /* 화이트밸런스 — 장면 평균 R:G:B 를 서로 같게 맞춘다(형광등·LED 색 번짐 제거)
         과보정으로 색이 뒤집히지 않도록 0.78~1.30 안에서만 움직인다. */
      var wbR = 1, wbG = 1, wbB = 1;
      if (lvl >= 2 && sumN > 0) {
        var mr = sumR / sumN, mg = sumG / sumN, mb = sumB / sumN;
        var mall = (mr + mg + mb) / 3;
        if (mr > 4 && mg > 4 && mb > 4) {
          wbR = clamp(mall / mr, 0.78, 1.30);
          wbG = clamp(mall / mg, 0.78, 1.30);
          wbB = clamp(mall / mb, 0.78, 1.30);
        }
      }

      /* 시간 잡음 제거 — 아주 어두울 때만 직전 프레임과 0.65:0.35 로 섞는다(지연 ~1프레임) */
      var np = w * h;
      var denoise = denoiseOn() && med < o.preDenoiseLum && lvl >= 2;
      if (denoise) {
        if (!P.prev || P.prev.length !== np * 3) P.prev = new Uint8ClampedArray(np * 3);
        if (P.prevW !== w || P.prevH !== h || !P.prevOk) { P.prevOk = false; }
      }

      for (y = 0; y < h; y++) {
        by = (y / BW) | 0;
        var row = y * w;
        for (x = 0; x < w; x++) {
          p = (row + x) * 4;
          rr = d[p]; gg = d[p + 1]; bb = d[p + 2];
          var gain = 1;
          if (loc > 0.01) {
            var local = sm[by * gw + ((x / BW) | 0)];
            gain = 1 + loc * (clamp(Math.pow(target / Math.max(8, local), 0.65), o.preGainMin, o.preGainMax) - 1);
          }
          var nr = LUT[rr] * gain * wbR, ng = LUT[gg] * gain * wbG, nb = LUT[bb] * gain * wbB;
          if (sat !== 1) {
            var nl = nr * 0.299 + ng * 0.587 + nb * 0.114;
            nr = nl + (nr - nl) * sat; ng = nl + (ng - nl) * sat; nb = nl + (nb - nl) * sat;
          }
          nr = nr > 255 ? 255 : nr; ng = ng > 255 ? 255 : ng; nb = nb > 255 ? 255 : nb;
          if (denoise && P.prevOk) {
            var q = (row + x) * 3;
            nr = nr * 0.65 + P.prev[q] * 0.35;
            ng = ng * 0.65 + P.prev[q + 1] * 0.35;
            nb = nb * 0.65 + P.prev[q + 2] * 0.35;
            P.prev[q] = nr; P.prev[q + 1] = ng; P.prev[q + 2] = nb;
          } else if (denoise) {
            var q2 = (row + x) * 3;
            P.prev[q2] = nr; P.prev[q2 + 1] = ng; P.prev[q2 + 2] = nb;
          }
          d[p] = nr;
          d[p + 1] = ng;
          d[p + 2] = nb;
        }
      }
      if (denoise) P.prevOk = true;

      /* 5-a) 색 잡음 억제 — 어두운 장면에서 색만 뭉개지게 번지는 것을 3×3 평균 쪽으로 당긴다 */
      if (lvl >= 3 && dark > 0.45) {
        var bw = w, bh2 = h;
        var cb0 = new Float32Array(np), cr0 = new Float32Array(np);
        var i2, p2;
        for (i2 = 0; i2 < np; i2++) {
          p2 = i2 * 4;
          var yy2 = d[p2] * 0.299 + d[p2 + 1] * 0.587 + d[p2 + 2] * 0.114;
          cb0[i2] = d[p2 + 2] - yy2;      /* B-Y */
          cr0[i2] = d[p2] - yy2;          /* R-Y */
        }
        for (y = 0; y < bh2; y++) {
          var yy0 = y > 0 ? y - 1 : y, yy1 = y < bh2 - 1 ? y + 1 : y;
          var q0 = yy0 * bw, q1 = y * bw, q2 = yy1 * bw;
          for (x = 0; x < bw; x++) {
            var xx0 = x > 0 ? x - 1 : x, xx1 = x < bw - 1 ? x + 1 : x;
            var ia = q1 + x;
            var ab = (cb0[q0 + xx0] + cb0[q0 + x] + cb0[q0 + xx1] +
                      cb0[q1 + xx0] + cb0[ia] + cb0[q1 + xx1] +
                      cb0[q2 + xx0] + cb0[q2 + x] + cb0[q2 + xx1]) / 9;
            var ar = (cr0[q0 + xx0] + cr0[q0 + x] + cr0[q0 + xx1] +
                      cr0[q1 + xx0] + cr0[ia] + cr0[q1 + xx1] +
                      cr0[q2 + xx0] + cr0[q2 + x] + cr0[q2 + xx1]) / 9;
            var p3 = ia * 4;
            var yl = d[p3] * 0.299 + d[p3 + 1] * 0.587 + d[p3 + 2] * 0.114;
            var nb2 = yl + (cb0[ia] * 0.45 + ab * 0.55);
            var nr2 = yl + (cr0[ia] * 0.45 + ar * 0.55);
            var ng2 = (yl - 0.299 * nr2 - 0.114 * nb2) / 0.587;
            d[p3] = nr2 < 0 ? 0 : (nr2 > 255 ? 255 : nr2);
            d[p3 + 1] = ng2 < 0 ? 0 : (ng2 > 255 ? 255 : ng2);
            d[p3 + 2] = nb2 < 0 ? 0 : (nb2 > 255 ? 255 : nb2);
          }
        }
      }

      /* 5-b) 언샤프 마스크 — 저조도에서 뭉개진 어깨·팔·다리 윤곽을 살린다.
         3×3 평균과의 차이를 더한다(과하면 노이즈가 늘어 강도를 낮춘다). */
      if (lvl >= 1 && o.preUnsharp > 0) {
        var sharp = o.preUnsharp * (lvl >= 2 ? 1 : 0.5);
        var lw = w, lh = h;
        var lumA = new Float32Array(np);
        for (y = 0; y < lh; y++) {
          var prow = y * lw;
          for (x = 0; x < lw; x++) {
            p = (prow + x) * 4;
            lumA[prow + x] = d[p] * 0.299 + d[p + 1] * 0.587 + d[p + 2] * 0.114;
          }
        }
        for (y = 0; y < lh; y++) {
          var y0 = y > 0 ? y - 1 : y, y1 = y < lh - 1 ? y + 1 : y;
          var r0 = y0 * lw, r1 = y * lw, r2 = y1 * lw;
          for (x = 0; x < lw; x++) {
            var x0 = x > 0 ? x - 1 : x, x1 = x < lw - 1 ? x + 1 : x;
            var sum = lumA[r0 + x0] + lumA[r0 + x] + lumA[r0 + x1] +
                      lumA[r1 + x0] + lumA[r1 + x] + lumA[r1 + x1] +
                      lumA[r2 + x0] + lumA[r2 + x] + lumA[r2 + x1];
            var dif = (lumA[r1 + x] - sum / 9) * sharp;
            if (dif > -0.4 && dif < 0.4) continue;
            p = (r1 + x) * 4;
            var a2 = d[p] + dif, b2 = d[p + 1] + dif, c2 = d[p + 2] + dif;
            d[p] = a2 < 0 ? 0 : (a2 > 255 ? 255 : a2);
            d[p + 1] = b2 < 0 ? 0 : (b2 > 255 ? 255 : b2);
            d[p + 2] = c2 < 0 ? 0 : (c2 > 255 ? 255 : c2);
          }
        }
      }
      ctx.putImageData(img, 0, 0);
      P.frames++;
      P.applied++;
      var ms = nowMs() - t0;
      P.cost = P.cost ? P.cost * 0.8 + ms * 0.2 : ms;
      /* 보정이 예산(30ms)을 넘으면 윤곽 → 색잡음 → WB 순서로 한 단계씩 약하게.
         첫 몇 프레임(JIT·캔버스 준비)은 느릴 수 있으니 평균으로만 판단한다. */
      var costLimit = o.preCostLimit || 30;
      if (P.frames > 6 && P.cost > costLimit && P.level > 0) {
        P.slow = (P.slow || 0) + 1;
        if (P.slow >= 3) {
          P.level--;
          P.slow = 0;
          try { console.info('[도장사람] 저조도 보정이 느려 한 단계 줄입니다 (' + Math.round(P.cost) + 'ms, level ' + P.level + ')'); } catch (e) { }
        }
      } else P.slow = 0;
      P.last = { lum: Math.round(med), mean: Math.round(lum), gain: Math.round(gam * 100) / 100, gamma: Math.round(gam * 100) / 100, apply: 1, ms: Math.round(ms), level: (P.level === undefined ? 3 : P.level), wb: Math.round(((wbR + wbG + wbB) / 3) * 100) / 100, dn: denoise ? 1 : 0, bright: bright / Math.max(1, n) };
      return P.canvas;
    } catch (e) {
      P.on = false;
      return video;
    }
  }

  function preStats() {
    var P = preState();
    return { on: P.on, applied: P.applied, frames: P.frames, ms: Math.round(P.cost), level: P.level === undefined ? 3 : P.level, last: P.last };
  }

  /* 지금 장면이 어두운가(보정이 걸릴 만큼) — 1명 진입 조건을 더 풀지 결정한다 */
  function sceneDark() {
    var P = preState();
    return !!(P.on && P.last && P.last.apply && P.last.lum > 0 && P.last.lum < 90);
  }

  /* ==========================================================================
     사람 유지 추적기 (DojangPeople.track)
     --------------------------------------------------------------------------
     한 프레임의 자세 결과를 그대로 쓰지 않고 "사람 칸(slot)"에 담아 둔다.
       · 새 사람 : 지금처럼 엄격한 조건을 모두 통과해야 새 칸을 얻는다(사물 방지)
       · 있던 사람: 훨씬 관대한 조건(keep*)으로 같은 칸에 붙는다
       · 한두 프레임 놓치면 마지막 위치·속도로 자리를 예측해 holdMs(2.2초)까지
         칸을 비우지 않는다. 그동안 게임 판정은 계속 그 사람을 본다.
     놀이마다 따로 있던 추적 코드가 이 목록을 그대로 받아 쓰면 된다.
     ========================================================================== */
  var TRACK = null;

  function createTracker(opt) {
    opt = opt || {};
    var o = cfg(opt.cfg);
    var keepCfg = {
      minKeyVis: o.keepMinKeyVis, minKeyHits: o.keepMinKeyHits,
      minShoulderVis: o.keepMinShoulderVis, minAvgVis: o.keepMinAvgVis
    };
    var T = {
      slots: [], tLast: 0, uid: 0,
      stats: { feeds: 0, held: 0, heldTotal: 0, entered: 0, expired: 0, dropouts: 0, maxAge: 0, live: 0 },
      lastOut: []
    };

    function boxOK(box, q, strict, oo) {
      var minH = box.feetCut
        ? (strict ? oo.minBoxHPartial : oo.keepMinBoxHPartial)
        : (strict ? oo.minBoxH : oo.keepMinBoxH);
      if (box.h < minH) return false;
      var ar = box.w / box.h;
      var lo = strict ? oo.minAspect : oo.keepMinAspect;
      var hi = strict ? oo.maxAspect : oo.keepMaxAspect;
      return ar >= lo && ar <= hi;
    }

    T.reset = function () {
      T.slots = []; T.tLast = 0; T.lastOut = []; T.pend = null; T.rc = null;
      T.stats.live = 0;
    };

    T.feed = function (list, fopt) {
      /* 게임이 {solo:false} 를 주면(신호 대결처럼 두 명이 필요한 놀이) 다인원 추적 */
      var solo = (fopt && fopt.solo !== undefined) ? !!fopt.solo : soloOn();
      if (solo) return T.feedSolo(list, fopt);
      return T.feedMulti(list, fopt);
    };

    T.feedMulti = function (list, fopt) {
      fopt = fopt || {};
      var tt = (fopt.now === undefined) ? nowMs() : fopt.now;
      var dt = T.tLast ? clamp((tt - T.tLast) / 1000, 0.008, 0.35) : 0.033;
      T.tLast = tt;
      var map = fopt.map || null;
      var maxP = fopt.maxPeople || o.numPoses;
      var holdS = (fopt.holdMs === undefined ? o.holdMs : fopt.holdMs) / 1000;
      T.stats.feeds++;

      /* 1) 후보 — 유지 기준(관대)으로 거른다 */
      var cands = [], i, k, lm, box, q, qs;
      for (i = 0; (list && i < list.length); i++) {
        lm = list[i];
        if (!lm) continue;
        q = quality(lm, keepCfg);
        if (!q.ok) continue;
        box = boxOf(lm, map, o);
        if (!box) continue;
        if (!boxOK(box, q, false, o)) continue;
        qs = quality(lm, o);
        cands.push({
          lm: lm, box: box, q: q,
          strict: qs.ok && boxOK(box, q, true, o)
        });
      }

      /* 2) 예측 위치로 짝짓기 (가까운 순서로 하나씩) */
      var pairs = [];
      for (i = 0; i < T.slots.length; i++) {
        var s0 = T.slots[i];
        var px = s0.cx + s0.vx * dt, py = s0.cy + s0.vy * dt;
        for (k = 0; k < cands.length; k++) {
          var c0 = cands[k];
          var sr = c0.box.h / Math.max(0.05, s0.h);
          if (sr < o.sizeRatioMin || sr > o.sizeRatioMax) continue;
          var dist = Math.sqrt(Math.pow(c0.box.cx - px, 2) + Math.pow((c0.box.cy - py) * 1.1, 2)) / Math.max(0.08, s0.h);
          if (dist > o.matchRadius) continue;
          pairs.push({ s: i, c: k, cost: dist + 0.6 * Math.abs(Math.log(sr)) });
        }
      }
      pairs.sort(function (a, b) { return a.cost - b.cost; });
      var sUsed = {}, cUsed = {};
      for (i = 0; i < pairs.length; i++) {
        var pr = pairs[i];
        if (sUsed[pr.s] || cUsed[pr.c]) continue;
        sUsed[pr.s] = 1; cUsed[pr.c] = 1;
        var s = T.slots[pr.s], c = cands[pr.c], b = c.box;
        var a2 = c.strict ? 0.78 : 0.5;      /* 흐릿한 프레임은 덜 따라가 떨림을 줄인다 */
        var odx = b.cx - s.cx, ody = b.cy - s.cy;
        s.x += (b.x - s.x) * 0.72; s.y += (b.y - s.y) * 0.72;
        s.w += (b.w - s.w) * a2; s.h += (b.h - s.h) * a2;
        s.cx = s.x + s.w / 2; s.cy = s.y + s.h / 2;
        s.shX = b.shX; s.shY = b.shY; s.hipY = b.hipY; s.torso = b.torso;
        if (dt > 0.01) {
          s.vx = clamp(s.vx * 0.55 + clamp(odx / dt, -3, 3) * 0.45, -3, 3);
          s.vy = clamp(s.vy * 0.55 + clamp(ody / dt, -3, 3) * 0.45, -3, 3);
        }
        s.lm = c.lm;
        s.at = tt; s.miss = 0;
        s.lx = s.cx; s.ly = s.cy;
        s.strict = c.strict;
        s.hits = (s.hits || 0) + 1;
      }

      /* 3) 새 사람 — 엄격한 조건을 통과한 후보만 */
      for (k = 0; k < cands.length; k++) {
        if (cUsed[k]) continue;
        if (!cands[k].strict) continue;
        if (T.slots.length >= maxP) break;
        var nb = cands[k].box;
        T.slots.push({
          id: ++T.uid,
          x: nb.x, y: nb.y, w: nb.w, h: nb.h,
          cx: nb.cx, cy: nb.cy, lx: nb.cx, ly: nb.cy,
          shX: nb.shX, shY: nb.shY, hipY: nb.hipY, torso: nb.torso,
          vx: 0, vy: 0, lm: cands[k].lm, at: tt, miss: 0, hits: 1, strict: true,
          born: tt
        });
        T.stats.entered++;
      }

      /* 4) 놓친 칸 — 예측으로 버티고, holdMs 가 지나면 지운다 */
      var keep = [], out = [];
      for (i = 0; i < T.slots.length; i++) {
        var sl = T.slots[i];
        var age = (tt - sl.at) / 1000;
        if (age > holdS) {
          T.stats.expired++;
          continue;
        }
        if (age > 0) {
          /* 마지막으로 본 자리에서 속도만큼만 앞으로, 총 이동은 제한한다 */
          var reach = Math.min(age, 0.6);
          var cap = o.holdMaxDrift * sl.h;
          var dx = clamp(sl.vx * reach, -cap, cap);
          var dy = clamp(sl.vy * reach, -cap, cap);
          sl.cx = sl.lx + dx; sl.cy = sl.ly + dy;
          sl.x = sl.cx - sl.w / 2; sl.y = sl.cy - sl.h / 2;
          sl.miss++;
        }
        sl.age = age;
        keep.push(sl);
      }
      T.slots = keep;

      /* 5) 게임에 넘길 목록 (사람 칸 순서 = 왼쪽→오른쪽) */
      var held = 0;
      var list2 = T.slots.slice(0).sort(function (a, b) { return a.cx - b.cx; });
      for (i = 0; i < list2.length; i++) {
        var sl2 = list2[i];
        var isHeld = sl2.miss > 0;
        if (isHeld) held++;
        out.push({
          id: sl2.id, lm: sl2.lm,
          x: sl2.x, y: sl2.y, w: sl2.w, h: sl2.h,
          cx: sl2.cx, cy: sl2.cy, shX: sl2.shX, shY: sl2.shY, hipY: sl2.hipY,
          torso: sl2.torso, feetCut: false,
          keyVis: 5, avgVis: isHeld ? 0.2 : 0.8,
          held: isHeld, live: !isHeld, age: isHeld ? Math.round(sl2.age * 100) / 100 : 0
        });
        if (isHeld && sl2.age > T.stats.maxAge) T.stats.maxAge = sl2.age;
      }
      T.stats.held = held;
      T.stats.heldTotal += held;
      T.lastOut = out;
      return out;
    };

    /* ------------------------------------------------------------------
       1명 모드 추적 — 사람 칸은 항상 하나(1번)이고, 번호가 절대 바뀌지 않는다.
       ------------------------------------------------------------------ */
    function soloEntryCfg() {
      var e = (sceneDark() ? (o.soloEntryDark || o.soloEntry) : (o.soloEntry || {}));
      return {
        minKeyVis: e.minKeyVis, minKeyHits: e.minKeyHits,
        minShoulderVis: e.minShoulderVis, minAvgVis: e.minAvgVis
      };
    }

    function soloEntryBoxOK(box) {
      var e = (sceneDark() ? (o.soloEntryDark || o.soloEntry) : (o.soloEntry || {}));
      var minH = box.feetCut ? e.minBoxHPartial : e.minBoxH;
      if (!(box.h >= minH)) return false;
      var ar = box.w / box.h;
      return ar >= e.minAspect && ar <= o.maxAspect;
    }

    /* 1-euro 필터 — 떨림은 줄이고 빠른 움직임은 그대로 따라간다 */
    function alphaOf(cut, dt) {
      var tau = 1 / (2 * Math.PI * Math.max(0.01, cut));
      return 1 / (1 + tau / Math.max(0.0001, dt));
    }
    function fNew(v) { return { x: v, d: 0 }; }
    function fStep(st, x, dt) {
      if (!filterOn()) { st.d = 0; st.x = x; return x; }
      var raw = (x - st.x) / dt;
      st.d = st.d + alphaOf(o.filterD, dt) * (raw - st.d);
      var cut = o.filterMin + o.filterBeta * Math.abs(st.d);
      st.x = st.x + alphaOf(cut, dt) * (x - st.x);
      return st.x;
    }

    T.feedSolo = function (list, fopt) {
      fopt = fopt || {};
      var tt = (fopt.now === undefined) ? nowMs() : fopt.now;
      var dt = T.tLast ? clamp((tt - T.tLast) / 1000, 0.008, 0.35) : 0.033;
      T.tLast = tt;
      var map = fopt.map || null;
      var holdS = (fopt.holdMs === undefined ? (sceneDark() ? o.soloHoldDarkMs : o.soloHoldMs) : fopt.holdMs) / 1000;
      T.stats.feeds++;

      var s = T.slots.length ? T.slots[0] : null;
      var i, lm, box, q, cands = [];
      var entryCfg = soloEntryCfg();

      /* 1) 후보
         · 칸이 아직 없을 때  : 완화된 진입 기준(사물 오검출 방지)
         · 칸이 있을 때(놓친 뒤 포함) : 유지 기준 그대로. 여기서 진입 기준(더 엄격)을
           쓰면 잡았던 아이가 잠깐 놓인 사이 후보에서 아예 빠져 버린다. */
      var candCfg = s ? keepCfg : entryCfg;
      for (i = 0; (list && i < list.length); i++) {
        lm = list[i];
        if (!lm) continue;
        q = quality(lm, candCfg);
        if (!q.ok) continue;
        box = boxOf(lm, map, o);
        if (!box) continue;
        if (s ? !boxOK(box, q, false, o) : !soloEntryBoxOK(box)) continue;
        cands.push({ lm: lm, box: box, hits: q.hits });
      }

      /* 2) 아직 아무도 없을 때 — 0.3초 이상 같은 자리에 안정되게 잡혀야 1번 입장 */
      if (!s) {
        if (!cands.length) { T.pend = null; T.stats.held = 0; T.lastOut = []; return []; }
        var best = null, bd = 9e9;
        for (i = 0; i < cands.length; i++) {
          var b0 = cands[i].box;
          /* 화면 중앙·아래쪽에 가깝고, 박스가 큰(가까운) 사람을 고른다 */
          var dd0 = Math.sqrt(Math.pow(b0.cx - 0.5, 2) + Math.pow(b0.cy - 0.62, 2) * 0.6) / Math.max(0.12, b0.h);
          dd0 -= (b0.w * b0.h) * 2.5;
          if (dd0 < bd) { bd = dd0; best = cands[i]; }
        }
        var pb = best.box;
        if (T.pend && Math.abs(pb.cx - T.pend.cx) < 0.14 && Math.abs(pb.cy - T.pend.cy) < 0.18) {
          T.pend.hits++;
        } else {
          T.pend = { cx: pb.cx, cy: pb.cy, hits: 1, since: tt };
        }
        T.pend.box = pb;
        if (!T.pend.since || (tt - T.pend.since) < o.soloEnterMs || T.pend.hits < 2) {
          T.stats.held = 0; T.lastOut = [];
          if (!T.pend.since) T.pend.since = tt;
          return [];
        }
        s = {
          id: 1, x: pb.x, y: pb.y, w: pb.w, h: pb.h, cx: pb.cx, cy: pb.cy,
          lx: pb.cx, ly: pb.cy, vx: 0, vy: 0, lm: best.lm, at: tt, miss: 0,
          live: true, born: tt, hits: 1, age: 0,
          f: { cx: fNew(pb.cx), cy: fNew(pb.cy), w: fNew(pb.w), h: fNew(pb.h) }
        };
        T.slots = [s]; T.pend = null; T.rc = null;
        T.stats.entered++;
      }

      /* 3) 지금 잡고 있는 사람과 짝짓기 (예측 위치 기준)
         1.2초 넘게 완전히 놓쳤다면 '재획득 모드' — 이때는 크기 비율(sr)과 거리(dd)로
         후보를 버리지 않는다. 아이가 발차기하며 화면 반대편으로 뛰거나 카메라 앞뒤로
         움직여 키가 0.35배·2.5배로 달라져도 1번으로 반드시 다시 잡는다. */
      var missT = (tt - s.at) / 1000;
      var reach = Math.min(dt, 0.2);
      var predX = s.cx + s.vx * reach, predY = s.cy + s.vy * reach;
      var reacq = !s.live && missT >= (o.soloSwitchMs / 1000);
      var lim = reacq ? o.soloReacqRadius : o.matchRadius;
      var pick = null, pickD = 9e9;
      for (i = 0; i < cands.length; i++) {
        var cb = cands[i].box;
        var dd = Math.sqrt(Math.pow(cb.cx - predX, 2) + Math.pow((cb.cy - predY) * 1.1, 2)) / Math.max(0.08, s.h);
        if (!reacq) {
          /* 짧게 놓친 동안은 예전처럼 가까운 같은 사람만 붙인다(지나가는 사람 방지) */
          var sr = cb.h / Math.max(0.05, s.h);
          var rMin = s.live ? o.sizeRatioMin : o.soloSizeMin;
          var rMax = s.live ? o.sizeRatioMax : o.soloSizeMax;
          if (sr < rMin || sr > rMax) continue;
          if (dd > lim) continue;
        }
        /* 재획득 모드에서도 가까운 후보를 먼저 고른다 */
        if (dd < pickD) { pickD = dd; pick = cands[i]; }
      }

      /* 재획득 확인 — 같은 자리에 2프레임(≈150ms)만 잡히면 받는다(예전 0.5초·5프레임).
         5.5초(어두우면 6초) 넘게 놓쳤던 사람은 기다리지 않고 그 자리에서 바로 잡는다. */
      if (pick && reacq) {
        if (missT >= holdS) {
          T.rc = null;
        } else {
          var nb0 = pick.box;
          if (T.rc && Math.abs(nb0.cx - T.rc.cx) < o.soloReacqTolX && Math.abs(nb0.cy - T.rc.cy) < o.soloReacqTolY) {
            T.rc.hits++;
          } else {
            T.rc = { cx: nb0.cx, cy: nb0.cy, hits: 1, since: tt };
          }
          if (T.rc.hits < o.soloReacqHits && (tt - T.rc.since) < o.soloReacqMs) pick = null;
        }
      }

      if (pick) {
        var nb = pick.box;
        var vx = (nb.cx - s.cx) / Math.max(0.02, dt);
        var vy = (nb.cy - s.cy) / Math.max(0.02, dt);
        s.vx = clamp(s.vx * 0.5 + clamp(vx, -3, 3) * 0.5, -3, 3);
        s.vy = clamp(s.vy * 0.5 + clamp(vy, -3, 3) * 0.5, -3, 3);
        var fcx, fcy, fw, fh;
        if (reacq) {
          /* 오래 놓친 뒤 다시 잡은 프레임은 필터를 새 자리에서 새로 시작한다.
             예전 자리에서 부드럽게 따라가면 다음 프레임에 거리·크기 제한에 걸려
             또 '놓침'으로 돌아가 버린다. */
          s.f = { cx: fNew(nb.cx), cy: fNew(nb.cy), w: fNew(nb.w), h: fNew(nb.h) };
          fcx = nb.cx; fcy = nb.cy; fw = nb.w; fh = nb.h;
          s.vx = 0; s.vy = 0;
        } else {
          fcx = fStep(s.f.cx, nb.cx, dt); fcy = fStep(s.f.cy, nb.cy, dt);
          fw = fStep(s.f.w, nb.w, dt); fh = fStep(s.f.h, nb.h, dt);
        }
        s.lx = fcx; s.ly = fcy;
        s.cx = fcx; s.cy = fcy; s.w = fw; s.h = fh;
        s.x = fcx - fw / 2; s.y = fcy - fh / 2;
        s.shX = nb.shX; s.shY = nb.shY; s.hipY = nb.hipY; s.torso = nb.torso;
        s.lm = pick.lm; s.at = tt; s.miss = 0; s.live = true; s.hits++; s.age = 0;
        if (pick.hits >= 4) s.solid = true;   /* 어깨·엉덩이가 제대로 잡힌 적이 있으면 지문처럼 쓴다 */
        T.rc = null;
      } else {
        /* 놓쳤다 — 칸은 지우지 않고 마지막 위치·속도로 예측만 한다 */
        s.miss++;
        s.live = false;
        s.age = (tt - s.at) / 1000;
        var drift = Math.min(s.age, 0.7);
        var cap = o.holdMaxDrift * s.h;
        s.cx = s.lx + clamp(s.vx * drift, -cap, cap);
        s.cy = s.ly + clamp(s.vy * drift, -cap, cap);
        s.x = s.cx - s.w / 2; s.y = s.cy - s.h / 2;
        s.vx *= 0.92; s.vy *= 0.92;
        /* 5.5초(어두우면 6초)가 지나도 칸을 지우지 않는다 — live 만 false 로 둔다 */
      }

      T.stats.held = s.live ? 0 : 1;
      T.stats.heldTotal += s.live ? 0 : 1;
      if (s.live) T.stats.live++;
      if (!s.live && s.age > T.stats.maxAge) T.stats.maxAge = s.age;

      var out = [{
        id: 1, lm: s.lm, solo: true,
        x: s.x, y: s.y, w: s.w, h: s.h, cx: s.cx, cy: s.cy,
        shX: s.shX, shY: s.shY, hipY: s.hipY, torso: s.torso, feetCut: false,
        keyVis: 5, avgVis: s.live ? 0.85 : 0.2,
        held: !s.live, live: !!s.live,
        age: s.live ? 0 : Math.round(s.age * 100) / 100
      }];
      T.lastOut = out;
      return out;
    };

    /* ROI 재탐지·HUD가 보는 지금 상태 */
    T.slotState = function () {
      var s = T.slots[0];
      if (!s) return null;
      return { live: !!s.live, cx: s.cx, cy: s.cy, w: s.w, h: s.h, lm: s.lm, miss: s.miss, age: s.age || 0 };
    };

    T.info = function () {
      return { slots: T.slots.length, held: T.stats.held, stats: T.stats };
    };
    return T;
  }

  /* 페이지 하나에 하나면 충분하다. 놀이는 DojangPeople.track(list, opt) 만 부르면 된다. */
  function track(list, opt) {
    if (!TRACK) TRACK = createTracker(opt && opt.cfg ? { cfg: opt.cfg } : null);
    return TRACK.feed(list, opt);
  }
  function trackReset() { if (TRACK) TRACK.reset(); }
  function trackInfo() { return TRACK ? TRACK.info() : { slots: 0, held: 0 }; }

  /* ==========================================================================
     ROI 확대 재탐지 + 한 프레임 추론 (DojangPeople.detectVideo)
     --------------------------------------------------------------------------
     전체 프레임에서 추적자를 놓치면, 마지막 랜드마크가 있던 자리를 2.2배로 넓혀
     잘라 낸 뒤 640px 급으로 다시 키워 모델에 한 번 더 넣는다. 멀리 있거나 어두운
     아이는 전체 프레임에서는 작게 잡혀 관절 visibility 가 낮지만, 잘라 키우면
     사람이 화면을 가득 채우므로 인식률이 크게 올라간다.
     부하는 2프레임에 1번만(roiEvery) 쓰고, 1명 모드에서만 동작한다.
     ========================================================================== */
  var ROI = { frame: 0, tried: 0, hits: 0, cv: null, cx: null, ms: 0, last: null, lmr: null, lmrTry: false, lmrFail: false };

  function roiStats() {
    return { tried: ROI.tried, hits: ROI.hits, ms: Math.round(ROI.ms), last: ROI.last,
             ready: !!ROI.lmr, fail: !!ROI.lmrFail };
  }

  /* 잘라 낸 영역용 단일 인물 인스턴스.
     메인 인스턴스는 VIDEO 모드로 전체 프레임을 계속 추적한다. 그 인스턴스에
     다른 크기의 캔버스를 밀어 넣으면 "타임스탬프가 뒤로 간다"는 오류가 나고
     내부 추적 상태가 깨져 오히려 사람을 놓친다. 그래서 ROI 는 반드시 자기
     인스턴스(ROI.lmr)가 준비된 뒤에만 돌린다(준비 전에는 건너뛰고, 첫 호출에서
     미리 불러 둔다). */
  function roiLandmarker() {
    if (ROI.lmr) return ROI.lmr;
    if (!ROI.lmrTry && !ROI.lmrFail) {
      ROI.lmrTry = true;
      loadFor({
        key: modelKind() + ':roi',
        cfg: {
          numPoses: 1, minPoseDetectionConfidence: 0.30,
          minPosePresenceConfidence: 0.30, minTrackingConfidence: 0.25
        }
      }).then(function (e) { ROI.lmr = e.lm; ROI.lmrTry = false; })
        ['catch'](function () { ROI.lmrFail = true; ROI.lmrTry = false; });
    }
    return null;   /* 아직 준비 중 — 이번 프레임은 전체 패스 결과만 쓴다 */
  }

  function roiCrop(src, st, ts) {
    var lmArr = st && st.lm;
    if (!lmArr || !src) return null;
    var x0 = 1, y0 = 1, x1 = 0, y1 = 0, n = 0, i, p;
    for (i = 0; i < lmArr.length && i < 33; i++) {
      p = lmArr[i];
      if (!p) continue;
      var v = (typeof p.visibility === 'number') ? p.visibility : 1;
      if (v < 0.2) continue;
      if (p.x < x0) x0 = p.x;
      if (p.x > x1) x1 = p.x;
      if (p.y < y0) y0 = p.y;
      if (p.y > y1) y1 = p.y;
      n++;
    }
    if (n < 4 || !(x1 > x0) || !(y1 > y0)) return null;
    var bw = Math.max(0.06, x1 - x0), bh = Math.max(0.10, y1 - y0);
    var ccx = (x0 + x1) / 2, ccy = (y0 + y1) / 2;
    var ex = CONFIG.roiExpand || 2.2;
    /* 얼굴 위·발 아래까지 여유를 둔다(랜드마크는 머리끝·발끝을 정확히 안 준다) */
    var ax0 = clamp(ccx - bw * ex / 2 - 0.02, 0, 1);
    var ax1 = clamp(ccx + bw * ex / 2 + 0.02, 0, 1);
    var ay0 = clamp(ccy - bh * ex / 2 - bh * 0.16, 0, 1);
    var ay1 = clamp(ccy + bh * ex / 2 + bh * 0.14, 0, 1);
    var sw0 = src.videoWidth || src.width, sh0 = src.videoHeight || src.height;
    if (!sw0 || !sh0) return null;
    var sx = ax0 * sw0, sy = ay0 * sh0, sw = (ax1 - ax0) * sw0, sh = (ay1 - ay0) * sh0;
    if (sw < 24 || sh < 24) return null;
    var scale = Math.min(2.0, (CONFIG.roiWorkMax || 640) / Math.max(sw, sh));
    var cw = Math.max(64, Math.round(sw * scale)), chh = Math.max(64, Math.round(sh * scale));
    if (!ROI.cv) {
      ROI.cv = document.createElement('canvas');
      ROI.cx = ROI.cv.getContext('2d');
    }
    /* 키울 때 선명도 유지(바이큐빅) */
    ROI.cx.imageSmoothingEnabled = true;
    if ('imageSmoothingQuality' in ROI.cx) ROI.cx.imageSmoothingQuality = 'high';
    if (ROI.cv.width !== cw || ROI.cv.height !== chh) { ROI.cv.width = cw; ROI.cv.height = chh; }
    try { ROI.cx.drawImage(src, sx, sy, sw, sh, 0, 0, cw, chh); } catch (e) { return null; }

    var lmr = roiLandmarker();
    if (!lmr) return null;
    var t0 = nowMs();
    var res = null;
    try { res = lmr.detectForVideo(ROI.cv, ts + 0.4); } catch (e) { return null; }
    ROI.ms = ROI.ms ? ROI.ms * 0.8 + (nowMs() - t0) * 0.2 : (nowMs() - t0);
    if (!res || !res.landmarks || !res.landmarks.length) return null;
    var best = res.landmarks[0], outLm = new Array(best.length), k;
    for (k = 0; k < best.length; k++) {
      var q = best[k] || {};
      outLm[k] = {
        x: ax0 + q.x * (ax1 - ax0), y: ay0 + q.y * (ay1 - ay0),
        z: q.z, visibility: q.visibility
      };
    }
    return { lm: outLm, box: { x: ax0, y: ay0, w: ax1 - ax0, h: ay1 - ay0 } };
  }

  /* 게임은 pose.lm.detectForVideo(...) 대신 이것만 부르면 된다.
     돌려주는 값은 MediaPipe 결과와 같은 모양({landmarks:[...]})이다. */
  function detectVideo(lmr, video, ts, opt) {
    opt = opt || {};
    var out = { landmarks: [], roi: false, ms: 0 };
    if (!lmr || !video) return out;
    var t0 = nowMs();
    var src = frame(video);
    try {
      var res = lmr.detectForVideo(src, ts);
      if (res && res.landmarks) out.landmarks = res.landmarks;
    } catch (e) {
      out.err = String((e && e.message) || e);
    }
    out.ms = Math.round(nowMs() - t0);

    if (soloOn() && roiOn() && !out.err && !ROI.lmrFail) {
      roiLandmarker();      /* 첫 프레임에 ROI 전용 인스턴스를 미리 불러 둔다 */
      var st = TRACK ? TRACK.slotState() : null;
      /* 12초 넘게 사라진 사람은 ROI 를 쉬고(부하 제한) 일반 패스에 맡긴다 */
      if (st && !st.live && st.lm && (st.age || 0) < 12) {
        ROI.frame++;
        /* 완전히 놓친 직후 0.6초는 매 프레임, 그 뒤에는 2프레임에 1번 */
        var burst = st.age < (CONFIG.roiBurstMs || 600) / 1000;
        if (burst || ROI.frame % Math.max(1, CONFIG.roiEvery || 2) === 0) {
          var got = roiCrop(src, st, ts);
          ROI.tried++;
          if (got) {
            out.landmarks = out.landmarks.concat([got.lm]);
            out.roi = true;
            ROI.hits++;
            ROI.last = { box: got.box, ms: Math.round(ROI.ms) };
          }
        }
      }
    }
    return out;
  }

  /* 추론이 느리면(80ms 초과) 작업 해상도를 640 → 512 로 내린다(프레임을 건너뛰지 않는다) */
  function adaptWork(avgMs) {
    if (!(avgMs > 0)) return workMax();
    if (avgMs > 80 && workMax() > CONFIG.preWorkMin) WORK.max = CONFIG.preWorkMin;
    return workMax();
  }

  /* 게임이 다음 추론까지 기다릴 시간(초). 0 = 매 프레임 */
  function detectGap(costMs, floor) {
    var c = costMs || 0;
    if (c <= 80) return 0;
    return clamp(c / 1000 * 0.9, (floor === undefined ? 0.08 : floor), 0.22);
  }

  /* ==========================================================================
     모습 지문 (얼굴·상의 색) · 인원 고정(Lock)이 쓰는 재료
     --------------------------------------------------------------------------
     포즈 랜드마크만으로는 "그 아이"와 "갑자기 들어온 다른 사람"을 구분할 수 없다.
     그래서 머리(코·눈 주변 = 피부·머리카락)와 몸통(어깨~엉덩이 = 도복·옷)을
     작은 캔버스에 48×48 로 그려 색 분포(4×4×4 RGB 히스토그램)를 뽑는다.
     같은 사람은 조명이 조금 달라도 분포가 비슷하고, 다른 사람(특히 어른)은
     머리카락·얼굴 크기·옷 색이 달라 거리가 크게 벌어진다.
     ========================================================================== */
  var SIGS = 48;
  var sigCtx = null;

  function sigCanvasCtx() {
    if (!sigCtx) {
      var c = document.createElement('canvas');
      c.width = SIGS; c.height = SIGS;
      sigCtx = c.getContext('2d', { willReadFrequently: true });
    }
    return sigCtx;
  }

  function histOf(src, sx, sy, sw, sh) {
    if (!(sw > 1) || !(sh > 1)) return null;
    var c = sigCanvasCtx();
    c.clearRect(0, 0, SIGS, SIGS);
    try { c.drawImage(src, sx, sy, sw, sh, 0, 0, SIGS, SIGS); } catch (e) { return null; }
    var d;
    try { d = c.getImageData(0, 0, SIGS, SIGS).data; } catch (e) { return null; }
    /* 색은 밝기에 흔들리지 않게 "색상 비율"(r:g:b)로 본다.
       조명이 밝아지거나 어두워져도 같은 옷·같은 피부는 같은 값이 나온다. */
    var bins = new Float32Array(64), lumB = new Float32Array(4);
    var n = 0, lum = 0, dark = 0;
    for (var i = 0; i < d.length; i += 4) {
      var r = d[i], g = d[i + 1], b = d[i + 2];
      var s = r + g + b;
      var l = r * 0.299 + g * 0.587 + b * 0.114;
      lum += l; n++;
      if (s < 45) { dark++; continue; }                 /* 거의 검정 → 색 비율이 의미 없음 */
      var ri = (r * 8 / s) | 0, gi = (g * 8 / s) | 0;
      if (ri > 7) ri = 7; if (gi > 7) gi = 7;
      bins[ri * 8 + gi]++;
      lumB[l < 64 ? 0 : (l < 128 ? 1 : (l < 192 ? 2 : 3))]++;
    }
    if (!n) return null;
    var col = Math.max(1, n - dark);
    for (var k = 0; k < 64; k++) bins[k] /= col;
    for (var m = 0; m < 4; m++) lumB[m] /= Math.max(1, col);
    return { h: bins, lumB: lumB, lum: lum / n, dark: dark / n };
  }

  function histDist(a, b) {
    if (!a || !b) return 1;
    var s = 0, i;
    for (i = 0; i < 64; i++) s += Math.abs(a.h[i] - b.h[i]);
    var dCol = Math.min(1, s / 2);
    var dLum = 0;
    if (a.lumB && b.lumB) {
      var t = 0;
      for (i = 0; i < 4; i++) t += Math.abs(a.lumB[i] - b.lumB[i]);
      dLum = Math.min(1, t / 2);
    }
    var dDark = Math.abs((a.dark || 0) - (b.dark || 0));
    return Math.min(1, dCol * 0.78 + dLum * 0.14 + dDark * 0.08);
  }

  /* 영상 프레임 + 랜드마크 → 모습 지문. 판단할 수 없으면 null */
  function signature(video, lm) {
    if (!video || !video.videoWidth || !lm) return null;
    var vw = video.videoWidth, vh = video.videoHeight;
    function P(i) {
      var p = lm[i];
      if (!p) return null;
      if (typeof p.visibility === 'number' && p.visibility < 0.25) return null;
      return { x: p.x * vw, y: p.y * vh };
    }
    var sL = P(11), sR = P(12);
    if (!sL || !sR) return null;
    var shW = Math.hypot(sL.x - sR.x, sL.y - sR.y);
    if (!(shW > 6)) return null;
    var shX = (sL.x + sR.x) / 2, shY = (sL.y + sR.y) / 2;

    /* 머리: 코(없으면 눈 사이, 그것도 없으면 어깨 위 추정) */
    var nose = P(0);
    if (!nose) {
      var eL = P(2), eR = P(5);
      nose = (eL && eR) ? { x: (eL.x + eR.x) / 2, y: (eL.y + eR.y) / 2 } : { x: shX, y: shY - shW * 1.05 };
    }
    var hHalfW = shW * 0.62, hHalfH = shW * 0.82;
    var head = histOf(video,
      nose.x - hHalfW, nose.y - hHalfH * 1.05, hHalfW * 2, hHalfH * 2);

    /* 몸통: 어깨 ~ 엉덩이 */
    var hL = P(23), hR = P(24);
    var hipY = (hL && hR) ? (hL.y + hR.y) / 2 : shY + shW * 1.35;
    var topY = shY + shW * 0.10;
    var botY = Math.max(topY + shW * 0.5, hipY);
    var x0 = Math.min(sL.x, sR.x) - shW * 0.42;
    var x1 = Math.max(sL.x, sR.x) + shW * 0.42;
    var shrink = (x1 - x0) * 0.10;
    var torso = histOf(video, x0 + shrink, topY, (x1 - x0) - shrink * 2, botY - topY);

    if (!head && !torso) return null;
    return { head: head, torso: torso, shW: shW, at: (global.performance && performance.now) ? performance.now() : Date.now() };
  }

  function sigDist(a, b) {
    if (!a || !b) return 1;
    var dHead = a.head && b.head ? histDist(a.head, b.head) : 0;
    var dTorso = a.torso && b.torso ? histDist(a.torso, b.torso) : 0;
    if (!a.head || !b.head) return dTorso;
    if (!a.torso || !b.torso) return dHead;
    return 0.55 * dHead + 0.45 * dTorso;
  }

  /* ==========================================================================
     인원 고정(Lock)
     --------------------------------------------------------------------------
     게임이 시작될 때 화면에 잡힌 사람들을 "고정 슬롯"으로 잡아 둔다.
     그 뒤로는 ① 몸 크기(키)와 ② 모습 지문이 맞는 감지 결과만 기존 슬롯에
     붙이고, 맞지 않는 사람(지나가는 학부모·다른 아이·사범)은 새 슬롯을 만들지
     않고 그냥 무시한다.  → 기존 아이의 인식이 새 사람에게 넘어가지 않는다.
     ========================================================================== */
  var LOCK_DEFAULTS = {
    graceMs: 2500,      /* 고정 직후 이 시간 동안은 늦게 들어온 아이도 받아 준다 */
    sizeMin: 0.72,      /* 키(박스 높이) 비율 허용 범위 */
    sizeMax: 1.42,
    sigMax: 0.42,       /* 모습 지문 거리 허용치(작을수록 엄격) */
    sigSoft: 1.25,      /* sigMax 의 이 배수까지는 "잠깐 달라 보임"으로 보고 통과 */
    badFrames: 6        /* 연속 이 프레임 넘게 다를 때만 다른 사람으로 본다(0.2~0.4초) */
  };

  function makeLock(opts) {
    opts = opts || {};
    var now = function () { return (global.performance && performance.now) ? performance.now() : Date.now(); };
    var L = {
      on: false,
      slots: {},
      graceUntil: 0,
      opts: {
        graceMs: opts.graceMs === undefined ? LOCK_DEFAULTS.graceMs : opts.graceMs,
        sizeMin: opts.sizeMin === undefined ? LOCK_DEFAULTS.sizeMin : opts.sizeMin,
        sizeMax: opts.sizeMax === undefined ? LOCK_DEFAULTS.sizeMax : opts.sizeMax,
        sigMax: opts.sigMax === undefined ? LOCK_DEFAULTS.sigMax : opts.sigMax,
        sigSoft: opts.sigSoft === undefined ? LOCK_DEFAULTS.sigSoft : opts.sigSoft,
        badFrames: opts.badFrames === undefined ? LOCK_DEFAULTS.badFrames : opts.badFrames
      },
      stats: { rejected: 0, accepted: 0, joined: 0 },
      _video: null,
      onChange: opts.onChange || null
    };

    function changed() { if (L.onChange) { try { L.onChange(L); } catch (e) { } } }

    L.count = function () { return Object.keys(L.slots).length; };

    /* 지금 화면에 잡힌 사람들로 고정한다. 한 명도 없으면 고정하지 않는다. */
    L.capture = function (players, video) {
      var slots = {}, n = 0;
      for (var i = 0; i < (players || []).length; i++) {
        var p = players[i];
        if (!p || p.demo) continue;
        var sig = p.lm ? signature(video, p.lm) : null;
        slots[p.id] = { sig: sig, h: p.h || 0.3, w: p.w || 0.2, at: now() };
        n++;
      }
      if (!n) return 0;
      L.slots = slots;
      L.on = true;
      L.graceUntil = now() + L.opts.graceMs;
      L.stats = { rejected: 0, accepted: 0, joined: 0 };
      changed();
      return n;
    };

    L.release = function () {
      L.on = false;
      L.slots = {};
      changed();
    };

    /* 새 사람을 받아도 되는 때인가 (고정 전이거나, 고정 직후 잠깐) */
    L.canAdd = function () { return !L.on || now() < L.graceUntil; };

    /* 고정 중에 새로 들어온 아이를 슬롯에 추가 */
    L.addSlot = function (player, video) {
      if (!player) return;
      L.slots[player.id] = {
        sig: player.lm ? signature(video, player.lm) : null,
        h: player.h || 0.3, w: player.w || 0.2, at: now()
      };
      L.stats.joined++;
      changed();
    };

    /* 이 감지 결과가 이 사람의 것인가? (크기 + 모습 지문) */
    function sigOf(det) {
      if (!det || !det.lm) return null;
      if (det.__sig === undefined) det.__sig = signature(L._video, det.lm);
      return det.__sig;
    }

    function sizeOK(slot, det) {
      var h = det && (det.h || (det.box && det.box.h));
      if (!h || !slot.h) return true;
      var r = h / slot.h;
      return r >= L.opts.sizeMin && r <= L.opts.sizeMax;
    }

    /* 잠깐 놓쳤던 아이의 빈 자리 찾기 (방금까지 보이던 자리는 재사용 금지) */
    function findLostSlot(det) {
      var t = now(), best = null, bestD = 9;
      var sigCap = L.opts.sigMax * (L.opts.sigSoft || 1.15);
      for (var k in L.slots) {
        var s = L.slots[k];
        if (t - s.at < 400) continue;
        if (!sizeOK(s, det)) continue;
        var sig = sigOf(det);
        if (!sig || !s.sig) continue;
        var d = sigDist(s.sig, sig);
        if (d <= sigCap && d < bestD) { bestD = d; best = k; }
      }
      return best;
    }

    L.match = function (player, det, video) {
      if (video) L._video = video;
      if (!L.on || !player) return true;
      var slot = L.slots[player.id];
      if (!slot) return L.canAdd();       /* 고정 전에 비어 있던 슬롯 */

      if (!sizeOK(slot, det)) { L.stats.rejected++; return false; }
      /* 유지(hysteresis) 중인 감지 결과는 지문을 다시 재지 않는다.
         화면에 안 보이는 사람의 마지막 랜드마크로 지문을 뜨면 엉뚱한 색이 나온다. */
      if (det && det.held) { slot.at = now(); L.stats.accepted++; return true; }
      var sig = sigOf(det);
      if (!sig) return true;              /* 지금은 판단할 수 없다 → 그대로 인정 */
      if (!slot.sig) { slot.sig = sig; return true; }
      var d = sigDist(slot.sig, sig);
      if (d > L.opts.sigMax) {
        /* 고개를 돌리거나 흔들린 순간, 또는 저조도로 색이 뭉개진 프레임에서는
           지문 거리가 잠깐 커진다. 이때 바로 끊으면 아이가 계속 사라진다.
           ① 조금만 다른 경우(sigSoft 배수까지)는 그대로 인정하고 지문을 천천히 적응시킨다
           ② 크게 달라도 badFrames 만큼 연속으로 달라야 "다른 사람"으로 본다 */
        if (d <= L.opts.sigMax * (L.opts.sigSoft || 1.25)) {
          slot.bad = 0;
          slot.at = now();
          L.stats.accepted++;
          return true;
        }
        slot.bad = (slot.bad || 0) + 1;
        if (slot.bad >= (L.opts.badFrames || 6)) {
          slot.bad = 0;
          L.stats.rejected++;
          return false;
        }
        return true;
      }
      slot.bad = 0;
      /* 조명이 천천히 바뀌는 것은 따라간다 */
      if (slot.sig.head && sig.head) {
        for (var i = 0; i < 64; i++) slot.sig.head.h[i] = slot.sig.head.h[i] * 0.88 + sig.head.h[i] * 0.12;
        slot.sig.head.lum = slot.sig.head.lum * 0.88 + sig.head.lum * 0.12;
      }
      if (slot.sig.torso && sig.torso) {
        for (var j = 0; j < 64; j++) slot.sig.torso.h[j] = slot.sig.torso.h[j] * 0.88 + sig.torso.h[j] * 0.12;
        slot.sig.torso.lum = slot.sig.torso.lum * 0.88 + sig.torso.lum * 0.12;
      }
      var h = det && (det.h || (det.box && det.box.h));
      if (h) slot.h = slot.h * 0.9 + h * 0.1;
      slot.at = now();
      L.stats.accepted++;
      return true;
    };

    /* 고정 중에 이 감지 결과를 새 사람으로 받아도 되나?
       (고정 직후 유예 / 잠깐 놓쳤던 아이가 돌아온 경우만 허용) */
    L.allows = function (det, video) {
      if (video) L._video = video;
      if (!L.on || L.canAdd()) return true;
      var k = findLostSlot(det);
      if (k) {
        if (det) det.__lockSlot = k;
        return true;
      }
      return false;
    };

    /* 고정 슬롯을 그대로 물려받거나(돌아온 아이), 유예 중이면 새 자리를 만든다 */
    L.adopt = function (player, det, video) {
      if (!player) return;
      if (video) L._video = video;
      var k = det && det.__lockSlot;
      if (k && L.slots[k]) {
        var s = L.slots[k];
        s.at = now();
        s.bad = 0;
        if (k !== player.id) {
          delete L.slots[k];
          L.slots[player.id] = s;
        }
        L.stats.joined++;
        changed();
        return;
      }
      L.slots[player.id] = {
        sig: sigOf(det) || (player.lm ? signature(L._video, player.lm) : null),
        h: player.h || 0.3, w: player.w || 0.2, at: now(), bad: 0
      };
      L.stats.joined++;
      changed();
    };

    L.info = function () {
      return { on: L.on, count: L.count(), grace: L.on && now() < L.graceUntil, stats: L.stats, opts: L.opts };
    };

    /* 테스트용: 사람 하나와 프레임의 지문 거리 */
    L.dist = function (player, det, video) {
      var slot = L.slots[player.id];
      if (!slot || !slot.sig || !det || !det.lm) return -1;
      var sig = det.__sig === undefined ? signature(video, det.lm) : det.__sig;
      if (!sig) return -1;
      return sigDist(slot.sig, sig);
    };

    return L;
  }

  /* ---------- 움직임 감지 폴백용(사람 인정 조건을 훨씬 엄격히) ---------- */
  function motionOK(box, opt) {
    var o = cfg(opt);
    if (!box) return false;
    if (!(box.h >= o.motionMinH)) return false;
    var ar = box.w / box.h;
    if (ar < o.motionMinAspect || ar > o.motionMaxAspect) return false;
    return true;
  }

  /* ---------- 느린 PC 감지 → lite ---------- */
  var costs = [], downgraded = false;

  function noteCost(ms) {
    if (typeof ms !== 'number' || !(ms > 0)) return 'keep';
    costs.push(ms);
    if (costs.length > 24) costs.shift();
    if (costs.length >= 8) {
      var sorted0 = costs.slice(0).sort(function (a, b) { return a - b; });
      adaptWork(sorted0[Math.floor(sorted0.length / 2)]);   /* 80ms 넘으면 작업 해상도부터 내린다 */
    }
    if (downgraded) return 'keep';
    if (modelKind() === 'lite') return 'keep';
    if (costs.length < CONFIG.slowSamples) return 'keep';
    var sorted = costs.slice(0).sort(function (a, b) { return a - b; });
    var median = sorted[Math.floor(sorted.length / 2)];
    if (median > CONFIG.slowMs) {
      downgraded = true;
      setModelKind('lite');
      try { console.info('[도장사람] 자세 인식이 느려서 lite 모델로 바꿉니다 (' + Math.round(median) + 'ms)'); } catch (e) { }
      return 'lite';
    }
    return 'keep';
  }

  function perf() {
    var avg = costs.length ? costs.reduce(function (a, b) { return a + b; }, 0) / costs.length : 0;
    return { kind: modelKind(), samples: costs.length, avg: Math.round(avg), last: costs.length ? Math.round(costs[costs.length - 1]) : 0 };
  }

  /* ---------- 상태 표시(HUD) ----------
     사범님이 현장에서 "지금 몇 명이 잡히고, 검출이 몇 fps이고, 모델이 뭔지"를
     바로 볼 수 있게 한다.  ?hud=1 로 열거나 h 키로 켜고 끈다. */
  var HUD = null;
  function hud(show) {
    if (!document || !document.body) return;
    if (!HUD) {
      var el = document.createElement('div');
      el.id = 'dojangHud';
      el.style.cssText = 'position:fixed;left:10px;bottom:10px;z-index:60;' +
        'font:700 12px/1.45 system-ui,sans-serif;color:#fff;background:rgba(12,18,36,.78);' +
        'padding:6px 10px;border-radius:10px;pointer-events:none;white-space:pre;display:none;';
      document.body.appendChild(el);
      HUD = { el: el, on: false, t: 0 };
      try {
        if (new URLSearchParams(global.location.search).get('hud') === '1') show = true;
        if (global.localStorage && localStorage.getItem('dojang.hud') === '1') show = true;
      } catch (e) { }
    }
    HUD.on = !!show;
    HUD.el.style.display = HUD.on ? 'block' : 'none';
    if (HUD.on) hudPaint();
    return HUD.on;
  }
  function hudPaint() {
    if (!HUD || !HUD.on) return;
    var info = trackInfo();
    var p = perf();
    var pre = preStats();
    var st = info.stats || {};
    var roi = roiStats();
    var solo = soloOn();
    var first;
    if (solo) {
      var ss = TRACK ? TRACK.slotState() : null;
      var mode = !ss ? '사람 없음' : (ss.live ? 'live' : ('held ' + (ss.age ? ss.age.toFixed(1) + '초' : '')));
      first = '1번 모드 · 1번 ' + mode;
    } else {
      first = '여러 명 모드 · 사람 ' + info.slots + '명' + (info.held ? ' (유지 ' + info.held + ')' : '');
    }
    var fps = p.avg ? Math.round(1000 / Math.max(1, p.avg + (pre.ms || 0))) : 0;
    HUD.el.textContent =
      first +
      '\n모델 ' + p.kind + ' · 검출 ' + fps + 'fps (' + p.avg + 'ms · 작업 ' + workMax() + 'px)' +
      '\nROI 재탐지 성공 ' + (roi.hits || 0) + '회 / 시도 ' + (roi.tried || 0) + '회' +
      '\n저조도 보정 ' + (pre.on && pre.applied ? '켜짐 ' + pre.ms + 'ms · 밝기 ' + pre.last.lum + ' · 단계 ' + pre.level : '불필요/꺼짐') +
      '\n놓침으로 지운 사람 ' + (st.expired || 0) + ' · 들어온 사람 ' + (st.entered || 0);
  }
  if (typeof setInterval === 'function') setInterval(function () { hudPaint(); }, 600);
  /* h 키: 어느 놀이에서든 인식 상태 표시를 켜고 끈다 */
  try {
    if (document && document.addEventListener) {
      document.addEventListener('keydown', function (e) {
        if (!e || (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName || ''))) return;
        if ((e.key || '').toLowerCase() === 'h') { hud(!(HUD && HUD.on)); }
      });
    }
  } catch (e) { }

  /* ==========================================================================
     화면 표시 — "1번" 라벨 + 인식 중 표시(초록 링 / 놓치면 회색 링)
     각 놀이가 자기 캔버스 좌표로 부른다: box = {x, y, w, h} (캔버스 px)
     ========================================================================== */
  function roundPath(c2, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c2.beginPath();
    c2.moveTo(x + r, y);
    c2.lineTo(x + w - r, y);
    c2.quadraticCurveTo(x + w, y, x + w, y + r);
    c2.lineTo(x + w, y + h - r);
    c2.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c2.lineTo(x + r, y + h);
    c2.quadraticCurveTo(x, y + h, x, y + h - r);
    c2.lineTo(x, y + r);
    c2.quadraticCurveTo(x, y, x + r, y);
    c2.closePath();
  }

  function drawBadge(c2, box, opt) {
    if (!c2 || !box) return;
    opt = opt || {};
    var live = opt.live !== false;
    var col = live ? '#3ddc97' : '#9aa3b5';
    var s = opt.scale || 1;
    var pad = 8 * s;
    c2.save();
    if (opt.alpha !== undefined) c2.globalAlpha = opt.alpha;
    c2.lineWidth = 6 * s;
    c2.strokeStyle = col;
    roundPath(c2, box.x - pad, box.y - pad, box.w + pad * 2, box.h + pad * 2, Math.min(30 * s, box.w * 0.32));
    c2.stroke();

    var label = opt.label || '1번';
    if (opt.ringOnly) { c2.restore(); return; }
    var fs = Math.max(15, Math.round(20 * s));
    c2.font = '700 ' + fs + 'px "Apple SD Gothic Neo", "Malgun Gothic", system-ui, sans-serif';
    var tw = c2.measureText(label).width;
    var bw = tw + fs * 1.1, bh = fs * 1.55;
    var bx = box.x - pad, by = box.y - pad - bh - 4 * s;
    if (by < 4 * s) by = box.y - pad + 4 * s;
    c2.fillStyle = col;
    roundPath(c2, bx, by, bw, bh, bh / 2);
    c2.fill();
    c2.fillStyle = '#0b1220';
    c2.textAlign = 'left';
    c2.textBaseline = 'middle';
    c2.fillText(label, bx + fs * 0.55, by + bh / 2 + 1 * s);
    if (opt.showLive) {
      c2.beginPath();
      c2.arc(bx + bw + fs * 0.7, by + bh / 2, fs * 0.26, 0, 6.2832);
      c2.fillStyle = col;
      c2.fill();
    }
    c2.restore();
  }

  global.DojangPeople = {
    version: '4.0',
    CONFIG: CONFIG,
    config: cfg,
    modelKind: modelKind,
    setModelKind: setModelKind,
    modelUrl: modelUrl,
    landmarkerOptions: landmarkerOptions,
    load: load,
    resetModel: reset,
    quality: quality,
    boxOf: boxOf,
    dedupe: dedupe,
    screen: screen,
    accept: accept,
    motionOK: motionOK,
    iou: iou,
    noteCost: noteCost,
    perf: perf,
    frame: frame,
    preStats: preStats,
    track: track,
    trackReset: trackReset,
    trackInfo: trackInfo,
    detectVideo: detectVideo,
    detectGap: detectGap,
    workMax: workMax,
    roiStats: roiStats,
    soloOn: soloOn,
    setSolo: setSolo,
    roiOn: roiOn,
    filterOn: filterOn,
    drawBadge: drawBadge,
    createTracker: createTracker,
    hud: hud,
    signature: signature,
    sigDist: sigDist,
    lock: makeLock,
    LOCK_DEFAULTS: LOCK_DEFAULTS
  };
})(window);
