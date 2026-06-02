/* ============================================================
   SCROLLR — Frontend Application Logic
   ============================================================ */
;(function () {
  'use strict';

  // ── Config ──────────────────────────────────────────────
  const SAVED_SERVER = localStorage.getItem('scrollr_server');
  const DEFAULT_SERVER = window.location.origin.includes('localhost') || window.location.origin.includes('capacitor')
    ? 'http://localhost:3001'
    : window.location.origin;
  let API_BASE = SAVED_SERVER || DEFAULT_SERVER;
  let API_SCRAPE = `${API_BASE}/api/scrape`;
  let API_PROXY  = `${API_BASE}/api/proxy?url=`;

  function updateServerUrl(url) {
    API_BASE = url.replace(/\/+$/, '');
    API_SCRAPE = `${API_BASE}/api/scrape`;
    API_PROXY  = `${API_BASE}/api/proxy?url=`;
    localStorage.setItem('scrollr_server', API_BASE);
  }
  const HISTORY_KEY = 'scrollr_history';
  const LIKES_KEY   = 'scrollr_likes';
  const MAX_HISTORY = 20;

  // ── DOM refs ────────────────────────────────────────────
  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => document.querySelectorAll(sel);

  const screens = {
    input:   $('#screen-input'),
    loading: $('#screen-loading'),
    grid:    $('#screen-grid'),
    player:  $('#screen-player'),
  };

  const dom = {
    urlForm:       $('#url-form'),
    urlInput:      $('#url-input'),
    submitBtn:     $('#submit-btn'),
    loadingText:   $('#loading-text'),
    loadingBar:    $('#loading-bar'),
    gridTitle:     $('#grid-title'),
    gridCount:     $('#grid-count'),
    videoGrid:     $('#video-grid'),
    gridScroll:    $('#grid-scroll'),
    btnBack:       $('#btn-back'),
    btnLayout:     $('#btn-layout'),
    ptrIndicator:  $('#ptr-indicator'),
    // Player
    playerViewport:   $('#player-viewport'),
    playerCounter:    $('#player-counter'),
    playerVideoTitle: $('#player-video-title'),
    playerVideoSource:$('#player-video-source'),
    playerProgressBar:$('#player-progress-bar'),
    btnClosePlayer:   $('#btn-close-player'),
    btnMute:          $('#btn-mute'),
    iconVolumeOn:     $('#icon-volume-on'),
    iconVolumeOff:    $('#icon-volume-off'),
    btnLike:          $('#btn-like'),
    likeCount:        $('#like-count'),
    btnShare:         $('#btn-share'),
    btnDownload:      $('#btn-download'),
    heartBurst:       $('#heart-burst'),
    pauseOverlay:     $('#pause-overlay'),
    volumeSliderWrap: $('#volume-slider-wrap'),
    volumeSlider:     $('#volume-slider'),
    playerActions:    $('#player-actions'),
    // Toast / Error
    toast:        $('#toast'),
    errorModal:   $('#error-modal'),
    errorTitle:   $('#error-title'),
    errorMessage: $('#error-message'),
    errorDismiss: $('#error-dismiss'),
    // History
    historySection: $('#history-section'),
    historyList:    $('#history-list'),
  };

  // ── State ───────────────────────────────────────────────
  let videos       = [];
  let currentIndex = 0;
  let isMuted      = true;
  let volume       = 1;
  let isThreeCol   = false;
  let currentUrl   = '';
  let playerActive = false;
  let likes        = loadJSON(LIKES_KEY, {});

  // Swipe state
  let touchStartY  = 0;
  let touchDeltaY  = 0;
  let isSwiping    = false;
  let swipeStartTime = 0;

  // Double-tap state
  let lastTapTime  = 0;

  // Progress RAF
  let progressRAF  = null;

  // ── Utilities ───────────────────────────────────────────
  function loadJSON(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) || fallback; }
    catch { return fallback; }
  }
  function saveJSON(key, data) {
    try { localStorage.setItem(key, JSON.stringify(data)); } catch {}
  }

  function showToast(msg, duration = 2500) {
    dom.toast.textContent = msg;
    dom.toast.classList.add('visible');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => dom.toast.classList.remove('visible'), duration);
  }

  function showError(title, message) {
    dom.errorTitle.textContent = title;
    dom.errorMessage.textContent = message;
    dom.errorModal.style.display = 'flex';
  }

  function switchScreen(name) {
    Object.values(screens).forEach(s => s.classList.remove('active'));
    screens[name].classList.add('active');
  }

  function proxyUrl(url) {
    if (!url) return '';
    // Don't proxy blob or data URLs
    if (url.startsWith('blob:') || url.startsWith('data:')) return url;
    // xcdn.tv and redgifs.com support CORS, fetching directly saves Vercel bandwidth and avoids 504 timeouts!
    if (url.includes('xcdn.tv') || url.includes('redgifs.com')) return url;
    // Otherwise, use our proxy
    return API_PROXY + encodeURIComponent(url);
  }

  function loadVideoSource(vid, rawUrl) {
    if (!rawUrl) return;
    const pUrl = proxyUrl(rawUrl);
    if (rawUrl.toLowerCase().includes('.m3u8')) {
      if (typeof Hls !== 'undefined' && Hls.isSupported()) {
        if (vid.__hls) vid.__hls.destroy();
        const hls = new Hls({ 
          startLevel: -1,
          fragLoadingMaxRetry: 5,
          fragLoadingMaxRetryTimeout: 10000,
          manifestLoadingMaxRetry: 5,
          levelLoadingMaxRetry: 5
        });
        
        hls.on(Hls.Events.ERROR, (e, data) => {
          if (data.fatal) {
            console.error("HLS Fatal Error:", data);
            if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
              console.log("Vercel timeout detected, retrying chunk...");
              hls.startLoad();
            } else {
              showError("Video Error", "Fatal HLS error: " + data.type);
            }
          }
        });

        hls.attachMedia(vid);
        hls.on(Hls.Events.MEDIA_ATTACHED, () => {
          hls.loadSource(pUrl);
        });
        
        hls.on(Hls.Events.MANIFEST_PARSED, () => {
          if (vid.dataset.shouldPlay === 'true') {
            vid.play().catch(e => console.error("Play failed:", e));
          }
        });
        vid.__hls = hls;
      } else if (vid.canPlayType('application/vnd.apple.mpegurl')) {
        vid.src = pUrl;
      }
    } else {
      vid.src = pUrl;
    }
  }

  function extractDomain(url) {
    try { return new URL(url).hostname.replace(/^www\./, ''); }
    catch { return url; }
  }

  function formatDuration(seconds) {
    if (!seconds || isNaN(seconds)) return '';
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  // ── History ─────────────────────────────────────────────
  function getHistory() {
    return loadJSON(HISTORY_KEY, []);
  }

  function addToHistory(url, count) {
    let history = getHistory();
    history = history.filter(h => h.url !== url);
    history.unshift({ url, count, timestamp: Date.now() });
    if (history.length > MAX_HISTORY) history = history.slice(0, MAX_HISTORY);
    saveJSON(HISTORY_KEY, history);
    renderHistory();
  }

  function removeFromHistory(url) {
    let history = getHistory().filter(h => h.url !== url);
    saveJSON(HISTORY_KEY, history);
    renderHistory();
  }

  function renderHistory() {
    const history = getHistory();
    if (!history.length) {
      dom.historySection.style.display = 'none';
      return;
    }
    dom.historySection.style.display = 'block';
    dom.historyList.innerHTML = history.map(h => `
      <li class="history-item" data-url="${h.url}">
        <span class="history-url">${extractDomain(h.url)}</span>
        <span class="history-count">${h.count} videos</span>
        <button class="history-delete" data-delete="${h.url}" aria-label="Remove">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round">
            <line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/>
          </svg>
        </button>
      </li>
    `).join('');

    // Bind clicks
    dom.historyList.querySelectorAll('.history-item').forEach(li => {
      li.addEventListener('click', (e) => {
        if (e.target.closest('.history-delete')) return;
        dom.urlInput.value = li.dataset.url;
        dom.urlForm.dispatchEvent(new Event('submit', { cancelable: true }));
      });
    });
    dom.historyList.querySelectorAll('.history-delete').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        removeFromHistory(btn.dataset.delete);
      });
    });
  }

  // ── Loading animation ──────────────────────────────────
  let loadingInterval = null;
  const loadingMessages = [
    'Scanning for videos…',
    'Parsing page structure…',
    'Extracting media sources…',
    'Checking video formats…',
    'Almost there…',
  ];

  function startLoadingAnimation() {
    let idx = 0;
    let progress = 0;
    dom.loadingBar.style.width = '0%';
    dom.loadingText.textContent = loadingMessages[0];

    loadingInterval = setInterval(() => {
      idx = (idx + 1) % loadingMessages.length;
      dom.loadingText.textContent = loadingMessages[idx];
      progress = Math.min(progress + 8 + Math.random() * 12, 90);
      dom.loadingBar.style.width = progress + '%';
    }, 1800);
  }

  function stopLoadingAnimation() {
    clearInterval(loadingInterval);
    dom.loadingBar.style.width = '100%';
  }

  // ── API: Scrape ─────────────────────────────────────────
  async function scrapeUrl(url) {
    currentUrl = url;
    switchScreen('loading');
    startLoadingAnimation();

    try {
      const res = await fetch(API_SCRAPE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || `Server error (${res.status})`);
      }

      const data = await res.json();
      videos = data.videos || data || [];

      if (!Array.isArray(videos) || videos.length === 0) {
        throw new Error('No videos found on this page. Try a different URL.');
      }

      // Normalize video objects
      videos = videos.map((v, i) => ({
        url:       v.url || v.src || v.video_url || '',
        thumbnail: v.thumbnail || v.poster || v.thumb || '',
        title:     v.title || v.description || `Video ${i + 1}`,
        duration:  v.duration || null,
      }));

      addToHistory(url, videos.length);
      stopLoadingAnimation();

      setTimeout(() => {
        renderGrid();
        switchScreen('grid');
      }, 400);

    } catch (err) {
      stopLoadingAnimation();
      switchScreen('input');
      showError('Scrape Failed', err.message || 'Could not fetch videos from that URL.');
    }
  }

  // ── Grid ────────────────────────────────────────────────
  function renderGrid() {
    dom.gridTitle.textContent = extractDomain(currentUrl);
    dom.gridCount.textContent = `${videos.length} video${videos.length !== 1 ? 's' : ''}`;

    dom.videoGrid.innerHTML = videos.map((v, i) => `
        <div class="video-card" data-index="${i}">
          <video
            class="video-card__thumb"
            data-loaded="false"
            data-raw-url="${v.url}"
            ${v.thumbnail ? `poster="${proxyUrl(v.thumbnail)}"` : ''}
            preload="metadata"
          autoplay
          muted
          playsinline
          loop
          ></video>
        <div class="video-card__overlay">
          <div class="video-card__play">
            <svg viewBox="0 0 24 24" fill="currentColor"><polygon points="5 3 19 12 5 21 5 3"/></svg>
          </div>
          <span class="video-card__title">${escapeHtml(v.title)}</span>
        </div>
        <span class="video-card__index">${i + 1}</span>
        ${v.duration ? `<span class="video-card__duration">${formatDuration(v.duration)}</span>` : ''}
      </div>
    `).join('');

    // Lazy-load thumbnails & hover preview
    dom.videoGrid.querySelectorAll('.video-card').forEach(card => {
      const vid = card.querySelector('video');
      const idx = parseInt(card.dataset.index);
      
      loadVideoSource(vid, vid.dataset.rawUrl);

      // Mark loaded when metadata available
      vid.addEventListener('loadeddata', () => vid.dataset.loaded = 'true');
      vid.addEventListener('error', () => {
        vid.dataset.loaded = 'true'; // show even if broken
      });

      // Hover: play preview
      card.addEventListener('mouseenter', () => {
        vid.currentTime = 0;
        vid.play().catch(() => {});
      });
      card.addEventListener('mouseleave', () => {
        vid.pause();
        vid.currentTime = 0;
      });

      // Click: open player
      card.addEventListener('click', () => openPlayer(idx));
    });

    // Scroll to top
    dom.gridScroll.scrollTop = 0;
  }

  function escapeHtml(str) {
    const el = document.createElement('span');
    el.textContent = str;
    return el.innerHTML;
  }

  // ── Fullscreen Player ──────────────────────────────────
  let slides = [];

  function openPlayer(index) {
    playerActive = true;
    currentIndex = index;
    switchScreen('player');
    buildSlides();
    goToSlide(currentIndex, false);
    updatePlayerUI();
  }

  function closePlayer() {
    playerActive = false;
    // Pause all videos
    slides.forEach(s => {
      if (s.video) { 
        s.video.pause(); 
        if (s.video.__hls) { s.video.__hls.destroy(); s.video.__hls = null; }
        s.video.removeAttribute('src'); 
        s.video.load(); 
      }
    });
    slides = [];
    dom.playerViewport.innerHTML = '';
    cancelAnimationFrame(progressRAF);
    switchScreen('grid');
  }

  function buildSlides() {
    dom.playerViewport.innerHTML = '';
    slides = [];

    videos.forEach((v, i) => {
      const div = document.createElement('div');
      div.className = 'player-slide';
      div.dataset.index = i;

      const video = document.createElement('video');
      video.playsInline = true;
      video.loop = true;
      video.preload = 'auto';
      video.autoplay = true;
      video.muted = isMuted;
      video.volume = volume;

      // To prevent flooding Vercel serverless functions, ONLY load the currently active video
      if (i === currentIndex) {
        if (!video.src && !video.__hls) {
          loadVideoSource(video, v.url);
        }
      } else {
        unloadVideoSource(video);
      }
      div.appendChild(video);
      dom.playerViewport.appendChild(div);
      slides.push({ el: div, video });
    });
  }

  function goToSlide(index, animate = true) {
    if (index < 0 || index >= videos.length) return;
    currentIndex = index;

    slides.forEach((s, i) => {
      const offset = i - currentIndex;
      s.el.style.transition = animate ? 'transform .35s cubic-bezier(.4,0,.2,1)' : 'none';
      s.el.style.transform = `translateY(${offset * 100}%)`;

      // Lazy-load adjacent
      if (Math.abs(offset) <= 1 && !s.video.src && !s.video.__hls) {
        loadVideoSource(s.video, videos[i].url);
      }

      // Play/pause
      if (offset === 0) {
        s.video.muted = isMuted;
        s.video.dataset.shouldPlay = 'true';
        s.video.play().catch(console.error);
      } else {
        s.video.dataset.shouldPlay = 'false';
        s.video.pause();
        // Unload far-away videos to save memory
        if (Math.abs(offset) > 2 && s.video.src) {
          s.video.removeAttribute('src');
          s.video.load();
        }
      }
    });

    updatePlayerUI();
    startProgressTracking();
  }

  function updatePlayerUI() {
    const v = videos[currentIndex];
    if (!v) return;
    dom.playerCounter.textContent = `${currentIndex + 1} / ${videos.length}`;
    dom.playerVideoTitle.textContent = v.title;
    dom.playerVideoSource.textContent = extractDomain(currentUrl);

    // Like state
    const likeKey = `${currentUrl}_${currentIndex}`;
    const isLiked = !!likes[likeKey];
    dom.btnLike.classList.toggle('liked', isLiked);
    dom.likeCount.textContent = isLiked ? '1' : '0';

    // Mute icons
    dom.iconVolumeOn.style.display  = isMuted ? 'none' : 'block';
    dom.iconVolumeOff.style.display = isMuted ? 'block' : 'none';
  }

  function startProgressTracking() {
    cancelAnimationFrame(progressRAF);
    function tick() {
      const vid = slides[currentIndex]?.video;
      if (vid && vid.duration) {
        const pct = (vid.currentTime / vid.duration) * 100;
        dom.playerProgressBar.style.width = pct + '%';
      }
      if (playerActive) progressRAF = requestAnimationFrame(tick);
    }
    tick();
  }

  // ── Swipe Gestures ─────────────────────────────────────
  function handleTouchStart(e) {
    if (!playerActive) return;
    const touch = e.touches ? e.touches[0] : e;
    touchStartY = touch.clientY;
    touchDeltaY = 0;
    isSwiping = true;
    swipeStartTime = Date.now();

    // Remove transition during drag
    slides.forEach(s => s.el.style.transition = 'none');
  }

  function handleTouchMove(e) {
    if (!isSwiping || !playerActive) return;
    const touch = e.touches ? e.touches[0] : e;
    touchDeltaY = touch.clientY - touchStartY;

    // Rubberband at edges
    let delta = touchDeltaY;
    if ((currentIndex === 0 && delta > 0) || (currentIndex === videos.length - 1 && delta < 0)) {
      delta *= 0.3;
    }

    slides.forEach((s, i) => {
      const offset = i - currentIndex;
      const y = offset * window.innerHeight + delta;
      s.el.style.transform = `translateY(${y}px)`;
    });
  }

  function handleTouchEnd() {
    if (!isSwiping || !playerActive) return;
    isSwiping = false;

    const elapsed = Date.now() - swipeStartTime;
    const velocity = Math.abs(touchDeltaY) / elapsed;
    const threshold = window.innerHeight * 0.2;

    let newIndex = currentIndex;
    if (touchDeltaY < -threshold || (touchDeltaY < -30 && velocity > 0.5)) {
      newIndex = Math.min(currentIndex + 1, videos.length - 1);
    } else if (touchDeltaY > threshold || (touchDeltaY > 30 && velocity > 0.5)) {
      newIndex = Math.max(currentIndex - 1, 0);
    }

    goToSlide(newIndex, true);
  }

  // Player viewport touch events
  dom.playerViewport.addEventListener('touchstart', handleTouchStart, { passive: true });
  dom.playerViewport.addEventListener('touchmove', handleTouchMove, { passive: true });
  dom.playerViewport.addEventListener('touchend', handleTouchEnd);

  // Mouse swipe (desktop)
  let mouseDown = false;
  dom.playerViewport.addEventListener('mousedown', (e) => {
    if (e.target.closest('.player-btn, .action-btn, .volume-slider-wrap, .player-progress')) return;
    mouseDown = true;
    handleTouchStart(e);
  });
  document.addEventListener('mousemove', (e) => {
    if (!mouseDown) return;
    handleTouchMove(e);
  });
  document.addEventListener('mouseup', () => {
    if (!mouseDown) return;
    mouseDown = false;
    handleTouchEnd();
  });

  // ── Tap & Double-tap ───────────────────────────────────
  dom.playerViewport.addEventListener('click', (e) => {
    if (e.target.closest('.player-btn, .action-btn, .volume-slider-wrap, .player-progress')) return;

    const now = Date.now();
    if (now - lastTapTime < 300) {
      // Double-tap → like with heart animation
      doubleTapLike(e.clientX, e.clientY);
      lastTapTime = 0;
      return;
    }
    lastTapTime = now;

    // Single tap → pause/play (after delay to check for double-tap)
    setTimeout(() => {
      if (lastTapTime === 0) return; // was double-tap
      if (Date.now() - now < 350) {
        togglePlayPause();
      }
    }, 310);
  });

  function togglePlayPause() {
    const vid = slides[currentIndex]?.video;
    if (!vid) return;

    if (vid.paused) {
      vid.play().catch(() => {});
      dom.pauseOverlay.classList.remove('visible');
    } else {
      vid.pause();
      dom.pauseOverlay.classList.add('visible');
      setTimeout(() => dom.pauseOverlay.classList.remove('visible'), 800);
    }
  }

  function doubleTapLike(x, y) {
    const likeKey = `${currentUrl}_${currentIndex}`;
    likes[likeKey] = true;
    saveJSON(LIKES_KEY, likes);
    updatePlayerUI();

    // Heart animation
    const heart = document.createElement('div');
    heart.className = 'heart-float';
    heart.style.left = (x - 30) + 'px';
    heart.style.top  = (y - 30) + 'px';
    heart.innerHTML = `<svg viewBox="0 0 24 24" fill="var(--magenta)" stroke="var(--magenta)" stroke-width="1">
      <path d="M20.84 4.61a5.5 5.5 0 0 0-7.78 0L12 5.67l-1.06-1.06a5.5 5.5 0 0 0-7.78 7.78l1.06 1.06L12 21.23l7.78-7.78 1.06-1.06a5.5 5.5 0 0 0 0-7.78z"/>
    </svg>`;
    dom.heartBurst.appendChild(heart);
    setTimeout(() => heart.remove(), 900);
  }

  // ── Player Controls ────────────────────────────────────
  dom.btnClosePlayer.addEventListener('click', closePlayer);

  dom.btnMute.addEventListener('click', () => {
    isMuted = !isMuted;
    slides.forEach(s => s.video.muted = isMuted);
    updatePlayerUI();
    showToast(isMuted ? 'Muted' : 'Unmuted');
  });

  // Volume slider toggle on long-press mute button
  let muteTimer;
  dom.btnMute.addEventListener('mousedown', () => {
    muteTimer = setTimeout(() => {
      dom.volumeSliderWrap.style.display = dom.volumeSliderWrap.style.display === 'none' ? 'block' : 'none';
    }, 500);
  });
  dom.btnMute.addEventListener('mouseup', () => clearTimeout(muteTimer));

  dom.volumeSlider.addEventListener('input', (e) => {
    volume = parseFloat(e.target.value);
    slides.forEach(s => { s.video.volume = volume; });
    if (volume === 0) {
      isMuted = true;
    } else if (isMuted) {
      isMuted = false;
    }
    updatePlayerUI();
  });

  dom.btnLike.addEventListener('click', () => {
    const likeKey = `${currentUrl}_${currentIndex}`;
    likes[likeKey] = !likes[likeKey];
    if (!likes[likeKey]) delete likes[likeKey];
    saveJSON(LIKES_KEY, likes);
    updatePlayerUI();

    if (likes[likeKey]) {
      // Trigger heart animation at button position
      const rect = dom.btnLike.getBoundingClientRect();
      doubleTapLike(rect.left + rect.width / 2, rect.top);
    }
  });

  dom.btnShare.addEventListener('click', async () => {
    const v = videos[currentIndex];
    if (navigator.share) {
      try {
        await navigator.share({ title: v.title, url: v.url });
      } catch {}
    } else {
      await navigator.clipboard?.writeText(v.url).catch(() => {});
      showToast('Link copied to clipboard');
    }
  dom.btnDownload.addEventListener('click', () => {
    const v = videos[currentIndex];
    if (!v || !v.url) return;
    if (v.url.toLowerCase().includes('.m3u8')) {
      showToast('HLS streams cannot be downloaded directly as MP4. Try a third-party downloader.');
    } else {
      // Force download by creating a hidden anchor with the 'download' attribute
      const a = document.createElement('a');
      a.href = proxyUrl(v.url); // Use proxy to bypass CORS for download
      a.download = 'video.mp4';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
  });

  // Progress bar seeking
  const progressContainer = $('.player-progress');
  progressContainer.addEventListener('click', (e) => {
    const vid = slides[currentIndex]?.video;
    if (!vid || !vid.duration) return;
    const rect = progressContainer.getBoundingClientRect();
    const pct = (e.clientX - rect.left) / rect.width;
    vid.currentTime = pct * vid.duration;
  });

  // ── Grid Controls ──────────────────────────────────────
  dom.btnBack.addEventListener('click', () => {
    videos = [];
    dom.videoGrid.innerHTML = '';
    switchScreen('input');
  });

  dom.btnLayout.addEventListener('click', () => {
    isThreeCol = !isThreeCol;
    dom.videoGrid.classList.toggle('three-col', isThreeCol);
    showToast(isThreeCol ? 'Compact view' : 'Standard view');
  });

  // ── Pull-to-Refresh ────────────────────────────────────
  let ptrStartY = 0;
  let ptrActive = false;

  dom.gridScroll.addEventListener('touchstart', (e) => {
    if (dom.gridScroll.scrollTop <= 0) {
      ptrStartY = e.touches[0].clientY;
      ptrActive = true;
    }
  }, { passive: true });

  dom.gridScroll.addEventListener('touchmove', (e) => {
    if (!ptrActive) return;
    const delta = e.touches[0].clientY - ptrStartY;
    if (delta > 60 && dom.gridScroll.scrollTop <= 0) {
      dom.ptrIndicator.classList.add('visible');
    }
  }, { passive: true });

  dom.gridScroll.addEventListener('touchend', () => {
    if (!ptrActive) return;
    ptrActive = false;
    if (dom.ptrIndicator.classList.contains('visible')) {
      dom.ptrIndicator.classList.remove('visible');
      // Re-scrape
      if (currentUrl) scrapeUrl(currentUrl);
    }
  });

  // ── URL Form ────────────────────────────────────────────
  dom.urlForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const url = dom.urlInput.value.trim();
    if (!url) return;

    // Basic URL validation
    try {
      new URL(url);
    } catch {
      showError('Invalid URL', 'Please enter a valid URL starting with http:// or https://');
      return;
    }

    scrapeUrl(url);
  });

  // ── Error Modal ─────────────────────────────────────────
  dom.errorDismiss.addEventListener('click', () => {
    dom.errorModal.style.display = 'none';
  });
  dom.errorModal.addEventListener('click', (e) => {
    if (e.target === dom.errorModal) dom.errorModal.style.display = 'none';
  });

  // ── Keyboard Shortcuts ──────────────────────────────────
  document.addEventListener('keydown', (e) => {
    // Player shortcuts
    if (playerActive) {
      switch (e.key) {
        case 'ArrowUp':
          e.preventDefault();
          goToSlide(currentIndex - 1);
          break;
        case 'ArrowDown':
          e.preventDefault();
          goToSlide(currentIndex + 1);
          break;
        case ' ':
          e.preventDefault();
          togglePlayPause();
          break;
        case 'Escape':
          e.preventDefault();
          closePlayer();
          break;
        case 'm':
        case 'M':
          dom.btnMute.click();
          break;
        case 'ArrowLeft': {
          e.preventDefault();
          const vid = slides[currentIndex]?.video;
          if (vid) vid.currentTime = Math.max(0, vid.currentTime - 5);
          break;
        }
        case 'ArrowRight': {
          e.preventDefault();
          const vid = slides[currentIndex]?.video;
          if (vid) vid.currentTime = Math.min(vid.duration, vid.currentTime + 5);
          break;
        }
        case 'l':
        case 'L':
          dom.btnLike.click();
          break;
      }
      return;
    }

    // Grid shortcuts
    if (screens.grid.classList.contains('active')) {
      if (e.key === 'Escape') {
        dom.btnBack.click();
      }
    }

    // Input screen: focus on typing
    if (screens.input.classList.contains('active') && e.key === '/') {
      e.preventDefault();
      dom.urlInput.focus();
    }
  });

  // ── Server Settings ──────────────────────────────────────
  const serverToggle = document.getElementById('server-toggle');
  const serverForm = document.getElementById('server-form');
  const serverInput = document.getElementById('server-input');
  const serverSave = document.getElementById('server-save');
  const serverStatus = document.getElementById('server-status');

  if (serverToggle) {
    serverToggle.addEventListener('click', () => {
      const visible = serverForm.style.display !== 'none';
      serverForm.style.display = visible ? 'none' : 'flex';
      if (!visible) {
        serverInput.value = API_BASE;
        serverInput.focus();
      }
    });
  }

  if (serverSave) {
    serverSave.addEventListener('click', async () => {
      const url = serverInput.value.trim();
      if (!url) return;
      serverStatus.textContent = 'Connecting...';
      serverStatus.style.color = '#fbbf24';
      try {
        const res = await fetch(`${url.replace(/\/+$/, '')}/api/health`, { signal: AbortSignal.timeout(5000) });
        const data = await res.json();
        if (data.status === 'ok') {
          updateServerUrl(url);
          serverStatus.textContent = '✓ Connected!';
          serverStatus.style.color = '#34d399';
          setTimeout(() => { serverForm.style.display = 'none'; }, 1500);
        } else {
          serverStatus.textContent = '✗ Server not responding correctly';
          serverStatus.style.color = '#ff006e';
        }
      } catch (e) {
        serverStatus.textContent = '✗ Could not connect — check URL';
        serverStatus.style.color = '#ff006e';
      }
    });
  }

  // ── Init ────────────────────────────────────────────────
  function init() {
    renderHistory();
    dom.urlInput.focus();

    // Check for URL param
    const params = new URLSearchParams(window.location.search);
    const urlParam = params.get('url');
    if (urlParam) {
      dom.urlInput.value = urlParam;
      scrapeUrl(urlParam);
    }
  }

  init();

})();
