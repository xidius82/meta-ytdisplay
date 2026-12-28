(() => {
  'use strict';

  const STORAGE = {
    apiKey: 'ytdisplay_api_key',
    saved: 'ytdisplay_saved',
    history: 'ytdisplay_history',
    channels: 'ytdisplay_channels',
  };

  const API_BASE = 'https://www.googleapis.com/youtube/v3';
  const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

  // Safe storage helpers
  function getStorage(key, fallback = '') {
    try {
      const val = localStorage.getItem(key);
      return val === null ? fallback : val;
    } catch {
      return fallback;
    }
  }

  function setStorage(key, val) {
    try {
      localStorage.setItem(key, val);
    } catch {
      // ignore quota or restricted WebView errors
    }
  }

  function removeStorage(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      // ignore restricted WebView errors
    }
  }

  const state = {
    apiKey: getStorage(STORAGE.apiKey, ''),
    currentView: 'home',
    currentCat: '0',
    catWindowHours: 48,
    searchQuery: '',
    lastSearchParams: null,
    nextPageToken: '',
    trendingReqId: 0,
    searchReqId: 0,
    ytReady: false,
    ytLoadTimer: null,
    player: null,
    playerReady: false,
    pendingPlayerOpts: null,
    currentVideo: null,
    speedIndex: 1,
    activeLib: 'saved',
    activeVoiceRec: null,
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  // Storage helpers
  function loadList(key) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  function saveList(key, list) {
    try {
      localStorage.setItem(key, JSON.stringify(list));
    } catch {
      // ignore quota errors
    }
  }

  function formatNumber(n) {
    const num = Number(n);
    if (!Number.isFinite(num)) return '';
    if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1).replace('.0', '')}M`;
    if (num >= 1_000) return `${(num / 1_000).toFixed(1).replace('.0', '')}K`;
    return String(num);
  }

  function parseDurationSeconds(iso) {
    if (!iso) return 0;
    const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return 0;
    return Number(m[1] || 0) * 3600 + Number(m[2] || 0) * 60 + Number(m[3] || 0);
  }

  function isShortVideo(sn, cd) {
    const sec = parseDurationSeconds(cd?.duration);
    if (sec > 0 && sec <= 120) return true;
    if (/#shorts?\b/i.test(sn?.title || '')) return true;
    return false;
  }

  function formatDuration(iso) {
    if (!iso) return '';
    const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
    if (!m) return '';
    const h = Number(m[1] || 0);
    const min = Number(m[2] || 0);
    const sec = Number(m[3] || 0);
    if (h > 0) return `${h}:${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
    return `${min}:${String(sec).padStart(2, '0')}`;
  }

  function formatRelativeDate(iso) {
    if (!iso) return '';
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return '';
    const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSec < 3600) return `${Math.max(1, Math.floor(diffSec / 60))}m fa`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h fa`;
    const days = Math.floor(diffSec / 86400);
    if (days < 7) return `${days}g fa`;
    if (days < 30) return `${Math.floor(days / 7)} sett fa`;
    if (days < 365) {
      const months = Math.floor(days / 30);
      return months === 1 ? '1 mese fa' : `${months} mesi fa`;
    }
    const years = Math.floor(days / 365);
    return years === 1 ? '1 anno fa' : `${years} anni fa`;
  }

  function decodeHtml(str) {
    const el = document.createElement('textarea');
    el.innerHTML = str || '';
    return el.value;
  }

  function setStatus(el, msg, kind = '') {
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
      el.classList.remove('error', 'ok');
      return;
    }
    el.textContent = msg;
    el.classList.remove('hidden', 'error', 'ok');
    if (kind) el.classList.add(kind);
  }

  const VALID_VIEWS = ['home', 'search', 'player', 'library', 'key'];

  function viewFromHash() {
    const h = (window.location.hash || '').replace(/^#/, '');
    return VALID_VIEWS.includes(h) ? h : null;
  }

  // Navigation (uses standard browser history + popstate)
  function switchView(name, { pushHistory = true } = {}) {
    if (!VALID_VIEWS.includes(name)) return;
    const changed = state.currentView !== name;
    state.currentView = name;
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
    $$('.tab').forEach((t) => {
      const active = t.dataset.view === name;
      t.classList.toggle('active', active);
      if (active) t.setAttribute('aria-current', 'page');
      else t.removeAttribute('aria-current');
    });
    if (pushHistory && (changed || viewFromHash() !== name)) {
      try {
        window.history.pushState({ view: name }, '', `#${name}`);
      } catch {
        // ignore history errors in restricted frames
      }
    }
    if (name === 'library') renderLibrary();
    if (name === 'home' && !$('#homeList').children.length && state.apiKey) {
      loadTrending(state.currentCat);
    }
  }

  // YouTube Data API v3 helper
  async function ytFetch(endpoint, params = {}) {
    if (!state.apiKey) {
      throw new Error('Inserisci prima la tua YouTube Data API v3 key nella scheda Key.');
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      throw new Error('Connessione assente. Apri Libreria per i contenuti salvati.');
    }
    const url = new URL(`${API_BASE}/${endpoint}`);
    Object.entries(params).forEach(([k, v]) => {
      if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v));
    });
    url.searchParams.set('key', state.apiKey);

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 10000) : null;

    try {
      const res = await fetch(url.toString(), controller ? { signal: controller.signal } : undefined);
      if (!res.ok) {
        let detail = `Errore HTTP ${res.status}`;
        let reason = '';
        try {
          const data = await res.json();
          reason = data?.error?.errors?.[0]?.reason || '';
          if (data?.error?.message) detail = data.error.message;
        } catch {
          // ignore parse errors
        }
        if (reason === 'quotaExceeded' || reason === 'rateLimitExceeded' || res.status === 429) {
          detail = 'Quota giornaliera YouTube API esaurita. Apri Libreria o riprova domani.';
        } else if (reason === 'keyInvalid' || reason === 'API_KEY_INVALID') {
          detail = 'API key non valida. Controllala nella scheda Key.';
        } else if (reason === 'ipRefererBlocked' || reason === 'accessNotConfigured') {
          detail = 'API key bloccata dalle restrizioni del dominio o API non abilitata.';
        } else if (reason === 'commentsDisabled') {
          detail = 'Commenti disabilitati per questo video.';
        }
        const err = new Error(detail);
        err.reason = reason;
        err.status = res.status;
        throw err;
      }
      return res.json();
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error('Connessione lenta o scaduta. Riprova.');
      }
      throw err;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  // Card rendering
  function createCard(item, onClick) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'card';
    btn.setAttribute('role', 'listitem');

    const img = document.createElement('img');
    img.className = item.kind === 'channel' ? 'card-thumb round' : 'card-thumb';
    img.loading = 'lazy';
    img.decoding = 'async';
    img.alt = '';
    img.onerror = () => {
      img.onerror = null;
      img.src = './icon.svg';
    };
    img.src = item.thumb || './icon.svg';

    const body = document.createElement('div');
    body.className = 'card-body';

    const title = document.createElement('div');
    title.className = 'card-title';
    title.textContent = item.title || 'Senza titolo';

    const meta = document.createElement('div');
    meta.className = 'card-meta';
    if (item.badge) {
      const badge = document.createElement('span');
      badge.className = 'card-badge';
      badge.textContent = item.badge;
      meta.appendChild(badge);
    }
    const metaText = document.createElement('span');
    metaText.textContent = item.meta || item.channelTitle || '';
    meta.appendChild(metaText);

    body.append(title, meta);
    btn.append(img, body);
    btn.addEventListener('click', onClick);
    return btn;
  }

  function renderItems(container, items) {
    container.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'status-line';
      empty.textContent = 'Nessun elemento trovato.';
      container.appendChild(empty);
      return;
    }
    items.forEach((item) => {
      container.appendChild(
        createCard(item, () => {
          if (item.kind === 'channel') {
            openChannel(item);
          } else if (item.kind === 'playlist') {
            openPlaylist(item);
          } else {
            openVideo(item);
          }
        })
      );
    });
  }

  function mapVideoItem(v) {
    const sn = v.snippet || {};
    const st = v.statistics || {};
    const cd = v.contentDetails || {};
    const dur = formatDuration(cd.duration);
    const views = st.viewCount ? `${formatNumber(st.viewCount)} visual.` : '';
    const when = formatRelativeDate(sn.publishedAt);
    return {
      kind: 'video',
      id: typeof v.id === 'string' ? v.id : v.id?.videoId,
      title: decodeHtml(sn.title),
      channelId: sn.channelId || '',
      channelTitle: decodeHtml(sn.channelTitle),
      description: sn.description || '',
      thumb: sn.thumbnails?.medium?.url || sn.thumbnails?.high?.url || sn.thumbnails?.default?.url || '',
      badge: dur,
      meta: [decodeHtml(sn.channelTitle), views, when].filter(Boolean).join(' • '),
      views: st.viewCount || '',
      likes: st.likeCount || '',
      publishedAt: sn.publishedAt || '',
    };
  }

  function mapSearchItem(it) {
    const sn = it.snippet || {};
    const idObj = it.id || {};
    if (idObj.kind === 'youtube#channel' || idObj.channelId) {
      return {
        kind: 'channel',
        id: idObj.channelId,
        title: decodeHtml(sn.title),
        channelId: idObj.channelId,
        channelTitle: decodeHtml(sn.title),
        thumb: sn.thumbnails?.medium?.url || sn.thumbnails?.default?.url || '',
        badge: 'CANALE',
        meta: decodeHtml(sn.description || ''),
      };
    }
    if (idObj.kind === 'youtube#playlist' || idObj.playlistId) {
      return {
        kind: 'playlist',
        id: idObj.playlistId,
        title: decodeHtml(sn.title),
        channelId: sn.channelId || '',
        channelTitle: decodeHtml(sn.channelTitle),
        thumb: sn.thumbnails?.medium?.url || sn.thumbnails?.default?.url || '',
        badge: 'PLAYLIST',
        meta: decodeHtml(sn.channelTitle),
      };
    }
    const when = formatRelativeDate(sn.publishedAt);
    return {
      kind: 'video',
      id: idObj.videoId,
      title: decodeHtml(sn.title),
      channelId: sn.channelId || '',
      channelTitle: decodeHtml(sn.channelTitle),
      description: sn.description || '',
      thumb: sn.thumbnails?.medium?.url || sn.thumbnails?.high?.url || sn.thumbnails?.default?.url || '',
      badge: '',
      meta: [decodeHtml(sn.channelTitle), when].filter(Boolean).join(' • '),
      publishedAt: sn.publishedAt || '',
    };
  }

  const HOME_CACHE_TTL_MS = 20 * 60 * 1000; // 20 min to protect YouTube Data API search quota
  const homeCache = new Map();
  const relatedCache = new Map();

  function isItalianVideo(sn) {
    const lang = (sn?.defaultAudioLanguage || sn?.defaultLanguage || '').toLowerCase();
    return !lang || lang === 'it' || lang.startsWith('it-');
  }

  // Home / Trending (20-min cache per category/window; merges, dedupes, sorts ALL before slicing to 20)
  async function loadTrending(categoryId = '0', { forceRefresh = false } = {}) {
    const reqId = ++state.trendingReqId;
    const status = $('#homeStatus');
    const list = $('#homeList');
    if (!state.apiKey) {
      list.innerHTML = '';
      setStatus(status, 'Vai nella scheda Key e inserisci la tua YouTube Data API v3 key per vedere le tendenze.', 'error');
      return;
    }
    const hours = Number(state.catWindowHours) || 48;
    const label = hours === 24 ? '24h' : hours === 48 ? '48h' : '7g';
    const cutoffMs = Date.now() - hours * 60 * 60 * 1000;
    const cacheKey = `${categoryId}:${hours}`;
    if (!forceRefresh) {
      const cached = homeCache.get(cacheKey);
      if (cached && Date.now() - cached.ts < HOME_CACHE_TTL_MS) {
        setStatus(status, cached.notice);
        list.classList.remove('loading');
        renderItems(list, cached.items);
        return;
      }
    }
    list.classList.add('loading');
    setStatus(status, categoryId === 'ai' ? `Caricamento AI (${label})…` : `Caricamento più visti (${label})…`);
    try {
      const pool = new Map();
      const addItems = (rawItems) => {
        (rawItems || []).forEach((v) => {
          const id = typeof v.id === 'string' ? v.id : v.id?.videoId;
          if (!id || pool.has(id)) return;
          if (isShortVideo(v.snippet, v.contentDetails) || !isItalianVideo(v.snippet)) return;
          const pub = Date.parse(v.snippet?.publishedAt || '');
          if (!Number.isFinite(pub) || pub < cutoffMs) return;
          pool.set(id, mapVideoItem(v));
        });
      };

      const publishedAfter = new Date(cutoffMs).toISOString();
      if (categoryId === 'ai') {
        const aiQuery = '"intelligenza artificiale"|"modelli ai"|chatgpt|"claude ai"|"google gemini"';
        const searchData = await ytFetch('search', {
          part: 'snippet',
          q: aiQuery,
          type: 'video',
          regionCode: 'IT',
          relevanceLanguage: 'it',
          publishedAfter,
          order: 'relevance',
          maxResults: 50,
        });
        if (reqId !== state.trendingReqId) return;
        const ids = (searchData.items || []).map((it) => it.id?.videoId).filter(Boolean);
        if (ids.length) {
          const detailsData = await ytFetch('videos', {
            part: 'snippet,contentDetails,statistics',
            id: ids.join(','),
          });
          if (reqId !== state.trendingReqId) return;
          addItems(detailsData.items);
        }
        if (pool.size < 20) {
          const extraSearch = await ytFetch('search', {
            part: 'snippet',
            q: aiQuery,
            type: 'video',
            regionCode: 'IT',
            relevanceLanguage: 'it',
            publishedAfter,
            order: 'date',
            maxResults: 50,
          });
          if (reqId !== state.trendingReqId) return;
          const extraIds = (extraSearch.items || [])
            .map((it) => it.id?.videoId)
            .filter((id) => id && !pool.has(id));
          if (extraIds.length) {
            const extraDetails = await ytFetch('videos', {
              part: 'snippet,contentDetails,statistics',
              id: extraIds.join(','),
            });
            if (reqId !== state.trendingReqId) return;
            addItems(extraDetails.items);
          }
        }
      } else {
        const data = await ytFetch('videos', {
          part: 'snippet,contentDetails,statistics',
          chart: 'mostPopular',
          regionCode: 'IT',
          maxResults: 50,
          videoCategoryId: categoryId !== '0' ? categoryId : undefined,
        });
        if (reqId !== state.trendingReqId) return;
        addItems(data.items);
        if (pool.size < 20) {
          const CATEGORY_TOPUP_QUERY = {
            '0': 'italia',
            '10': '"musica italiana"|canzone',
            '20': '"gameplay ita"|"minecraft ita"|"fortnite ita"',
            '25': '"news italia"|"telegiornale"|cronaca',
            '17': '"serie a"|"sport italia"|highlights',
          };
          const topupSearch = await ytFetch('search', {
            part: 'snippet',
            q: CATEGORY_TOPUP_QUERY[categoryId] || 'italia',
            type: 'video',
            videoCategoryId: categoryId !== '0' ? categoryId : undefined,
            regionCode: 'IT',
            relevanceLanguage: 'it',
            publishedAfter,
            order: 'relevance',
            maxResults: 50,
          });
          if (reqId !== state.trendingReqId) return;
          const topupIds = (topupSearch.items || [])
            .map((it) => it.id?.videoId)
            .filter((id) => id && !pool.has(id));
          if (topupIds.length) {
            const topupDetails = await ytFetch('videos', {
              part: 'snippet,contentDetails,statistics',
              id: topupIds.join(','),
            });
            if (reqId !== state.trendingReqId) return;
            addItems(topupDetails.items);
          }
        }
      }

      const items = Array.from(pool.values())
        .sort((a, b) => Number(b.views || 0) - Number(a.views || 0))
        .slice(0, 20);
      const notice = !items.length
        ? `Nessun video nelle ultime ${label} per questa categoria. Prova ad ampliare il periodo.`
        : '';
      homeCache.set(cacheKey, { items, notice, ts: Date.now() });
      if (!items.length) {
        setStatus(status, notice);
        list.innerHTML = '';
        list.classList.remove('loading');
        return;
      }
      setStatus(status, notice);
      list.classList.remove('loading');
      renderItems(list, items);
    } catch (err) {
      if (reqId !== state.trendingReqId) return;
      list.classList.remove('loading');
      setStatus(status, err.message, 'error');
    }
  }

  // Search
  async function runSearch(append = false) {
    const status = $('#searchStatus');
    const list = $('#searchResults');
    const loadMoreBtn = $('#loadMoreBtn');
    let params;
    if (append && state.lastSearchParams) {
      params = state.lastSearchParams;
    } else {
      const query = $('#searchInput').value.trim();
      if (!query) {
        setStatus(status, 'Scrivi qualcosa da cercare.', 'error');
        return;
      }
      params = {
        query,
        type: $('#typeFilter').value,
        order: $('#orderFilter').value,
        duration: $('#durationFilter').value,
      };
      state.lastSearchParams = params;
      state.searchQuery = query;
      state.nextPageToken = '';
      list.innerHTML = '';
    }

    const reqId = ++state.searchReqId;
    setStatus(status, 'Ricerca in corso…');
    loadMoreBtn.classList.add('hidden');

    try {
      const data = await ytFetch('search', {
        part: 'snippet',
        q: params.query,
        type: params.type,
        order: params.order,
        regionCode: 'IT',
        relevanceLanguage: 'it',
        maxResults: params.type === 'video' ? 30 : 15,
        pageToken: append ? state.nextPageToken : undefined,
        videoDuration: params.type === 'video' && params.duration !== 'any' ? params.duration : undefined,
      });
      if (reqId !== state.searchReqId) return;
      state.nextPageToken = data.nextPageToken || '';
      let items = (data.items || []).map(mapSearchItem);
      if (params.type === 'video') {
        const ids = items.map((it) => it.id).filter(Boolean);
        if (ids.length) {
          const detailsData = await ytFetch('videos', {
            part: 'snippet,contentDetails,statistics',
            id: ids.join(','),
          });
          if (reqId !== state.searchReqId) return;
          items = (detailsData.items || [])
            .filter((v) => isItalianVideo(v.snippet))
            .map(mapVideoItem);
        }
      }
      if (!append && params.order === 'date') {
        items.sort((a, b) => Date.parse(b.publishedAt || '') - Date.parse(a.publishedAt || ''));
      }
      setStatus(status, '');
      if (append) {
        items.forEach((item) => {
          list.appendChild(
            createCard(item, () => {
              if (item.kind === 'channel') openChannel(item);
              else if (item.kind === 'playlist') openPlaylist(item);
              else openVideo(item);
            })
          );
        });
      } else {
        renderItems(list, items);
      }
      if (state.nextPageToken) loadMoreBtn.classList.remove('hidden');
    } catch (err) {
      if (reqId !== state.searchReqId) return;
      setStatus(status, err.message, 'error');
    }
  }

  // Channel & Playlist helpers (uses channels.list -> playlistItems.list, 0 search quota!)
  async function openChannel(item) {
    saveChannelLocally(item);
    switchView('search');
    const channelId = item.channelId || (item.kind === 'channel' ? item.id : '');
    $('#searchInput').value = item.channelTitle || item.title;
    $('#typeFilter').value = 'video';
    $('#orderFilter').value = 'date';
    $('#loadMoreBtn').classList.add('hidden');
    state.nextPageToken = '';
    if (!channelId) {
      runSearch(false);
      return;
    }
    const status = $('#searchStatus');
    const list = $('#searchResults');
    const reqId = ++state.searchReqId;
    list.innerHTML = '';
    setStatus(status, `Caricamento ultimi video di ${item.channelTitle || item.title}…`);
    try {
      const chData = await ytFetch('channels', {
        part: 'contentDetails',
        id: channelId,
      });
      if (reqId !== state.searchReqId) return;
      const uploadsPlaylistId = chData.items?.[0]?.contentDetails?.relatedPlaylists?.uploads;
      if (!uploadsPlaylistId) {
        runSearch(false);
        return;
      }
      const plData = await ytFetch('playlistItems', {
        part: 'snippet',
        playlistId: uploadsPlaylistId,
        maxResults: 20,
      });
      if (reqId !== state.searchReqId) return;
      const ids = (plData.items || [])
        .map((it) => it.snippet?.resourceId?.videoId)
        .filter(Boolean);
      let items = [];
      if (ids.length) {
        const detailsData = await ytFetch('videos', {
          part: 'snippet,contentDetails,statistics',
          id: ids.join(','),
        });
        if (reqId !== state.searchReqId) return;
        items = (detailsData.items || []).map(mapVideoItem);
      }
      setStatus(status, '');
      renderItems(list, items);
    } catch (err) {
      if (reqId !== state.searchReqId) return;
      setStatus(status, err.message, 'error');
    }
  }

  function saveChannelLocally(item) {
    const id = item?.channelId || (item?.kind === 'channel' ? item.id : '');
    if (!id) return;
    const channels = loadList(STORAGE.channels).filter((c) => c.id !== id);
    channels.unshift({
      kind: 'channel',
      id,
      channelId: id,
      title: item.channelTitle || item.title,
      channelTitle: item.channelTitle || item.title,
      thumb: item.thumb || './icon.svg',
      badge: 'CANALE',
      meta: 'Salvato localmente',
    });
    saveList(STORAGE.channels, channels.slice(0, 30));
  }

  function openPlaylist(item) {
    switchView('player');
    state.currentVideo = item;
    $('#playerTitle').textContent = item.title;
    $('#playerChannelBtn').textContent = item.channelTitle || 'Playlist';
    $('#playerStats').textContent = 'Playlist';
    updateSaveButton();
    loadOrCreatePlayer({ listType: 'playlist', list: item.id });
    $('#playerRelated').innerHTML = '';
    $('#playerComments').innerHTML = '<div class="status-line">Apri un singolo video per vedere i commenti.</div>';
    $('#playerDesc').textContent = item.meta || 'Playlist YouTube';
  }

  // YouTube IFrame Player API
  window.onYouTubeIframeAPIReady = () => {
    state.ytReady = true;
    if (state.pendingPlayerOpts) {
      const opts = state.pendingPlayerOpts;
      state.pendingPlayerOpts = null;
      loadOrCreatePlayer(opts);
    } else if (state.currentVideo) {
      if (state.currentVideo.kind === 'playlist') {
        loadOrCreatePlayer({ listType: 'playlist', list: state.currentVideo.id });
      } else {
        loadOrCreatePlayer({ videoId: state.currentVideo.id });
      }
    }
  };

  let ytApiRequested = false;
  function ensureYouTubeIframeApi() {
    if (state.ytReady || ytApiRequested || (window.YT && window.YT.Player)) return;
    ytApiRequested = true;
    const s = document.createElement('script');
    s.src = 'https://www.youtube.com/iframe_api';
    s.async = true;
    s.onerror = () => {
      ytApiRequested = false;
      setStatus($('#playerErrorBanner'), 'Lettore YouTube non disponibile. Verifica la connessione.', 'error');
    };
    document.head.appendChild(s);
  }

  function loadOrCreatePlayer(opts) {
    setStatus($('#playerErrorBanner'), '');
    if (!state.ytReady || !window.YT || !window.YT.Player) {
      state.pendingPlayerOpts = opts;
      ensureYouTubeIframeApi();
      if (state.ytLoadTimer) clearTimeout(state.ytLoadTimer);
      state.ytLoadTimer = setTimeout(() => {
        if (!state.ytReady) {
          setStatus($('#playerErrorBanner'), 'Lettore YouTube non disponibile. Verifica la connessione.', 'error');
        }
      }, 8000);
      return;
    }
    if (state.ytLoadTimer) {
      clearTimeout(state.ytLoadTimer);
      state.ytLoadTimer = null;
    }
    if (state.player) {
      if (!state.playerReady) {
        state.pendingPlayerOpts = opts;
        return;
      }
      if (opts.list) {
        state.player.loadPlaylist({ listType: 'playlist', list: opts.list });
      } else if (opts.videoId) {
        state.player.loadVideoById(opts.videoId);
      }
      state.player.setPlaybackRate?.(SPEEDS[state.speedIndex]);
      return;
    }
    const playerVars = {
      autoplay: 1,
      playsinline: 1,
      rel: 0,
      modestbranding: 1,
      enablejsapi: 1,
      hl: 'it',
    };
    if (window.location.protocol.startsWith('http')) {
      playerVars.origin = window.location.origin;
    }
    const config = {
      width: '100%',
      height: '100%',
      playerVars,
      events: {
        onReady: () => {
          state.playerReady = true;
          state.player.setPlaybackRate?.(SPEEDS[state.speedIndex]);
          if (!$('#standbyOverlay').classList.contains('hidden')) {
            state.player.pauseVideo?.();
            return;
          }
          if (state.pendingPlayerOpts) {
            const pending = state.pendingPlayerOpts;
            state.pendingPlayerOpts = null;
            loadOrCreatePlayer(pending);
          }
        },
        onStateChange: (e) => {
          const btn = $('#playPauseBtn');
          if (!btn) return;
          if (e?.data === 1) {
            btn.textContent = 'Pausa';
            btn.setAttribute('aria-label', 'Metti in pausa');
          } else if (e?.data === 2 || e?.data === 0) {
            btn.textContent = 'Play';
            btn.setAttribute('aria-label', 'Avvia riproduzione');
          }
        },
        onError: (e) => {
          const code = e?.data;
          const msg =
            code === 101 || code === 150
              ? 'Video non riproducibile in embed. Prova un altro video dai Correlati.'
              : code === 100
                ? 'Video non trovato o rimosso.'
                : 'Errore riproduzione video.';
          setStatus($('#playerErrorBanner'), msg, 'error');
        },
      },
    };
    if (opts.list) {
      config.playerVars.listType = 'playlist';
      config.playerVars.list = opts.list;
    } else if (opts.videoId) {
      config.videoId = opts.videoId;
    }
    state.playerReady = false;
    state.player = new window.YT.Player('ytPlayerMount', config);
  }

  async function openVideo(item) {
    state.currentVideo = item;
    switchView('player');
    $('#playerTitle').textContent = item.title;
    $('#playerChannelBtn').textContent = item.channelTitle || 'Canale';
    $('#playerStats').textContent = item.views ? `${formatNumber(item.views)} visual.` : '';
    updateSaveButton();
    pushHistory(item);
    loadOrCreatePlayer({ videoId: item.id });

    // Load full details, related, comments in parallel
    loadVideoDetails(item.id);
    loadRelated(item.title, item.id);
    loadComments(item.id);
  }

  async function loadVideoDetails(videoId) {
    const requestedId = videoId;
    try {
      const data = await ytFetch('videos', {
        part: 'snippet,statistics',
        id: requestedId,
      });
      if (state.currentVideo?.id !== requestedId) return;
      const v = data.items?.[0];
      if (!v) return;
      const mapped = mapVideoItem(v);
      state.currentVideo = { ...state.currentVideo, ...mapped };
      $('#playerTitle').textContent = mapped.title;
      $('#playerChannelBtn').textContent = mapped.channelTitle;
      const stats = [];
      if (mapped.views) stats.push(`${formatNumber(mapped.views)} visual.`);
      if (mapped.likes) stats.push(`👍 ${formatNumber(mapped.likes)}`);
      const when = formatRelativeDate(mapped.publishedAt);
      if (when) stats.push(when);
      $('#playerStats').textContent = stats.join(' • ');
      $('#playerDesc').textContent = mapped.description || 'Nessuna descrizione disponibile.';
    } catch {
      // keep existing metadata
    }
  }

  async function loadRelated(title, currentId) {
    const requestedId = currentId;
    const el = $('#playerRelated');
    if (relatedCache.has(requestedId)) {
      renderItems(el, relatedCache.get(requestedId));
      return;
    }
    el.innerHTML = '<div class="status-line">Caricamento correlati…</div>';
    try {
      const data = await ytFetch('search', {
        part: 'snippet',
        q: title.slice(0, 60),
        type: 'video',
        maxResults: 10,
      });
      if (state.currentVideo?.id !== requestedId) return;
      const items = (data.items || [])
        .map(mapSearchItem)
        .filter((it) => it.id && it.id !== requestedId);
      relatedCache.set(requestedId, items);
      renderItems(el, items);
    } catch (err) {
      if (state.currentVideo?.id !== requestedId) return;
      el.innerHTML = '';
      const div = document.createElement('div');
      div.className = 'status-line error';
      div.textContent = err.message;
      el.appendChild(div);
    }
  }

  async function loadComments(videoId) {
    const requestedId = videoId;
    const el = $('#playerComments');
    el.innerHTML = '<div class="status-line">Caricamento commenti…</div>';
    try {
      const data = await ytFetch('commentThreads', {
        part: 'snippet',
        videoId: requestedId,
        maxResults: 15,
        order: 'relevance',
      });
      if (state.currentVideo?.id !== requestedId) return;
      el.innerHTML = '';
      const items = data.items || [];
      if (!items.length) {
        el.innerHTML = '<div class="status-line">Nessun commento disponibile.</div>';
        return;
      }
      items.forEach((thread) => {
        const sn = thread.snippet?.topLevelComment?.snippet;
        if (!sn) return;
        const body = decodeHtml(sn.textOriginal || sn.textDisplay || '').trim();
        if (!body) return;
        const card = document.createElement('div');
        card.className = 'comment-card';
        card.setAttribute('role', 'listitem');
        const author = document.createElement('div');
        author.className = 'comment-author';
        author.textContent = sn.authorDisplayName || 'Utente';
        const text = document.createElement('div');
        text.className = 'comment-text';
        text.textContent = body;
        card.append(author, text);
        el.appendChild(card);
      });
    } catch {
      if (state.currentVideo?.id !== requestedId) return;
      el.innerHTML = '<div class="status-line">Commenti disabilitati o non disponibili.</div>';
    }
  }

  // Local library
  function pushHistory(item) {
    const list = loadList(STORAGE.history).filter((x) => x.id !== item.id);
    list.unshift(item);
    saveList(STORAGE.history, list.slice(0, 40));
  }

  function isSaved(id) {
    return loadList(STORAGE.saved).some((x) => x.id === id);
  }

  function toggleSaved(item) {
    if (!item || !item.id) return;
    let list = loadList(STORAGE.saved);
    if (list.some((x) => x.id === item.id)) {
      list = list.filter((x) => x.id !== item.id);
    } else {
      list.unshift(item);
    }
    saveList(STORAGE.saved, list.slice(0, 60));
    updateSaveButton();
  }

  function updateSaveButton() {
    const btn = $('#saveLaterBtn');
    if (!state.currentVideo) {
      btn.textContent = '☆ Salva';
      btn.setAttribute('aria-label', 'Salva in Guarda più tardi');
      return;
    }
    const saved = isSaved(state.currentVideo.id);
    btn.textContent = saved ? '★ Salvato' : '☆ Salva';
    btn.setAttribute('aria-label', saved ? 'Rimuovi dai salvati' : 'Salva in Guarda più tardi');
  }

  function renderLibrary() {
    renderItems($('#libSaved'), loadList(STORAGE.saved));
    renderItems($('#libHistory'), loadList(STORAGE.history));
    renderItems($('#libChannels'), loadList(STORAGE.channels));
  }

  // Voice search
  function startVoiceSearch() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      setStatus($('#searchStatus'), 'Riconoscimento vocale non supportato su questo browser.', 'error');
      return;
    }
    if (state.activeVoiceRec) {
      try { state.activeVoiceRec.stop(); } catch { /* ignore */ }
      state.activeVoiceRec = null;
      setStatus($('#searchStatus'), '');
      return;
    }
    const rec = new SR();
    state.activeVoiceRec = rec;
    rec.lang = 'it-IT';
    rec.interimResults = false;
    setStatus($('#searchStatus'), 'In ascolto… parla ora.');
    rec.onresult = (e) => {
      const text = e.results?.[0]?.[0]?.transcript || '';
      if (text) {
        $('#searchInput').value = text;
        $('#clearSearchBtn').classList.remove('hidden');
        runSearch(false);
      }
    };
    rec.onerror = (e) => {
      const msg =
        e?.error === 'no-speech'
          ? 'Nessun audio rilevato. Riprova.'
          : e?.error === 'not-allowed' || e?.error === 'service-not-allowed'
            ? 'Permesso microfono negato.'
            : 'Errore microfono o ricerca vocale.';
      setStatus($('#searchStatus'), msg, 'error');
    };
    rec.onend = () => {
      if (state.activeVoiceRec === rec) state.activeVoiceRec = null;
      if ($('#searchStatus').textContent === 'In ascolto… parla ora.') {
        setStatus($('#searchStatus'), '');
      }
    };
    try {
      rec.start();
    } catch {
      state.activeVoiceRec = null;
      setStatus($('#searchStatus'), 'Impossibile avviare il microfono.', 'error');
    }
  }

  // Wire UI events
  function init() {
    // Tabs
    $$('.tab').forEach((tab) => {
      tab.addEventListener('click', () => switchView(tab.dataset.view));
    });

    // Home category chips & toolbar
    $$('.chip').forEach((chip) => {
      chip.addEventListener('click', () => {
        $$('.chip').forEach((c) => {
          const active = c === chip;
          c.classList.toggle('active', active);
          c.setAttribute('aria-pressed', String(active));
        });
        state.currentCat = chip.dataset.cat;
        loadTrending(state.currentCat);
      });
    });
    $('#catWindowSelect').addEventListener('change', (e) => {
      state.catWindowHours = Number(e.target.value) || 48;
      loadTrending(state.currentCat);
    });
    $('#refreshHomeBtn').addEventListener('click', () => {
      loadTrending(state.currentCat, { forceRefresh: true });
    });

    // Search
    const resetPagination = () => {
      state.nextPageToken = '';
      $('#loadMoreBtn').classList.add('hidden');
    };
    const syncDurationFilter = () => {
      const isVideo = $('#typeFilter').value === 'video';
      $('#durationFilter').disabled = !isVideo;
      if (!isVideo) $('#durationFilter').value = 'any';
      resetPagination();
    };
    $('#typeFilter').addEventListener('change', syncDurationFilter);
    $('#orderFilter').addEventListener('change', resetPagination);
    $('#durationFilter').addEventListener('change', resetPagination);
    syncDurationFilter();
    $('#searchForm').addEventListener('submit', (e) => {
      e.preventDefault();
      runSearch(false);
    });
    $('#searchInput').addEventListener('input', () => {
      $('#clearSearchBtn').classList.toggle('hidden', !$('#searchInput').value);
    });
    $('#clearSearchBtn').addEventListener('click', () => {
      $('#searchInput').value = '';
      $('#clearSearchBtn').classList.add('hidden');
      $('#searchInput').focus();
    });
    $('#voiceSearchBtn').addEventListener('click', startVoiceSearch);
    $('#loadMoreBtn').addEventListener('click', () => runSearch(true));

    // Player controls
    $('#playPauseBtn').addEventListener('click', () => {
      if (!state.player || !state.playerReady) return;
      const st = state.player.getPlayerState?.();
      if (st === 1) state.player.pauseVideo();
      else state.player.playVideo();
    });
    $('#back10Btn').addEventListener('click', () => {
      if (!state.playerReady || !state.player?.getCurrentTime) return;
      state.player.seekTo(Math.max(0, state.player.getCurrentTime() - 10), true);
    });
    $('#fwd10Btn').addEventListener('click', () => {
      if (!state.playerReady || !state.player?.getCurrentTime) return;
      state.player.seekTo(state.player.getCurrentTime() + 10, true);
    });
    $('#speedBtn').addEventListener('click', () => {
      state.speedIndex = (state.speedIndex + 1) % SPEEDS.length;
      const sp = SPEEDS[state.speedIndex];
      $('#speedBtn').textContent = `${sp}×`;
      $('#speedBtn').setAttribute('aria-label', `Velocità ${sp}×`);
      if (state.playerReady) state.player?.setPlaybackRate?.(sp);
    });
    $('#saveLaterBtn').addEventListener('click', () => toggleSaved(state.currentVideo));
    $('#playerChannelBtn').addEventListener('click', () => {
      if (state.currentVideo) openChannel(state.currentVideo);
    });

    // Player subtabs
    $$('#view-player .subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#view-player .subtab').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        const target = btn.dataset.subtab;
        $('#playerRelated').classList.toggle('active', target === 'related');
        $('#playerComments').classList.toggle('active', target === 'comments');
        $('#playerDesc').classList.toggle('active', target === 'desc');
      });
    });

    // Library subtabs
    $$('#view-library .subtab').forEach((btn) => {
      btn.addEventListener('click', () => {
        $$('#view-library .subtab').forEach((b) => {
          const active = b === btn;
          b.classList.toggle('active', active);
          b.setAttribute('aria-selected', String(active));
        });
        state.activeLib = btn.dataset.lib;
        $('#libSaved').classList.toggle('active', state.activeLib === 'saved');
        $('#libHistory').classList.toggle('active', state.activeLib === 'history');
        $('#libChannels').classList.toggle('active', state.activeLib === 'channels');
      });
    });
    $('#clearLibBtn').addEventListener('click', () => {
      if (state.activeLib === 'saved') saveList(STORAGE.saved, []);
      if (state.activeLib === 'history') saveList(STORAGE.history, []);
      if (state.activeLib === 'channels') saveList(STORAGE.channels, []);
      renderLibrary();
    });

    // API Key
    $('#apiKeyInput').value = state.apiKey;
    $('#keyForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const val = $('#apiKeyInput').value.trim();
      if (!val) {
        setStatus($('#keyStatus'), 'Incolla una API key valida.', 'error');
        return;
      }
      state.apiKey = val;
      setStorage(STORAGE.apiKey, val);
      setStatus($('#keyStatus'), 'Chiave salvata in locale! Caricamento tendenze…', 'ok');
      switchView('home');
      loadTrending(state.currentCat);
    });
    $('#removeKeyBtn').addEventListener('click', () => {
      state.apiKey = '';
      removeStorage(STORAGE.apiKey);
      $('#apiKeyInput').value = '';
      setStatus($('#keyStatus'), 'Chiave rimossa.', '');
    });

    // Exit confirm & standby (with focus trap & Escape support)
    const exitOverlay = $('#exitConfirmOverlay');
    const cancelExitBtn = $('#cancelExitBtn');
    const confirmExitBtn = $('#confirmExitBtn');
    const closeExitOverlay = () => {
      exitOverlay.classList.add('hidden');
      $('#exitBtn').focus();
    };
    $('#exitBtn').addEventListener('click', () => {
      exitOverlay.classList.remove('hidden');
      cancelExitBtn.focus();
    });
    cancelExitBtn.addEventListener('click', closeExitOverlay);
    confirmExitBtn.addEventListener('click', () => {
      if (state.playerReady) state.player?.pauseVideo?.();
      exitOverlay.classList.add('hidden');
      $('#standbyOverlay').classList.remove('hidden');
      $('#reopenBtn').focus();
    });
    exitOverlay.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        closeExitOverlay();
      } else if (e.key === 'Tab') {
        if (e.shiftKey && document.activeElement === cancelExitBtn) {
          e.preventDefault();
          confirmExitBtn.focus();
        } else if (!e.shiftKey && document.activeElement === confirmExitBtn) {
          e.preventDefault();
          cancelExitBtn.focus();
        }
      }
    });
    $('#reopenBtn').addEventListener('click', () => {
      $('#standbyOverlay').classList.add('hidden');
      $('#exitBtn').focus();
    });

    // Hide voice search button if SpeechRecognition is unavailable
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) {
      $('#voiceSearchBtn').classList.add('hidden');
    }

    // Online / offline banner
    const updateOnlineBanner = () => {
      $('#offlineBanner').classList.toggle('hidden', navigator.onLine !== false);
    };
    window.addEventListener('online', updateOnlineBanner);
    window.addEventListener('offline', updateOnlineBanner);
    updateOnlineBanner();

    // Standby overlay focus trap
    const standbyOverlay = $('#standbyOverlay');
    const reopenBtn = $('#reopenBtn');
    standbyOverlay.addEventListener('keydown', (e) => {
      if (e.key === 'Tab') {
        e.preventDefault();
        reopenBtn.focus();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        standbyOverlay.classList.add('hidden');
        $('#exitBtn').focus();
      }
    });

    // Register Service Worker
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }

    // Handle browser Back / Forward navigation
    window.addEventListener('popstate', (e) => {
      const next = e.state?.view || viewFromHash() || (state.apiKey ? 'home' : 'key');
      switchView(next, { pushHistory: false });
    });

    // Initial load
    const initialView = viewFromHash() || (state.apiKey ? 'home' : 'key');
    try {
      window.history.replaceState({ view: initialView }, '', `#${initialView}`);
    } catch {
      // ignore history errors
    }
    if (state.apiKey) {
      switchView(initialView, { pushHistory: false });
      if (initialView === 'home') loadTrending(state.currentCat);
    } else {
      switchView('key', { pushHistory: false });
      $('#apiKeyInput').focus();
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
