// ==UserScript==
// @name         Bilibili 杜比视界 Profile 8.4 动态元数据修复 (Edge MediaFoundation)
// @namespace    local.bili.dv84.fix
// @version      2.0.0
// @description  绕过 B 站前端对 Edge 的 Profile 8/9 强行降级，并预检 126 流 MP4 init 头中的 dvvC 盒自动还原 dvh1.08.XX 触发完整杜比视界元数据
// @match        https://www.bilibili.com/video/*
// @match        https://www.bilibili.com/bangumi/play/*
// @match        https://www.bilibili.com/festival/*
// @match        https://www.bilibili.com/list/*
// @run-at       document-start
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  const LOG = '[Bili-DV84 v2]';
  const CACHE_KEY = 'bili_dv84_probe_cache_v2';
  const MAX_CACHE_ENTRIES = 200;
  const TTL_DOVI_MS = 7 * 24 * 3600 * 1000;
  const TTL_NONE_MS = 24 * 3600 * 1000;
  const PROBE_TIMEOUT_MS = 3500;

  const debugLog = [];
  window.__BILI_DV84_DEBUG__ = { version: '2.0.0', logs: debugLog };
  function logInfo(...args) {
    const line = args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    debugLog.push(line);
    console.info(LOG, ...args);
  }
  function logWarn(...args) {
    const line = 'WARN: ' + args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
    debugLog.push(line);
    console.warn(LOG, ...args);
  }

  // 1. 禁用 B 站 SourceBuffer.changeType 无缝切流，避免 Edge 158 在 hvc1/av01 <-> dvh1 切换时抛 NotSupportedError
  try {
    localStorage.setItem('bilibili_player_change_type_disabled', '1');
  } catch {}

  const origFetch = window.fetch.bind(window);
  const origIsTypeSupported = window.MediaSource && window.MediaSource.isTypeSupported
    ? window.MediaSource.isTypeSupported.bind(window.MediaSource)
    : null;
  const origAddSourceBuffer = window.MediaSource && window.MediaSource.prototype
    ? window.MediaSource.prototype.addSourceBuffer
    : null;

  // 2. 精准绕过 B 站 BufferController.tr() 把 dvh1.08.xx 替换为 hev1.2.4.L120.90 的降级逻辑
  if (origIsTypeSupported) {
    window.MediaSource.isTypeSupported = function (type) {
      if (
        typeof type === 'string' &&
        /codecs="hev1\.2\.4\.L120\.90"/i.test(type) &&
        !/width=/i.test(type)
      ) {
        logInfo('已拦截 tr() 降级探测，保留原始 Dolby Vision codec');
        return false;
      }
      return origIsTypeSupported(type);
    };
  }

  // 监控最终传给 Edge 底层引擎的 Video SourceBuffer MIME
  if (origAddSourceBuffer) {
    window.MediaSource.prototype.addSourceBuffer = function (type) {
      if (typeof type === 'string' && type.startsWith('video/')) {
        logInfo('MediaSource.addSourceBuffer →', type);
      }
      return origAddSourceBuffer.call(this, type);
    };
  }

  // 3. 跨标签页 localStorage 缓存
  function loadCache() {
    try {
      const raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return {};
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' ? parsed : {};
    } catch {
      return {};
    }
  }
  function saveCache(cache) {
    try {
      const keys = Object.keys(cache);
      if (keys.length > MAX_CACHE_ENTRIES) {
        keys.sort((a, b) => (cache[a]?.ts || 0) - (cache[b]?.ts || 0));
        const dropCount = keys.length - Math.floor(MAX_CACHE_ENTRIES * 0.75);
        for (let i = 0; i < dropCount; i++) delete cache[keys[i]];
      }
      localStorage.setItem(CACHE_KEY, JSON.stringify(cache));
    } catch {}
  }
  function getCachedProbe(key) {
    if (!key) return null;
    const c = loadCache();
    const item = c[key];
    if (!item || typeof item !== 'object') return null;
    const ttl = item.dovi ? TTL_DOVI_MS : TTL_NONE_MS;
    if (Date.now() - (item.ts || 0) > ttl) return null;
    return item;
  }
  function setCachedProbe(key, val) {
    if (!key || !val || val.reason === 'fetch_failed') return;
    const c = loadCache();
    c[key] = Object.assign({}, val, { ts: Date.now() });
    saveCache(c);
  }

  function getTrackCacheKey(track, fallbackCid) {
    const rawUrl = track?.baseUrl || track?.base_url || '';
    const m = rawUrl.match(/\/([0-9]+-[0-9]+-[0-9]+\.m4s)(?:\?|$)/i);
    if (m) return 'm4s:' + m[1];
    if (fallbackCid) return 'cid:' + fallbackCid + ':' + track.id + ':' + (track.codecid || '');
    return null;
  }

  // 4. 解析 MP4 init segment 中的 sample entry 与 dvvC / dvcC 盒
  function parseInitBoxes(u8, origCodec) {
    const entries = new Set();
    let bestDovi = null;
    const entryFourCCs = ['hvc1', 'hev1', 'dvh1', 'dvhe', 'av01', 'avc1', 'avc3'];

    for (let i = 4; i + 4 <= u8.length; i++) {
      const c0 = u8[i], c1 = u8[i + 1], c2 = u8[i + 2], c3 = u8[i + 3];
      if (c0 >= 0x61 && c0 <= 0x7a && c1 >= 0x30 && c1 <= 0x7a) {
        const tag = String.fromCharCode(c0, c1, c2, c3);
        if (entryFourCCs.includes(tag)) {
          const sz = ((u8[i - 4] << 24) | (u8[i - 3] << 16) | (u8[i - 2] << 8) | u8[i - 1]) >>> 0;
          if (sz >= 78 && sz <= 4096) entries.add(tag);
        }
      }

      const isDvvc = c0 === 0x64 && c1 === 0x76 && c2 === 0x76 && c3 === 0x43; // dvvC
      const isDvcc = c0 === 0x64 && c1 === 0x76 && c2 === 0x63 && c3 === 0x43; // dvcC
      if ((!isDvvc && !isDvcc) || i + 12 > u8.length) continue;

      const boxSize = ((u8[i - 4] << 24) | (u8[i - 3] << 16) | (u8[i - 2] << 8) | u8[i - 1]) >>> 0;
      if (boxSize < 24 || boxSize > 64) continue;

      const major = u8[i + 4];
      const minor = u8[i + 5];
      if (major > 2) continue;

      const b2 = u8[i + 6];
      const b3 = u8[i + 7];
      const b4 = u8[i + 8];

      const profile = (b2 >> 1) & 0x7f;
      const level = ((b2 & 1) << 5) | ((b3 >> 3) & 0x1f);
      const rpu = (b3 >> 2) & 1;
      const el = (b3 >> 1) & 1;
      const bl = b3 & 1;
      const compatId = (b4 >> 4) & 0x0f;

      if (profile >= 4 && profile <= 10 && level >= 1 && level <= 20) {
        bestDovi = {
          boxType: isDvvc ? 'dvvC' : 'dvcC',
          major, minor, profile, level, rpu, el, bl, compatId
        };
      }
    }

    const entryList = Array.from(entries);
    if (bestDovi && bestDovi.rpu === 1 && (bestDovi.profile === 8 || bestDovi.profile === 5)) {
      const isHev1 = /^hev1\./i.test(origCodec || '') || (!entries.has('hvc1') && entries.has('hev1'));
      const prefix = isHev1 ? 'dvhe' : 'dvh1';
      const pStr = String(bestDovi.profile).padStart(2, '0');
      const lStr = String(bestDovi.level).padStart(2, '0');
      return Object.assign({
        dovi: true,
        codec: `${prefix}.${pStr}.${lStr}`,
        entries: entryList
      }, bestDovi);
    }
    return {
      dovi: false,
      entries: entryList,
      foundBox: bestDovi || null,
      reason: bestDovi ? `rpu=${bestDovi.rpu},profile=${bestDovi.profile}` : 'no_dvvC_box'
    };
  }

  function collectCandidateUrls(track) {
    const raw = [];
    if (track?.baseUrl) raw.push(track.baseUrl);
    if (track?.base_url) raw.push(track.base_url);
    if (Array.isArray(track?.backupUrl)) raw.push(...track.backupUrl);
    if (Array.isArray(track?.backup_url)) raw.push(...track.backup_url);
    const seen = new Set();
    const out = [];
    for (const u of raw) {
      if (typeof u !== 'string' || !u) continue;
      const httpsUrl = u.replace(/^http:\/\//i, 'https://');
      if (!seen.has(httpsUrl)) {
        seen.add(httpsUrl);
        out.push(httpsUrl);
      }
    }
    return out;
  }

  async function fetchRangeBytes(url, rangeStr) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS);
    try {
      const resp = await origFetch(url, {
        credentials: 'omit',
        headers: { Range: 'bytes=' + rangeStr },
        signal: ctrl.signal
      });
      if (!resp.ok && resp.status !== 206) return null;
      const ab = await resp.arrayBuffer();
      return ab.byteLength > 0 ? new Uint8Array(ab) : null;
    } catch {
      return null;
    } finally {
      clearTimeout(timer);
    }
  }

  async function probeTrackDovi(track, fallbackCid) {
    const cacheKey = getTrackCacheKey(track, fallbackCid);
    const cached = getCachedProbe(cacheKey);
    if (cached) return Object.assign({ fromCache: true }, cached);

    const urls = collectCandidateUrls(track);
    if (!urls.length) return { dovi: false, entries: [], reason: 'no_url' };

    const initRange =
      track?.segment_base?.initialization ||
      track?.SegmentBase?.Initialization ||
      '0-2047';
    const rangeEnd = parseInt(String(initRange).split('-')[1] || '2047', 10) || 2047;

    let lastRes = { dovi: false, entries: [], reason: 'fetch_failed' };
    for (const url of urls.slice(0, 3)) {
      const bytes = await fetchRangeBytes(url, initRange);
      if (!bytes) continue;
      let parsed = parseInitBoxes(bytes, track.codecs);
      if (!parsed.dovi && rangeEnd < 8192) {
        const wider = await fetchRangeBytes(url, '0-16383');
        if (wider) parsed = parseInitBoxes(wider, track.codecs);
      }
      lastRes = parsed;
      setCachedProbe(cacheKey, parsed);
      return parsed;
    }
    return lastRes;
  }

  function extractPlayContainer(payload) {
    if (!payload || typeof payload !== 'object') return null;
    if (payload.data?.dash?.video) return payload.data;
    if (payload.result?.video_info?.dash?.video) return payload.result.video_info;
    if (payload.result?.dash?.video) return payload.result;
    if (payload.dash?.video) return payload;
    return null;
  }

  function extractCidFromPayloadOrUrl(payload, urlStr) {
    const c = extractPlayContainer(payload);
    if (c?.cid) return String(c.cid);
    if (typeof urlStr === 'string') {
      const m = urlStr.match(/[?&]cid=(\d+)/i);
      if (m) return m[1];
    }
    return '';
  }

  function applyCodecRewrite(container, track, newCodec) {
    const oldCodec = track.codecs;
    track.codecs = newCodec;
    const formats = container.support_formats;
    if (Array.isArray(formats)) {
      for (const f of formats) {
        if (f && Number(f.quality) === 126) {
          if (Array.isArray(f.codecs)) {
            if (!f.codecs.includes(newCodec)) {
              f.codecs = [newCodec, ...f.codecs.filter(x => x !== oldCodec)];
            }
          } else {
            f.codecs = [newCodec];
          }
        }
      }
    }
  }

  async function patchPlayPayloadAsync(payload, sourceLabel, urlStr) {
    const container = extractPlayContainer(payload);
    if (!container || !Array.isArray(container.dash?.video)) return false;

    const dvTracks = container.dash.video.filter(v => Number(v?.id) === 126);
    if (!dvTracks.length) return false;

    const cid = extractCidFromPayloadOrUrl(payload, urlStr);
    let modified = false;

    for (const track of dvTracks) {
      const origCodec = String(track.codecs || '');
      if (/^(dvh1|dvhe)\./i.test(origCodec)) {
        logInfo(`[${sourceLabel}] 126 轨服务端原生即为 ${origCodec}（已由 tr() 绕过保护，不降级）`);
        continue;
      }
      if (!/^(hvc1|hev1)\./i.test(origCodec)) continue;

      const probe = await probeTrackDovi(track, cid);
      if (probe.dovi && probe.codec) {
        applyCodecRewrite(container, track, probe.codec);
        modified = true;
        logInfo(
          `[${sourceLabel}] 126 轨改写成功: ${origCodec} → ${probe.codec} ` +
          `(${probe.boxType} P${probe.profile}.L${probe.level} rpu=${probe.rpu} compat=${probe.compatId} ` +
          `entries=[${(probe.entries || []).join(',')}]${probe.fromCache ? ' cache' : ''})`
        );
      } else {
        logWarn(
          `[${sourceLabel}] 126 轨(${origCodec}) init 预检未发现有效杜比元数据，原样放行 HLG ` +
          `(reason=${probe.reason}, entries=[${(probe.entries || []).join(',')}])`
        );
      }
    }
    return modified;
  }

  // 5. 拦截首屏 window.__playinfo__：命中缓存则同步改写；未命中则置空迫使首屏走异步 wbi/playurl 预检
  let playinfoStored = undefined;
  let playinfoBouncedForHref = '';
  try {
    Object.defineProperty(window, '__playinfo__', {
      configurable: true,
      get() {
        return playinfoStored;
      },
      set(val) {
        try {
          const container = extractPlayContainer(val);
          const dvTracks = container?.dash?.video?.filter(v => Number(v?.id) === 126) || [];
          const needProbeTracks = dvTracks.filter(v => /^(hvc1|hev1)\./i.test(String(v.codecs || '')));

          if (needProbeTracks.length > 0) {
            const cid = extractCidFromPayloadOrUrl(val, location.href);
            let allCached = true;
            for (const track of needProbeTracks) {
              const cached = getCachedProbe(getTrackCacheKey(track, cid));
              if (!cached) {
                allCached = false;
                break;
              }
            }
            if (allCached) {
              for (const track of needProbeTracks) {
                const origCodec = String(track.codecs || '');
                const cached = getCachedProbe(getTrackCacheKey(track, cid));
                if (cached?.dovi && cached.codec) {
                  applyCodecRewrite(container, track, cached.codec);
                  logInfo(`[__playinfo__ 缓存命中] 126 轨同步改写: ${origCodec} → ${cached.codec}`);
                } else {
                  logWarn(`[__playinfo__ 缓存命中] 126 轨(${origCodec}) 无有效 dvvC，原样放行 (${cached?.reason})`);
                }
              }
              playinfoStored = val;
              return;
            }
            if (playinfoBouncedForHref !== location.href) {
              playinfoBouncedForHref = location.href;
              logInfo('[__playinfo__] 检测到未预检的 126(hvc1) 首屏流，自动转交异步 wbi/playurl 预检...');
              playinfoStored = undefined;
              return;
            }
          } else if (dvTracks.length > 0) {
            logInfo('[__playinfo__] 126 轨原生即为:', dvTracks.map(v => v.codecs).join(', '));
          }
        } catch (err) {
          logWarn('__playinfo__ 处理异常，原样放行:', String(err));
        }
        playinfoStored = val;
      }
    });
  } catch (err) {
    logWarn('无法定义 __playinfo__ 拦截:', String(err));
  }

  // 6. 拦截 XMLHttpRequest（沿原型链向上查找 onreadystatechange / onload / onloadend）
  const PLAYURL_RE = /\/(x\/player\/(wbi\/)?playurl|pgc\/player\/web(\/v2)?\/playurl|pugv\/player\/web\/playurl)/i;

  function getProtoDesc(proto, prop) {
    let p = proto;
    while (p) {
      const d = Object.getOwnPropertyDescriptor(p, prop);
      if (d) return d;
      p = Object.getPrototypeOf(p);
    }
    return null;
  }

  const origOpen = XMLHttpRequest.prototype.open;
  const origSend = XMLHttpRequest.prototype.send;
  const origAddEL = XMLHttpRequest.prototype.addEventListener;
  const origRemEL = XMLHttpRequest.prototype.removeEventListener;
  const rscDesc = getProtoDesc(XMLHttpRequest.prototype, 'onreadystatechange');
  const loadDesc = getProtoDesc(XMLHttpRequest.prototype, 'onload');
  const loadendDesc = getProtoDesc(XMLHttpRequest.prototype, 'onloadend');

  function installXhrProxy(xhr) {
    if (xhr.__dv84_state) return;
    const state = {
      rsc: rscDesc?.get ? rscDesc.get.call(xhr) : null,
      load: loadDesc?.get ? loadDesc.get.call(xhr) : null,
      loadend: loadendDesc?.get ? loadendDesc.get.call(xhr) : null,
      listeners: []
    };
    if (rscDesc?.set) rscDesc.set.call(xhr, null);
    if (loadDesc?.set) loadDesc.set.call(xhr, null);
    if (loadendDesc?.set) loadendDesc.set.call(xhr, null);
    xhr.__dv84_state = state;

    for (const [prop, key] of [['onreadystatechange', 'rsc'], ['onload', 'load'], ['onloadend', 'loadend']]) {
      Object.defineProperty(xhr, prop, {
        configurable: true,
        get() { return state[key]; },
        set(fn) { state[key] = typeof fn === 'function' ? fn : null; }
      });
    }
  }

  function invokeListeners(xhr, list, type, ev) {
    for (const item of list.slice()) {
      if (item.type !== type) continue;
      try {
        if (typeof item.fn === 'function') item.fn.call(xhr, ev);
        else if (item.fn && typeof item.fn.handleEvent === 'function') item.fn.handleEvent(ev);
      } catch (err) {
        logWarn('XHR listener 异常:', type, String(err));
      }
    }
  }

  XMLHttpRequest.prototype.addEventListener = function (type, fn, opts) {
    if (this.__dv84_state && (type === 'readystatechange' || type === 'load' || type === 'loadend')) {
      if (typeof fn === 'function' || (fn && typeof fn.handleEvent === 'function')) {
        this.__dv84_state.listeners.push({ type, fn, opts });
      }
      return;
    }
    return origAddEL.call(this, type, fn, opts);
  };

  XMLHttpRequest.prototype.removeEventListener = function (type, fn, opts) {
    if (this.__dv84_state && (type === 'readystatechange' || type === 'load' || type === 'loadend')) {
      this.__dv84_state.listeners = this.__dv84_state.listeners.filter(e => !(e.type === type && e.fn === fn));
      return;
    }
    return origRemEL.call(this, type, fn, opts);
  };

  XMLHttpRequest.prototype.open = function (method, url, asyncFlag) {
    const u = String(url || '');
    if (asyncFlag !== false && PLAYURL_RE.test(u)) {
      this.__dv84_url = u;
      installXhrProxy(this);
    }
    return origOpen.apply(this, arguments);
  };

  XMLHttpRequest.prototype.send = function () {
    const xhr = this;
    const state = xhr.__dv84_state;
    if (state) {
      origAddEL.call(xhr, 'readystatechange', async function (ev) {
        if (xhr.readyState !== 4) {
          if (state.rsc) try { state.rsc.call(xhr, ev); } catch {}
          invokeListeners(xhr, state.listeners, 'readystatechange', ev);
          return;
        }
        try {
          if (xhr.status === 200) {
            const isJson = xhr.responseType === 'json';
            const rawText = !isJson ? xhr.responseText : null;
            const obj = isJson
              ? xhr.response
              : (typeof rawText === 'string' && rawText.startsWith('{') ? JSON.parse(rawText) : null);

            if (obj && typeof obj === 'object') {
              const changed = await patchPlayPayloadAsync(obj, 'XHR', xhr.__dv84_url || '');
              if (changed) {
                const patchedText = JSON.stringify(obj);
                Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => patchedText });
                Object.defineProperty(xhr, 'response', { configurable: true, get: () => (isJson ? obj : patchedText) });
              }
            }
          }
        } catch (err) {
          logWarn('XHR playurl 处理异常，原样放行:', String(err));
        }

        if (state.rsc) try { state.rsc.call(xhr, ev); } catch (err) { logWarn('rsc 异常:', String(err)); }
        invokeListeners(xhr, state.listeners, 'readystatechange', ev);
        if (xhr.status !== 0) {
          const loadEv = new ProgressEvent('load');
          if (state.load) try { state.load.call(xhr, loadEv); } catch (err) { logWarn('load 异常:', String(err)); }
          invokeListeners(xhr, state.listeners, 'load', loadEv);
        }
        const endEv = new ProgressEvent('loadend');
        if (state.loadend) try { state.loadend.call(xhr, endEv); } catch (err) { logWarn('loadend 异常:', String(err)); }
        invokeListeners(xhr, state.listeners, 'loadend', endEv);
      });
    }
    return origSend.apply(this, arguments);
  };

  // 7. 拦截 window.fetch
  window.fetch = async function (input, init) {
    const urlStr = typeof input === 'string' ? input : (input && input.url) || '';
    const resp = await origFetch(input, init);
    if (!PLAYURL_RE.test(urlStr) || !resp.ok) return resp;

    try {
      const cloned = resp.clone();
      const text = await cloned.text();
      if (!text || text[0] !== '{') return resp;
      const obj = JSON.parse(text);
      const changed = await patchPlayPayloadAsync(obj, 'fetch', urlStr);
      if (!changed) return resp;
      const headers = new Headers(resp.headers);
      headers.delete('content-length');
      return new Response(JSON.stringify(obj), {
        status: resp.status,
        statusText: resp.statusText,
        headers
      });
    } catch (err) {
      logWarn('fetch playurl 处理异常，原样放行:', String(err));
      return resp;
    }
  };
})();