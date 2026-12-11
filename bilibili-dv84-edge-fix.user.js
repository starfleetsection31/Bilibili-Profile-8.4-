// ==UserScript==
// @name         Bilibili 杜比视界与杜比全景声增强
// @namespace    local.bili.dolby.lite
// @version      3.1.2
// @description  面向 Edge MediaFoundation：解锁杜比视界 Profile 5/8.4 与杜比全景声，修复切流失败、WebGL 纹理崩溃与快进卡死
// @match        https://www.bilibili.com/video/*
// @match        https://www.bilibili.com/bangumi/play/*
// @match        https://www.bilibili.com/festival/*
// @match        https://www.bilibili.com/list/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const log = (...a) => console.info('[Bili-Dolby v3.1.2]', ...a);
  const PLAYURL_RE = /\/(x\/player\/(wbi\/)?playurl|pgc\/player\/web(\/v2)?\/playurl|ogv\/player\/.*playurl|pugv\/player\/web\/playurl)/i;

  // 0. 清理已缓存的杜比视界不支持记录，防止命中旧缓存
  try {
    const raw = localStorage.getItem('bpcc_persisted');
    if (raw && /"supported"\s*:\s*false/.test(raw) && /(?:dvh1|dvhe|:dv2)/i.test(raw)) {
      const obj = JSON.parse(raw);
      if (obj && obj.entries && typeof obj.entries === 'object') {
        let dirty = false;
        for (const k of Object.keys(obj.entries)) {
          if (/(?:dvh1|dvhe|:dv2)/i.test(k) && obj.entries[k] && obj.entries[k].supported === false) {
            delete obj.entries[k];
            dirty = true;
          }
        }
        if (dirty) localStorage.setItem('bpcc_persisted', JSON.stringify(obj));
      }
    }
  } catch {}

  // 1. 按调用栈定向伪装 UA：播放器能力检测返回 Safari，全景声检测注入 Edge/18，其余保持原生 UA
  try {
    const origUa = navigator.userAgent || '';
    if (/\bEdg\//.test(origUa) && !/\bEdge\//i.test(origUa)) {
      const patchedUa = origUa.replace(/\bEdg\//, 'Edge/18.18362 Edg/');
      const safariUa = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.6 Safari/605.1.15';
      const BROWSER_INFO_RE = /\bgetCurrentBrowserInfo\b/;
      const KEEP_EDGE_RE = /\b(?:isBrowserSupportHardwareDecodeAV1|isSupportEncoder)\b/;
      const ATMOS_RE = /\b(?:isEC3DolbyATMOSTypeSupported|getEdgeInfo)\b/;
      const desc = {
        configurable: true,
        get: () => {
          try {
            const stack = new Error().stack || '';
            if (BROWSER_INFO_RE.test(stack) && !KEEP_EDGE_RE.test(stack)) return safariUa;
            if (ATMOS_RE.test(stack)) return patchedUa;
          } catch {}
          return origUa;
        }
      };
      try {
        Object.defineProperty(Navigator.prototype, 'userAgent', desc);
      } catch {
        Object.defineProperty(navigator, 'userAgent', desc);
      }
      log('已启用定向 UA 识别');
    }
  } catch {}

  // 2. 拦截 <video> 的 WebGL 纹理上传，以 1×1 占位像素规避 MediaFoundation 崩溃
  (function installWebGLGuard() {
    const dummy = new Uint8Array([0, 0, 0, 255]);
    const inited = new WeakSet();
    const isVideoArg = (args) => typeof HTMLVideoElement !== 'undefined' && args.some(a => a instanceof HTMLVideoElement);
    for (const proto of [window.WebGLRenderingContext?.prototype, window.WebGL2RenderingContext?.prototype]) {
      if (!proto) continue;
      for (const fn of ['texImage2D', 'texSubImage2D', 'texImage3D', 'texSubImage3D']) {
        const orig = proto[fn];
        if (typeof orig !== 'function') continue;
        proto[fn] = function (...args) {
          if (!isVideoArg(args)) return orig.apply(this, args);
          if (fn === 'texImage2D' && args[0] === 0x0DE1) {
            let tex = null;
            try { tex = this.getParameter(0x8069); } catch {}
            if (tex && inited.has(tex)) return;
            try {
              const data = (args.length === 6 ? args[4] : args[7]) === 0x1401 ? dummy : null;
              const fmt = args.length === 6 ? args[3] : args[6];
              const type = args.length === 6 ? args[4] : args[7];
              orig.call(this, args[0], args[1], args[2], 1, 1, 0, fmt, type, data);
              if (tex) inited.add(tex);
            } catch {}
          }
        };
      }
    }
  })();

  // 3. 拦截 Profile 8/9 降级探测，并在 HDR 环境下放行 Profile 5/8 编码声明
  const origIsTypeSupported = window.MediaSource?.isTypeSupported?.bind(window.MediaSource);
  if (origIsTypeSupported) {
    const canHevc10 = origIsTypeSupported('video/mp4; codecs="hvc1.2.4.L153.B0"');
    window.MediaSource.isTypeSupported = function (type) {
      if (typeof type === 'string') {
        if (/codecs="hev1\.2\.4\.L120\.90"/i.test(type) && !/width=/i.test(type)) return false;
        if (canHevc10 && /codecs="(?:dvh1|dvhe)\.0[58]\./i.test(type) &&
            (window.matchMedia?.('(dynamic-range: high)').matches || window.matchMedia?.('(video-dynamic-range: high)').matches)) {
          return true;
        }
      }
      return origIsTypeSupported(type);
    };
  }

  // 4. 仅对 canDashSeamless 隐藏 changeType，切入或切出杜比视界时重建 MediaSource 避免报错
  try {
    if (typeof SourceBuffer !== 'undefined' && SourceBuffer.prototype && typeof SourceBuffer.prototype.changeType === 'function') {
      const origChangeType = SourceBuffer.prototype.changeType;
      Object.defineProperty(SourceBuffer.prototype, 'changeType', {
        configurable: true,
        get() {
          try {
            if (/\bcanDashSeamless\b/.test(new Error().stack || '')) return undefined;
          } catch {}
          return origChangeType;
        }
      });
    }
  } catch {}

  // 5. 监听 seeking/seeked，快进卡死时按需微调进度恢复播放
  (function installSeekWatchdog() {
    const attached = new WeakSet();
    const isBuffered = (v, t) => {
      try {
        for (let i = 0; i < v.buffered.length; i++) {
          if (t >= v.buffered.start(i) - 0.5 && t <= v.buffered.end(i) - 0.25) return true;
        }
      } catch {}
      return false;
    };
    const attach = (v) => {
      if (!v || attached.has(v)) return;
      attached.add(v);
      let seekTs = 0, seekedTs = 0, baseCt = -1, moveTs = 0, lastCt = -1, recTs = 0, recPos = -1, stage = 0, tid = 0, deadline = 0;
      const stop = () => { if (tid) { clearInterval(tid); tid = 0; } };
      const start = (ms) => { deadline = Math.max(deadline, performance.now() + ms); if (!tid) tid = setInterval(tick, 400); };
      function tick() {
        const now = performance.now();
        if (!v.isConnected || now > deadline) return stop();
        if (document.hidden || v.paused || v.ended || !v.duration || isNaN(v.duration)) return;
        const ct = v.currentTime;
        if (!v.seeking && seekedTs > 0 && baseCt >= 0 && Math.abs(ct - baseCt) >= 1.2) return stop();
        if (!isBuffered(v, ct)) return;
        const stuck = (v.seeking && seekTs > 0 && now - seekTs > 2000) ||
          (!v.seeking && v.readyState >= 2 && seekedTs > 0 && now - moveTs > 1800 && Math.abs(ct - lastCt) <= 0.02);
        if (!stuck) return;
        if (Math.abs(ct - recPos) >= 1.0) { stage = 0; recPos = ct; }
        if (stage >= 2) return stop();
        if (now - recTs < 1800) return;
        recTs = moveTs = now; seekTs = 0; stage++;
        deadline = Math.max(deadline, now + 8000);
        const nextT = Math.min(Math.max(0, ct + (stage === 1 ? 0.04 : 0.08)), Math.max(0, v.duration - 0.5));
        try {
          if (stage === 1) {
            v.currentTime = nextT;
          } else {
            v.pause(); v.currentTime = nextT;
            setTimeout(() => { if (v.isConnected && !v.ended) v.play().catch(() => {}); }, 35);
          }
          log(`快进卡死第 ${stage} 级恢复 @ t=${ct.toFixed(2)}s`);
        } catch {}
      }
      v.addEventListener('seeking', () => { seekTs = moveTs = performance.now(); lastCt = v.currentTime; start(15000); });
      v.addEventListener('seeked', () => { seekTs = 0; seekedTs = moveTs = performance.now(); baseCt = lastCt = v.currentTime; start(12000); });
      v.addEventListener('timeupdate', () => {
        const ct = v.currentTime;
        if (Math.abs(ct - lastCt) > 0.02) {
          lastCt = ct; moveTs = performance.now();
          if (Math.abs(ct - recPos) > 1.5) stage = 0;
          if (tid && !v.seeking && seekedTs > 0 && baseCt >= 0 && Math.abs(ct - baseCt) >= 1.2) stop();
        }
      });
      v.addEventListener('emptied', stop);
    };
    const onEv = (e) => { if (typeof HTMLVideoElement !== 'undefined' && e?.target instanceof HTMLVideoElement) attach(e.target); };
    for (const ev of ['seeking', 'play', 'loadedmetadata']) document.addEventListener(ev, onEv, { capture: true, passive: true });
  })();

  // 6. 拉取 126 轨初始化分片解析 dvvC/dvcC，将含 RPU 的 Profile 8/5 还原为 dvh1/dvhe
  const origFetch = window.fetch.bind(window);
  const probeCache = new Map();

  function parseDoviCodec(u8, origCodec) {
    for (let i = 4; i + 12 <= u8.length; i++) {
      const fcc = ((u8[i] << 24) | (u8[i + 1] << 16) | (u8[i + 2] << 8) | u8[i + 3]) >>> 0;
      if (fcc !== 0x64767643 && fcc !== 0x64766343) continue;
      const boxSize = ((u8[i - 4] << 24) | (u8[i - 3] << 16) | (u8[i - 2] << 8) | u8[i - 1]) >>> 0;
      if (boxSize < 24 || boxSize > 64 || u8[i + 4] > 2) continue;
      const b2 = u8[i + 6], b3 = u8[i + 7];
      const profile = (b2 >> 1) & 0x7f;
      const level = ((b2 & 1) << 5) | ((b3 >> 3) & 0x1f);
      const rpu = (b3 >> 2) & 1;
      if (rpu === 1 && (profile === 8 || profile === 5) && level >= 1 && level <= 20) {
        const prefix = /^hev1\./i.test(origCodec || '') ? 'dvhe' : 'dvh1';
        return `${prefix}.${String(profile).padStart(2, '0')}.${String(level).padStart(2, '0')}`;
      }
    }
    return null;
  }

  async function fetchRange(url, range) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 3500);
    try {
      const r = await origFetch(url, { credentials: 'omit', headers: { Range: 'bytes=' + range }, signal: ctrl.signal });
      if (!r.ok && r.status !== 206) return null;
      const ab = await r.arrayBuffer();
      return ab.byteLength > 0 ? new Uint8Array(ab) : null;
    } catch { return null; } finally { clearTimeout(t); }
  }

  function probeTrack(track, cid) {
    const raw = track?.baseUrl || track?.base_url || '';
    const m = raw.match(/\/([0-9]+(?:_dv[0-9]+)?-[0-9]+-[0-9]+\.m4s)(?:\?|$)/i);
    const key = m ? `m4s:${m[1]}` : (cid ? `cid:${cid}:${track.id}:${track.codecid || ''}` : '');
    if (key && probeCache.has(key)) return probeCache.get(key);

    const job = (async () => {
      const urls = [...new Set([track?.baseUrl, track?.base_url, ...(track?.backupUrl || []), ...(track?.backup_url || [])]
        .filter(u => typeof u === 'string' && u).map(u => u.replace(/^http:\/\//i, 'https://')))].slice(0, 3);
      if (!urls.length) return null;
      const initRange = track?.segment_base?.initialization || track?.SegmentBase?.Initialization || '0-2047';
      const rangeEnd = parseInt(String(initRange).split('-')[1] || '2047', 10) || 2047;
      for (const u of urls) {
        const bytes = await fetchRange(u, initRange);
        if (!bytes) continue;
        let codec = parseDoviCodec(bytes, track.codecs);
        if (!codec && rangeEnd < 8192) {
          const wider = await fetchRange(u, '0-16383');
          if (wider) codec = parseDoviCodec(wider, track.codecs);
        }
        return codec;
      }
      throw new Error('probe_fetch_failed');
    })().catch(() => { if (key) probeCache.delete(key); return null; });

    if (key) probeCache.set(key, job);
    return job;
  }

  const getContainer = p => p?.data?.dash?.video ? p.data : p?.result?.video_info?.dash?.video ? p.result.video_info : p?.result?.dash?.video ? p.result : p?.dash?.video ? p : null;

  async function patchPayload(payload, urlStr) {
    const c = getContainer(payload);
    const tracks = c?.dash?.video?.filter(v => Number(v?.id) === 126 && /^(hvc1|hev1)\./i.test(String(v.codecs || '')));
    if (!tracks?.length) return false;
    const cid = String(c.cid || (typeof urlStr === 'string' && urlStr.match(/[?&]cid=(\d+)/i)?.[1]) || '');
    let modified = false;
    await Promise.all(tracks.map(async (track) => {
      const oldCodec = track.codecs;
      const newCodec = await probeTrack(track, cid);
      if (!newCodec) return;
      track.codecs = newCodec;
      for (const f of (c.support_formats || [])) {
        if (f && Number(f.quality) === 126) {
          f.codecs = Array.isArray(f.codecs) ? (f.codecs.includes(newCodec) ? f.codecs : [newCodec, ...f.codecs.filter(x => x !== oldCodec)]) : [newCodec];
        }
      }
      modified = true;
      log(`126 轨改写: ${oldCodec} → ${newCodec}`);
    }));
    return modified;
  }

  // 7. 拦截 __playinfo__、XMLHttpRequest 与 fetch 中的 playurl 响应
  let playinfoStored, bouncedHref = '';
  try {
    Object.defineProperty(window, '__playinfo__', {
      configurable: true,
      get: () => playinfoStored,
      set(val) {
        try {
          const c = getContainer(val);
          const tracks = c?.dash?.video?.filter(v => Number(v?.id) === 126 && /^(hvc1|hev1)\./i.test(String(v.codecs || ''))) || [];
          if (tracks.length && bouncedHref !== location.href) {
            bouncedHref = location.href;
            const cid = String(c.cid || '');
            for (const t of tracks) probeTrack(t, cid);
            playinfoStored = undefined;
            return;
          }
        } catch {}
        playinfoStored = val;
      }
    });
  } catch {}

  const getDesc = (p, k) => { while (p) { const d = Object.getOwnPropertyDescriptor(p, k); if (d) return d; p = Object.getPrototypeOf(p); } return null; };
  const xhrProto = XMLHttpRequest.prototype;
  const { open: origOpen, send: origSend, addEventListener: origAddEL, removeEventListener: origRemEL } = xhrProto;
  const dRsc = getDesc(xhrProto, 'onreadystatechange'), dLoad = getDesc(xhrProto, 'onload'), dEnd = getDesc(xhrProto, 'onloadend');

  const emitListeners = (xhr, list, type, ev) => {
    for (const item of list.slice()) {
      if (item.type !== type) continue;
      try { typeof item.fn === 'function' ? item.fn.call(xhr, ev) : item.fn?.handleEvent?.(ev); } catch {}
    }
  };

  xhrProto.addEventListener = function (type, fn, opts) {
    if (this.__dv && (type === 'readystatechange' || type === 'load' || type === 'loadend')) {
      if (typeof fn === 'function' || typeof fn?.handleEvent === 'function') this.__dv.listeners.push({ type, fn });
      return;
    }
    return origAddEL.call(this, type, fn, opts);
  };
  xhrProto.removeEventListener = function (type, fn, opts) {
    if (this.__dv && (type === 'readystatechange' || type === 'load' || type === 'loadend')) {
      this.__dv.listeners = this.__dv.listeners.filter(e => !(e.type === type && e.fn === fn));
      return;
    }
    return origRemEL.call(this, type, fn, opts);
  };
  xhrProto.open = function (method, url, asyncFlag) {
    try { delete this.responseText; delete this.response; } catch {}
    const u = String(url || '');
    if (asyncFlag !== false && PLAYURL_RE.test(u)) {
      this.__dvUrl = u;
      if (!this.__dv) {
        const st = { active: true, hooked: false, rsc: dRsc?.get?.call(this) || null, load: dLoad?.get?.call(this) || null, loadend: dEnd?.get?.call(this) || null, listeners: [] };
        dRsc?.set?.call(this, null); dLoad?.set?.call(this, null); dEnd?.set?.call(this, null);
        this.__dv = st;
        for (const [p, k] of [['onreadystatechange', 'rsc'], ['onload', 'load'], ['onloadend', 'loadend']]) {
          Object.defineProperty(this, p, { configurable: true, get: () => st[k], set: fn => { st[k] = typeof fn === 'function' ? fn : null; } });
        }
      } else { this.__dv.active = true; }
    } else if (this.__dv) { this.__dv.active = false; }
    return origOpen.apply(this, arguments);
  };
  xhrProto.send = function () {
    const st = this.__dv;
    if (st && !st.hooked) {
      st.hooked = true;
      origAddEL.call(this, 'readystatechange', async (ev) => {
        if (this.readyState !== 4) {
          try { st.rsc?.call(this, ev); } catch {}
          return emitListeners(this, st.listeners, 'readystatechange', ev);
        }
        if (st.active && this.status === 200) {
          try {
            const isJson = this.responseType === 'json';
            const obj = isJson ? this.response : (typeof this.responseText === 'string' && this.responseText[0] === '{' ? JSON.parse(this.responseText) : null);
            if (obj && await patchPayload(obj, this.__dvUrl)) {
              const txt = JSON.stringify(obj);
              Object.defineProperty(this, 'responseText', { configurable: true, get: () => txt });
              Object.defineProperty(this, 'response', { configurable: true, get: () => (isJson ? obj : txt) });
            }
          } catch {}
        }
        try { st.rsc?.call(this, ev); } catch {}
        emitListeners(this, st.listeners, 'readystatechange', ev);
        if (this.status !== 0) {
          const le = new ProgressEvent('load');
          try { st.load?.call(this, le); } catch {}
          emitListeners(this, st.listeners, 'load', le);
        }
        const ee = new ProgressEvent('loadend');
        try { st.loadend?.call(this, ee); } catch {}
        emitListeners(this, st.listeners, 'loadend', ee);
      });
    }
    return origSend.apply(this, arguments);
  };

  window.fetch = async function (input, init) {
    const urlStr = typeof input === 'string' ? input : input?.url || '';
    const resp = await origFetch(input, init);
    if (!PLAYURL_RE.test(urlStr) || !resp.ok) return resp;
    try {
      const text = await resp.clone().text();
      if (!text || text[0] !== '{') return resp;
      const obj = JSON.parse(text);
      if (!await patchPayload(obj, urlStr)) return resp;
      const headers = new Headers(resp.headers);
      headers.delete('content-length');
      return new Response(JSON.stringify(obj), { status: resp.status, statusText: resp.statusText, headers });
    } catch { return resp; }
  };
})();
