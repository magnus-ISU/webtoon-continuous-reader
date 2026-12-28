(() => {
  'use strict';

  const firstList = document.querySelector('#_imageList');
  if (!firstList || document.querySelector('.wcr-status')) return;

  const TAG = `[Webtoon Continuous Reader v${chrome.runtime.getManifest().version}]`;
  console.info(TAG, 'loaded');

  /** While off, only a button to turn the extension back on. */
  function showSwitch() {
    const switchHost = document.createElement('div');
    const root = switchHost.attachShadow({ mode: 'open' });
    root.innerHTML = `
      <style>
        button {
          position: fixed; left: 0; top: 50%; z-index: 2147483647; width: 28px; height: 44px; padding: 0;
          transform: translateY(-50%); border: 0; border-radius: 0 10px 10px 0;
          background: rgba(20, 20, 20, .6); color: #00d564; font-size: 16px; cursor: pointer; opacity: .5;
        }
        button:hover, button:focus-visible { opacity: 1; width: 36px; }
      </style>
      <button type="button" title="Turn Webtoon Continuous Reader on" aria-label="Turn Webtoon Continuous Reader on">⏻</button>`;
    root.querySelector('button').addEventListener('click', async () => {
      await chrome.storage.local.set({ enabled: true });
      location.reload();
    });
    document.body.append(switchHost);
  }

  chrome.storage.local.get('enabled').then(({ enabled }) => (enabled === false ? showSwitch() : main()));

  function main() {
    const DEFAULT_SPEED = 150; // px per second
    const MIN_SPEED = 1;
    const MAX_SPEED = 20000;
    const SLIDER_MAX = 1000;
    const IMAGE_MARGIN = 4000; // px below the viewport at which images start loading

    // -------------------------------------------------------------------- view

    // Normally the window scrolls. When rotated, the chapters move into `stage`, a
    // full-screen scroller turned by `rotation`. These helpers measure along the
    // reading direction, so the rest of the code needn't care which is in use.
    let rotation = 0; // degrees clockwise: 0 | 90 | 180 | 270
    const stage = document.createElement('div');
    stage.className = 'wcr-stage';

    const scroller = () => (rotation ? stage : document.scrollingElement);
    const isSideways = () => rotation % 180 !== 0;
    const viewHeight = () => (isSideways() ? innerWidth : innerHeight);

    function topOf(el) {
      const rect = el.getBoundingClientRect();
      return { 0: rect.top, 90: innerWidth - rect.right, 180: innerHeight - rect.bottom, 270: rect.left }[rotation];
    }

    function bottomOf(el) {
      const rect = el.getBoundingClientRect();
      return { 0: rect.bottom, 90: innerWidth - rect.left, 180: innerHeight - rect.top, 270: rect.right }[rotation];
    }

    const scrollView = (delta) => scroller().scrollBy({ top: delta, behavior: 'instant' });

    // ---------------------------------------------------------------- chapters

    /** Pull everything we need out of a viewer page, live or fetched. */
    function parseChapter(doc, url) {
      const link = (selector) => {
        const href = doc.querySelector(selector)?.getAttribute('href');
        if (!href || href.startsWith('#')) return null;
        const resolved = new URL(href, url);
        return resolved.origin === location.origin ? resolved.href : null;
      };
      return {
        url,
        docTitle: doc.title,
        name: doc.querySelector('.subj_episode')?.textContent.trim() || 'Next episode',
        number: doc.querySelector('._btnOpenEpisodeList')?.textContent.trim() || '',
        prev: link('a._prevEpisode'),
        next: link('a._nextEpisode'),
      };
    }

    const chapters = [{ ...parseChapter(document, location.href), el: firstList }];
    const origin = chapters[0]; // the chapter the page was opened on
    let current = origin;
    let loadState = 'idle'; // idle | loading | error | end (for chapters after the last)
    let topState = 'idle'; // idle | loading | error | end (for chapters before the first)
    let topRetryAt = 0;

    const status = document.createElement('div');
    status.className = 'wcr-status';
    firstList.after(status);

    // Images still to load, in reading order. The site lazy-loads the first chapter
    // itself, but only on window scroll, so that chapter is included for rotated mode.
    let pendingImages = [];

    function queueImage(img, src, source, cors = true) {
      const width = parseFloat(source.getAttribute('width'));
      const height = parseFloat(source.getAttribute('height'));
      // Reserve the space up front so nothing shifts as images arrive.
      if (width && height) {
        img.style.width = `${width}px`;
        img.style.aspectRatio = `${width} / ${height}`;
      }
      img.dataset.src = src;
      // Asked for with CORS, so the same download can later be read for comparing
      // images; if the server refuses, fall back to an ordinary request.
      if (cors) {
        img.crossOrigin = 'anonymous';
        img.addEventListener(
          'error',
          () => {
            if (!img.crossOrigin) return;
            img.removeAttribute('crossorigin');
            img.src = src;
          },
          { once: true }
        );
      }
      pendingImages.push({ img, src });
    }

    for (const img of firstList.querySelectorAll('img._images')) {
      if (img.dataset.url) queueImage(img, img.dataset.url, img, false); // the site loads these itself
    }
    firstList.append(makeCommentsButton(origin));

    function loadNearbyImages() {
      const limit = viewHeight() + IMAGE_MARGIN;
      let beyond = false;
      pendingImages = pendingImages.filter(({ img, src }) => {
        beyond ||= topOf(img) > limit;
        if (beyond || bottomOf(img) < -IMAGE_MARGIN) return true;
        if (img.src !== src) img.src = src;
        return false;
      });
    }

    /** The title between chapters. It stands where the previous episode's comments would have been. */
    function makeHeading(info) {
      const heading = document.createElement('div');
      heading.className = 'wcr-heading';
      heading.textContent = info.name;
      heading.title = "Show the previous episode's comments and more";
      heading.tabIndex = 0;
      heading.setAttribute('role', 'button');
      const openPrevious = () => {
        const previous = chapters[chapters.indexOf(info) - 1];
        if (previous) openDetails(previous);
      };
      heading.addEventListener('click', openPrevious);
      heading.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') openPrevious();
      });
      info.heading = heading;
      return heading;
    }

    /** Closes each episode: its comments are the ones a reader wants after the last page. */
    function makeCommentsButton(info) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'wcr-comments-button';
      button.textContent = `💬 Comments — ${info.name}`;
      button.addEventListener('click', () => openDetails(info));
      return button;
    }

    function buildChapter(doc, info) {
      const el = document.createElement('section');
      el.className = 'viewer_img wcr-chapter';

      el.append(makeHeading(info));

      for (const source of doc.querySelectorAll('#_imageList img._images')) {
        const src = source.dataset.url || source.getAttribute('src');
        if (!src) continue;
        const img = document.createElement('img');
        img.alt = '';
        queueImage(img, src, source);
        el.append(img);
      }
      el.append(makeCommentsButton(info));
      return el;
    }

    async function loadNext() {
      const url = chapters.at(-1).next;
      if (!url) {
        loadState = 'end';
        status.textContent = "You're all caught up!";
        return;
      }
      loadState = 'loading';
      status.textContent = 'Loading next episode…';
      try {
        const response = await fetch(url, { credentials: 'include' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        if (!doc.querySelector('#_imageList img._images')) throw new Error('no images on page');
        const info = parseChapter(doc, url);
        info.el = buildChapter(doc, info);
        status.before(info.el);
        status.textContent = '';
        const previous = chapters.at(-1);
        chapters.push(info);
        loadState = 'idle';
        onScroll();
        hideRepeats(previous, info);
      } catch (error) {
        console.warn(TAG, url, error);
        loadState = 'error';
        showError(url);
      }
    }

    async function loadPrevious() {
      const old = chapters[0];
      if (!old.prev) {
        topState = 'end';
        return;
      }
      topState = 'loading';
      try {
        const response = await fetch(old.prev, { credentials: 'include' });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const doc = new DOMParser().parseFromString(await response.text(), 'text/html');
        if (!doc.querySelector('#_imageList img._images')) throw new Error('no images on page');
        const info = parseChapter(doc, old.prev);
        const queued = pendingImages.length;
        info.el = buildChapter(doc, info);
        pendingImages.unshift(...pendingImages.splice(queued)); // keep the queue in reading order

        // Insert above without moving what's on screen.
        const anchor = old.el.querySelector('img');
        const before = topOf(anchor);
        old.el.before(info.el);
        if (!old.heading) old.el.prepend(makeHeading(old));
        chapters.unshift(info);
        carry = 0;
        scrollView(topOf(anchor) - before);
        topState = 'idle';
        onScroll();
        hideRepeats(info, old);
      } catch (error) {
        console.warn(TAG, old.prev, error);
        topState = 'error';
        topRetryAt = performance.now() + 5000;
      }
    }

    // Only when reading upward, and not while the site is still jumping to the
    // bookmark, which would land in the wrong place if the page grew above it.
    const startedAt = performance.now();
    let lastTop = null;

    function wantPrevious() {
      if (performance.now() - startedAt < 2500) return;
      if (topState === 'error' && performance.now() > topRetryAt) topState = 'idle';
      if (topState !== 'idle') return;
      if (topOf(chapters[0].el) > -Math.max(viewHeight() * 3, IMAGE_MARGIN)) loadPrevious();
    }

    // Once the site has settled, also load the previous episode ahead of any upward
    // scroll (if we're near the top), so a short scroll up reaches its comments.
    setTimeout(wantPrevious, 2600);

    const COMPARE = 8; // how many images at each edge to compare

    /** Hide leading images that repeat the end of the previous chapter. They still load. */
    async function hideRepeats(previous, info) {
      const tail = [...previous.el.querySelectorAll('img')].filter((img) => !img.classList.contains('wcr-repeat')).slice(-COMPARE);
      const head = [...info.el.querySelectorAll('img')].slice(0, COMPARE);
      try {
        for (const img of [...tail, ...head]) if (img.src !== img.dataset.src) img.src = img.dataset.src;
        const [tailPrints, headPrints] = await Promise.all(
          [tail, head].map((imgs) => Promise.all(imgs.map(wcrFingerprint)))
        );
        const count = wcrOverlap(tailPrints, headPrints);
        for (const img of head.slice(0, count)) img.classList.add('wcr-repeat');
        if (count) console.info(`${TAG} hid ${count} repeated image(s) at the start of ${info.name}`);
      } catch (error) {
        console.warn(TAG, 'could not check for repeated images', error);
      }
    }

    function showError(url) {
      const retry = document.createElement('button');
      retry.textContent = 'Retry';
      retry.addEventListener('click', loadNext);
      const open = document.createElement('a');
      open.href = url;
      open.textContent = 'Open it directly';
      status.replaceChildren("Couldn't load the next episode.", retry, open);
    }

    /** Keep the URL, title and site toolbar in step with the chapter on screen. */
    function setCurrent(chapter) {
      current = chapter;
      history.replaceState(history.state, '', chapter.url);
      document.title = chapter.docTitle;
      const name = document.querySelector('#toolbar .subj_episode');
      if (name) name.textContent = name.title = chapter.name;
      const number = document.querySelector('#toolbar ._btnOpenEpisodeList');
      if (number) number.textContent = chapter.number;
      for (const [selector, href] of [
        ['#toolbar a._prevEpisode', chapter.prev],
        ['#toolbar a._nextEpisode', chapter.next],
      ]) {
        const link = document.querySelector(selector);
        if (!link) continue;
        link.style.visibility = href ? '' : 'hidden';
        if (href) link.href = href;
      }
    }

    // The image at the top of the view, remembered so that a resize (which reflows
    // every image) can put it back: at worst up to one image earlier, never later.
    let anchorImage = null;
    let anchorAt = 0;
    let resizing = false;
    let resizeTimer = 0;
    let anchorTimer = 0;

    function saveAnchor() {
      if (resizing) return;
      const now = performance.now();
      if (now - anchorAt < 50) {
        // Too soon: look again once scrolling pauses, so the last position is kept.
        clearTimeout(anchorTimer);
        anchorTimer = setTimeout(saveAnchor, 60);
        return;
      }
      anchorAt = now;
      const chapter = chapters.findLast((c) => topOf(c.el) <= 0) || chapters[0];
      for (const img of chapter.el.querySelectorAll('img')) {
        if (img.classList.contains('wcr-repeat')) continue;
        if (bottomOf(img) > 1) {
          anchorImage = img;
          return;
        }
      }
    }

    function onResize() {
      resizing = true;
      clearTimeout(resizeTimer);
      resizeTimer = setTimeout(() => (resizing = false), 250);
      const restore = () => {
        if (!anchorImage?.isConnected) return;
        carry = 0;
        const offset = topOf(anchorImage);
        if (Math.abs(offset) > 1) scrollView(offset);
      };
      restore();
      requestAnimationFrame(restore); // once the new layout has settled
      onScroll();
    }

    function onScroll() {
      saveAnchor();
      const middle = viewHeight() / 2;
      const visible = chapters.findLast((c) => topOf(c.el) <= middle) || chapters[0];
      if (visible !== current) setCurrent(visible);
      loadNearbyImages();

      const top = scroller().scrollTop;
      if (lastTop !== null && top < lastTop) wantPrevious();
      lastTop = top;

      // Fetch earlier at high speeds so scrolling never has to wait.
      const lead = Math.max(viewHeight() * 3, IMAGE_MARGIN, playing ? speed * 5 : 0);
      if (loadState === 'idle' && topOf(status) < viewHeight() + lead) loadNext();
    }

    // ----------------------------------------------------------------- details

    // The comments are loaded by the site's own script, and the site blanks its page
    // when it is framed, so talk to the comments service directly and list them here.
    const LANGUAGES = { en: 'ENGLISH', es: 'SPANISH', fr: 'FRENCH', de: 'GERMAN', id: 'INDONESIAN', th: 'THAI', 'zh-hant': 'CHINESE_TC' };
    const PAGE_SIZE = 20;
    const REPLY_PAGE_SIZE = 10;
    const MAX_COMMENT_LENGTH = 500;

    // Like the control panel, in a shadow root: nothing on the page (its styles, or
    // an ad blocker's rules about anything called a "modal") can reach or hide it.
    const modalHost = document.createElement('div');
    const modalRoot = modalHost.attachShadow({ mode: 'open' });
    modalRoot.innerHTML = `
      <style>
        .wcr-modal {
          position: fixed;
          top: 50%;
          left: 50%;
          right: auto;
          bottom: auto;
          margin: 0;
          max-width: none;
          max-height: none;
          border: 0;
          align-items: center;
          justify-content: center;
          box-sizing: border-box;
          width: var(--wcr-width, 100vw);
          height: var(--wcr-height, 100vh);
          padding: 24px;
          transform: translate(-50%, -50%) rotate(var(--wcr-rotation, 0deg));
          background: rgba(0, 0, 0, 0.6);
        }

        .wcr-modal[open] {
          display: flex;
        }

        .wcr-modal-bar {
          display: block;
          box-sizing: border-box;
          width: min(100%, 760px);
          background: #fff;
        }

        .wcr-modal {
          flex-direction: column;
        }

        .wcr-modal::backdrop {
          background: none;
        }

        .wcr-modal-bar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          flex: none;
          padding: 10px 16px;
          border-radius: 10px 10px 0 0;
          border-bottom: 1px solid #ddd;
          font: 600 16px system-ui, sans-serif;
          color: #222;
        }

        .wcr-modal-bar button {
          border: 0;
          background: none;
          font-size: 18px;
          cursor: pointer;
        }

        .wcr-modal-body {
          display: block;
          flex: 1;
          box-sizing: border-box;
          width: min(100%, 760px);
          min-height: 0;
          overflow-y: auto;
          padding: 0 16px 16px;
          border-radius: 0 0 10px 10px;
          background: #fff;
          color: #222;
          font: 14px/1.5 system-ui, sans-serif;
        }

        .wcr-comment {
          padding: 12px 0;
          border-bottom: 1px solid #eee;
        }

        .wcr-comment-head {
          display: flex;
          gap: 8px;
          align-items: baseline;
        }

        .wcr-comment-head span,
        .wcr-comment-foot {
          color: #888;
          font-size: 12px;
        }

        .wcr-comment-body {
          margin: 4px 0;
          white-space: pre-wrap;
          overflow-wrap: anywhere;
        }

        .wcr-sub {
          padding: 56px 24px 24px;
        }

        .wcr-sub .wcr-modal-bar,
        .wcr-sub .wcr-modal-body {
          width: min(100%, 680px);
        }

        .wcr-sub .wcr-modal-bar {
          box-shadow: 0 -4px 24px rgba(0, 0, 0, 0.3);
        }

        .wcr-sticky {
          position: sticky;
          top: 0;
          z-index: 1;
          margin: 0 -16px;
          padding: 0 16px 4px;
          border-bottom: 2px solid #e4e4e4;
          background: #fff;
        }

        .wcr-sentinel {
          height: 1px;
        }

        .wcr-modal-note {
          padding: 24px 0;
          text-align: center;
          color: #666;
        }

        .wcr-modal-note a,
        .wcr-modal-note button {
          margin-left: 12px;
          font: inherit;
          color: #008f4c;
          text-decoration: underline;
          background: none;
          border: 0;
          cursor: pointer;
        }

        .wcr-comment-foot {
          display: flex;
          gap: 12px;
          align-items: center;
        }

        .wcr-link {
          padding: 0;
          border: 0;
          background: none;
          color: #008f4c;
          font: inherit;
          cursor: pointer;
        }

        .wcr-link:hover {
          text-decoration: underline;
        }



        .wcr-composer {
          display: block;
          padding: 12px 0;
        }

        .wcr-composer textarea {
          display: block;
          box-sizing: border-box;
          width: 100%;
          padding: 8px;
          border: 1px solid #ccc;
          border-radius: 8px;
          font: inherit;
          resize: vertical;
        }

        .wcr-composer-row {
          display: flex;
          gap: 12px;
          align-items: center;
          justify-content: flex-end;
          margin-top: 6px;
        }

        .wcr-composer-note {
          flex: 1;
          color: #888;
          font-size: 12px;
        }

        .wcr-submit {
          padding: 6px 18px;
          border: 0;
          border-radius: 16px;
          background: #00d564;
          color: #000;
          font: 600 14px system-ui, sans-serif;
          cursor: pointer;
        }

        .wcr-submit:disabled {
          opacity: 0.5;
          cursor: default;
        }
      </style>`;
    // A dialog is shown in the browser's top layer, above everything on the page
    // whatever its z-index or stacking context.
    const modal = document.createElement('dialog');
    modal.className = 'wcr-modal';
    const modalBar = document.createElement('div');
    modalBar.className = 'wcr-modal-bar';
    const modalTitle = document.createElement('span');
    const modalClose = document.createElement('button');
    modalClose.type = 'button';
    modalClose.textContent = '✕';
    modalClose.title = 'Close (Esc)';
    modalClose.setAttribute('aria-label', 'Close');
    modalBar.append(modalTitle, modalClose);
    const modalBody = document.createElement('div');
    modalBody.className = 'wcr-modal-body';
    const modalComposer = document.createElement('div');
    const modalList = document.createElement('div');
    modalBody.append(modalComposer, modalList);
    modal.append(modalBar, modalBody);
    modalRoot.append(modal);
    document.body.append(modalHost);

    const modalOpen = () => modal.open;
    let modalToken = 0; // identifies the latest request, so a slow one can't fill a newer modal

    const pageIdOf = (info) => {
      const url = new URL(info.url);
      const kind = url.pathname.includes('/canvas/') ? 'c' : 'w';
      return `${kind}_${url.searchParams.get('title_no')}_${url.searchParams.get('episode_no')}`;
    };

    // What the comments service has already told us is kept (least recently used
    // first out) so that nothing is ever fetched twice; posting clears it.
    const CACHE_LIMIT = 1_000_000; // bytes of comments
    const cache = new Map(); // request URL -> { result, size }
    const inflight = new Map(); // request URL -> promise, so identical requests share one fetch
    let cacheSize = 0;

    function remember(key, result) {
      const size = JSON.stringify(result).length * 2; // UTF-16
      if (size > CACHE_LIMIT) return;
      cache.set(key, { result, size });
      cacheSize += size;
      for (const [oldest, entry] of cache) {
        if (cacheSize <= CACHE_LIMIT) break;
        cache.delete(oldest);
        cacheSize -= entry.size;
      }
    }

    function forgetCache() {
      cache.clear();
      cacheSize = 0;
    }

    /** A call to the site's comments service, as its own script would make it. */
    function api(info, path, { query, method = 'GET', body } = {}) {
      const url = new URL(`/p/api/community/${path}`, location.origin);
      if (query) url.search = new URLSearchParams(query);
      if (method !== 'GET') {
        return send(info, url, method, body).then((result) => {
          forgetCache(); // what we've read is now out of date
          return result;
        });
      }
      const key = url.href;
      const hit = cache.get(key);
      if (hit) {
        cache.delete(key); // move to the recent end
        cache.set(key, hit);
        return Promise.resolve(hit.result);
      }
      if (!inflight.has(key)) {
        const request = send(info, url, 'GET')
          .then((result) => (remember(key, result), result))
          .finally(() => inflight.delete(key));
        inflight.set(key, request);
      }
      return inflight.get(key);
    }

    async function send(info, url, method, body) {
      const headers = {
        language: LANGUAGES[new URL(info.url).pathname.split('/')[1]] || 'ENGLISH',
        'service-type': 'GW',
        'service-ticket-id': 'epicom',
        platform: 'WEB_PC',
        'content-type': 'application/json',
      };
      if (method !== 'GET') {
        // The token is fetched fresh each time, never from the cache.
        const token = await send(info, new URL('/p/api/community/v1/api-token', location.origin), 'GET');
        headers['api-token'] = token.token;
      }
      const response = await fetch(url, { method, credentials: 'include', headers, body: body && JSON.stringify(body) });
      const json = await response.json().catch(() => null);
      if (!response.ok || json?.status !== 'success') {
        throw new Error(json?.error?.typeMessage || `HTTP ${response.status}`);
      }
      return json.result;
    }

    const element = (tag, className, text) => {
      const el = document.createElement(tag);
      if (className) el.className = className;
      if (text !== undefined) el.textContent = text;
      return el;
    };

    const linkButton = (label, onClick) => {
      const button = element('button', 'wcr-link', label);
      button.type = 'button';
      button.addEventListener('click', onClick);
      return button;
    };

    /** A box to write in. `send(text)` posts it; the box clears when that succeeds. */
    function composer(placeholder, send, onCancel) {
      const form = element('form', 'wcr-composer');
      const input = element('textarea');
      input.placeholder = placeholder;
      input.maxLength = MAX_COMMENT_LENGTH;
      input.rows = 2;
      const note = element('span', 'wcr-composer-note');
      const submit = element('button', 'wcr-submit', 'Post');
      submit.type = 'submit';
      const row = element('div', 'wcr-composer-row');
      row.append(note, ...(onCancel ? [linkButton('Cancel', onCancel)] : []), submit);
      form.append(input, row);
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text) return;
        submit.disabled = true;
        note.textContent = 'Posting…';
        try {
          await send(text);
          input.value = '';
          note.textContent = '';
          onCancel?.();
        } catch (error) {
          console.warn(TAG, 'could not post comment', error);
          note.textContent = /LOGIN|AUTH|TOKEN|401|403/i.test(error.message)
            ? 'Log in to webtoons.com to comment.'
            : `Couldn't post (${error.message}).`;
        } finally {
          submit.disabled = false;
        }
      });
      return form;
    }

    /** Pages load as their end scrolls into view, so there is nothing to click. */
    function whenVisible(observers, root, target, load) {
      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return;
          observer.disconnect();
          observers.delete(observer);
          load();
        },
        { root, rootMargin: '400px' }
      );
      observers.add(observer);
      observer.observe(target);
    }

    const stopWatching = (observers) => {
      for (const observer of observers) observer.disconnect();
      observers.clear();
    };

    /**
     * One comment. `options.best` marks a top comment. `options.onReply(post)` is told
     * about replies written beneath it; `options.replies` hides the replies link
     * (inside the replies view).
     */
    function commentElement(info, post, { best = false, onReply, showReplies = true } = {}) {
      const item = element('div', 'wcr-comment');
      const head = element('div', 'wcr-comment-head');
      const when = [best ? 'Best' : '', post.createdAt ? new Date(post.createdAt).toLocaleDateString() : ''].filter(Boolean).join(' · ');
      head.append(element('strong', '', post.createdBy?.name?.trim() || 'Anonymous'), element('span', '', when));
      const likes = post.reactions?.flatMap((r) => r.emotions).reduce((sum, e) => sum + (e.count || 0), 0) || 0;
      const foot = element('div', 'wcr-comment-foot');
      foot.append(element('span', '', `👍 ${likes.toLocaleString()}`));
      const slot = element('div'); // where a reply box appears
      item.append(head, element('div', 'wcr-comment-body', post.body), foot, slot);

      if (showReplies && post.activeChildPostCount) {
        const n = post.activeChildPostCount;
        foot.append(linkButton(`${n} ${n === 1 ? 'reply' : 'replies'}`, () => openReplies(info, post)));
      }
      foot.append(
        linkButton('Reply', () => {
          if (slot.firstChild) return slot.replaceChildren();
          const parentId = post.depth > 1 && post.parentId ? post.parentId : post.id;
          slot.append(
            composer(
              `Reply to ${post.createdBy?.name?.trim() || 'this comment'}`,
              async (text) => {
                const { post: created } = await postComment(info, text, parentId);
                onReply?.(created);
              },
              () => slot.replaceChildren()
            )
          );
          slot.querySelector('textarea').focus();
        })
      );
      return item;
    }

    function postComment(info, text, parentId) {
      return api(info, 'v2/post', {
        method: 'POST',
        body: {
          pageId: pageIdOf(info),
          ...(parentId && { parentId }),
          settings: { reply: 'ON', reaction: 'ON', spoilerFilter: 'OFF' },
          title: '',
          body: text,
        },
      });
    }

    // ------------------------------------------------------------------ replies

    // A second dialog over the first: the comment stays pinned at the top while its
    // replies scroll beneath it.
    const subModal = document.createElement('dialog');
    subModal.className = 'wcr-modal wcr-sub';
    const subBar = element('div', 'wcr-modal-bar');
    const subTitle = element('span', '', 'Replies');
    const subClose = element('button', '', '✕');
    subClose.type = 'button';
    subClose.title = 'Back to the comments (Esc)';
    subClose.setAttribute('aria-label', 'Close replies');
    subBar.append(subTitle, subClose);
    const subBody = element('div', 'wcr-modal-body');
    const subPinned = element('div', 'wcr-sticky');
    const subComposer = element('div');
    const subList = element('div');
    subBody.append(subPinned, subComposer, subList);
    subModal.append(subBar, subBody);
    modalRoot.append(subModal);

    const subObservers = new Set();
    let subToken = 0;

    function openReplies(info, post) {
      subToken++;
      stopWatching(subObservers);
      subTitle.textContent = 'Replies';
      subList.replaceChildren();
      const addReply = (created) => {
        subList.append(commentElement(info, created, { showReplies: false, onReply: addReply }));
        created.parentId && subList.lastChild.scrollIntoView({ block: 'nearest' });
      };
      subPinned.replaceChildren(
        commentElement(info, post, { showReplies: false, onReply: (created) => addReply(created) })
      );
      subComposer.replaceChildren(
        composer(`Reply to ${post.createdBy?.name?.trim() || 'this comment'}`, async (text) => {
          const { post: created } = await postComment(info, text, post.id);
          addReply(created);
        })
      );
      subBody.scrollTop = 0;
      if (!subModal.open) subModal.showModal();
      subClose.focus();
      const seen = new Set(); // a page starts at the previous page's last reply
      loadReplies(info, post, '', subToken, seen, addReply);
    }

    function closeReplies() {
      if (subModal.open) subModal.close();
      subToken++;
      stopWatching(subObservers);
      subList.replaceChildren();
      subPinned.replaceChildren();
      subComposer.replaceChildren();
    }

    /** Replies come a few at a time, oldest first. */
    async function loadReplies(info, post, cursor, token, seen, addReply) {
      const note = element('div', 'wcr-modal-note', 'Loading replies…');
      subList.append(note);
      try {
        const result = await api(info, `v2/post/${post.id}/child-posts`, {
          query: {
            sort: 'oldest',
            displayBlindCommentAsService: 'false',
            prevSize: '0',
            nextSize: String(REPLY_PAGE_SIZE),
            withCursor: 'false',
            offsetPostId: cursor,
          },
        });
        if (token !== subToken) return;
        note.remove();
        let added = 0;
        for (const reply of result.posts || []) {
          if (seen.has(reply.id)) continue;
          seen.add(reply.id);
          subList.append(commentElement(info, reply, { showReplies: false, onReply: addReply }));
          added++;
        }
        if (!subList.children.length) {
          note.textContent = 'No replies.';
          subList.append(note);
        }
        if (result.pagination?.next && added) {
          const end = element('div', 'wcr-sentinel');
          subList.append(end);
          whenVisible(subObservers, subBody, end, () => {
            end.remove();
            loadReplies(info, post, result.pagination.next, token, seen, addReply);
          });
        }
      } catch (error) {
        if (token !== subToken) return;
        console.warn(TAG, error);
        note.replaceChildren(
          `Couldn't load the replies (${error.message}). `,
          linkButton('Retry', () => {
            note.remove();
            loadReplies(info, post, cursor, token, seen, addReply);
          })
        );
      }
    }

    subClose.addEventListener('click', closeReplies);
    subModal.addEventListener('cancel', (event) => {
      event.preventDefault();
      closeReplies();
    });
    subModal.addEventListener('click', (event) => {
      if (event.target === subModal) closeReplies();
    });

    // ----------------------------------------------------------------- comments

    const mainObservers = new Set();

    async function loadComments(info, cursor, token) {
      const note = element('div', 'wcr-modal-note', 'Loading comments…');
      modalList.append(note);
      try {
        console.info(TAG, 'requesting comments', cursor ? `after ${cursor}` : 'first page');
        const result = await api(info, `v1/page/${pageIdOf(info)}/posts/search`, {
          query: {
            categoryId: '',
            pinRepresentation: 'distinct',
            displayBlindCommentAsService: 'false',
            prevSize: '0',
            nextSize: String(PAGE_SIZE),
            ...(cursor && { cursor }),
          },
        });
        console.info(TAG, `received ${result.posts?.length ?? 0} comments`);
        if (token !== modalToken) return;
        note.remove();
        if (!cursor) {
          modalTitle.textContent = `${info.name} · ${(result.activeRootPostCount ?? 0).toLocaleString()} comments`;
          for (const post of result.tops || []) modalList.append(commentElement(info, post, { best: true, onReply: () => openReplies(info, post) }));
        }
        for (const post of result.posts || []) modalList.append(commentElement(info, post, { onReply: () => openReplies(info, post) }));
        if (!modalList.children.length) {
          note.textContent = 'No comments yet.';
          modalList.append(note);
        }
        if (result.pagination?.next && result.posts?.length) {
          const end = element('div', 'wcr-sentinel');
          modalList.append(end);
          whenVisible(mainObservers, modalBody, end, () => {
            end.remove();
            loadComments(info, result.pagination.next, token);
          });
        }
      } catch (error) {
        if (token !== modalToken) return;
        console.warn(TAG, error);
        const open = element('a', '', 'Open the episode');
        open.href = info.url;
        open.target = '_blank';
        note.replaceChildren(
          `Couldn't load the comments (${error.message}). `,
          linkButton('Retry', () => {
            note.remove();
            loadComments(info, cursor, token);
          }),
          open
        );
      }
    }

    function openDetails(info) {
      console.info(TAG, 'opening comments for', info.name);
      setPlaying(false);
      stopWatching(mainObservers);
      modalTitle.textContent = info.name;
      modalList.replaceChildren();
      modalComposer.replaceChildren(
        composer('Write a comment…', async (text) => {
          const { post } = await postComment(info, text);
          modalList.prepend(commentElement(info, post, { onReply: () => openReplies(info, post) }));
        })
      );
      modalBody.scrollTop = 0;
      if (!modal.open) modal.showModal();
      modalClose.focus();
      const box = modal.getBoundingClientRect();
      console.info(TAG, `modal shown at ${box.width}x${box.height}`);
      loadComments(info, null, ++modalToken);
    }

    function closeDetails() {
      closeReplies();
      modal.close();
      modalToken++;
      stopWatching(mainObservers);
      modalList.replaceChildren();
      modalComposer.replaceChildren();
    }

    modalClose.addEventListener('click', closeDetails);
    modal.addEventListener('cancel', (event) => {
      event.preventDefault(); // Esc: close through our own path
      closeDetails();
    });
    modal.addEventListener('click', (event) => {
      if (event.target === modal) closeDetails();
    });


    // ------------------------------------------------------------- auto-scroll

    let speed = DEFAULT_SPEED;
    let playing = false;
    let lastFrame = 0;
    let carry = 0; // distance owed (or overshot, if negative) due to the browser's pixel rounding
    let wakeLock = null;

    function frame(now) {
      if (!playing) return;
      // Cap the gap so returning to a background tab doesn't cause a jump.
      const elapsed = Math.min(now - lastFrame, 100) / 1000;
      lastFrame = now;

      // Never scroll past the loaded chapters into the comments and footer.
      const room = bottomOf(status) - viewHeight();
      if (room <= 1) {
        carry = 0;
        if (loadState === 'end' || loadState === 'error') return setPlaying(false);
      } else {
        carry = Math.min(carry + speed * elapsed, room);
        if (carry > 0) {
          const view = scroller();
          const before = view.scrollTop;
          scrollView(carry);
          carry -= view.scrollTop - before;
        }
      }
      requestAnimationFrame(frame);
    }

    function setPlaying(value) {
      if (value === playing) return;
      playing = value;
      ui.play.textContent = playing ? '❚❚' : '▶';
      ui.play.title = playing ? 'Pause (Space)' : 'Auto-scroll (Space)';
      ui.play.setAttribute('aria-label', playing ? 'Pause auto-scroll' : 'Start auto-scroll');
      updateWakeLock();
      if (playing) {
        carry = 0;
        lastFrame = performance.now();
        requestAnimationFrame(frame);
      }
    }

    /** Stop the display from sleeping while reading hands-free. */
    async function updateWakeLock() {
      if (!playing) {
        wakeLock?.release();
        wakeLock = null;
        return;
      }
      try {
        const lock = await navigator.wakeLock.request('screen');
        if (playing && !wakeLock) wakeLock = lock;
        else lock.release();
      } catch {
        // Unsupported or refused (e.g. low battery): scrolling still works.
      }
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !playing) return;
      wakeLock = null; // the browser drops the lock when the tab is hidden
      updateWakeLock();
    });

    function setSpeed(value, save = true) {
      if (Number.isFinite(value)) speed = Math.min(MAX_SPEED, Math.max(MIN_SPEED, Math.round(value)));
      ui.number.value = speed;
      ui.slider.value = Math.min(speed, SLIDER_MAX);
      if (save) chrome.storage.local.set({ speed });
    }

    const nudge = (direction) => setSpeed(speed + direction * Math.max(5, Math.round(speed * 0.1)));

    // ---------------------------------------------------------------- rotation

    // Holds the chapters' place in the page while they are on the stage, so the
    // site's own layout and scroll position are undisturbed.
    const spacer = document.createElement('div');

    function setRotation(value, save = true) {
      if (save) chrome.storage.local.set({ rotation: value });
      if (value === rotation) return;
      // Keep the same point of the same chapter at the top of the view.
      const anchor = current.el;
      const progress = -topOf(anchor) / (bottomOf(anchor) - topOf(anchor));
      const wasRotated = rotation !== 0;
      const content = [...chapters.map((c) => c.el), status];

      if (value && !wasRotated) {
        spacer.style.height = `${bottomOf(status) - topOf(chapters[0].el)}px`;
        chapters[0].el.before(spacer);
        stage.append(...content);
        document.body.append(stage);
      } else if (!value) {
        spacer.replaceWith(...content);
        stage.remove();
      }
      rotation = value;
      document.documentElement.classList.toggle('wcr-rotated', rotation !== 0);
      for (const el of [stage, host, modal, subModal]) {
        el.style.setProperty('--wcr-rotation', `${rotation}deg`);
        el.style.setProperty('--wcr-width', isSideways() ? '100vh' : '100vw');
        el.style.setProperty('--wcr-height', isSideways() ? '100vw' : '100vh');
      }
      host.toggleAttribute('data-rotated', rotation !== 0);

      carry = 0;
      lastTop = null;
      scrollView(topOf(anchor) + progress * (bottomOf(anchor) - topOf(anchor)));
      onScroll();
    }

    const cycleRotation = () => setRotation((rotation + 90) % 360);

    /** Apply the remembered rotation, still honouring the site's bookmark jump. */
    function restoreRotation(value) {
      if (value === -90) value = 270; // as saved by version 1.2 and earlier
      if (![90, 180, 270].includes(value)) return;
      setRotation(value, false);
      const start = stage.scrollTop;
      const followSite = () => {
        if (rotation && stage.scrollTop === start) scrollView(-spacer.getBoundingClientRect().top - start);
      };
      window.addEventListener('scroll', followSite, { once: true });
    }

    stage.addEventListener('scroll', onScroll, { passive: true });
    stage.addEventListener(
      'wheel',
      (event) => {
        if (event.ctrlKey) return; // pinch zoom
        event.preventDefault();
        // A turned laptop's trackpad is turned too, so swiping along the page
        // arrives as horizontal movement, or reversed when upside down. On its side,
        // vertical movement must be a separate mouse wheel, which needs no turning.
        const mostlyX = Math.abs(event.deltaX) > Math.abs(event.deltaY);
        let delta;
        if (rotation === 180) delta = mostlyX ? 0 : -event.deltaY;
        else if (mostlyX) delta = rotation === 90 ? -event.deltaX : event.deltaX;
        else delta = event.deltaY;
        const unit = [1, 40, viewHeight()][event.deltaMode];
        scrollView(delta * unit);
        if (delta < 0) wantPrevious();
      },
      { passive: false }
    );

    /** Scrolling keys, which the browser wouldn't send to the stage by itself. */
    function stageKeyDelta(event) {
      const page = viewHeight() * 0.9;
      switch (event.key) {
        case 'ArrowDown': return 60;
        case 'ArrowUp': return -60;
        case 'PageDown': return page;
        case 'PageUp': return -page;
        case ' ': return event.shiftKey ? -page : 0;
        case 'Home': return -stage.scrollHeight;
        case 'End': return stage.scrollHeight;
        default: return 0;
      }
    }

    // ---------------------------------------------------------------- controls

    const host = document.createElement('div');
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { position: fixed; left: 0; top: 0; height: 100vh; z-index: 2147483647; pointer-events: none; }
        :host([data-rotated]) {
          left: 50%; top: 50%; width: var(--wcr-width); height: var(--wcr-height);
          transform: translate(-50%, -50%) rotate(var(--wcr-rotation));
        }
        .panel, .edge { position: absolute; left: 0; top: 50%; pointer-events: auto; }
        .panel {
          display: flex; flex-direction: column; align-items: center; gap: 8px;
          box-sizing: border-box; width: 52px; padding: 8px 0; transform: translateY(-50%);
          border-radius: 0 14px 14px 0; background: rgba(20, 20, 20, .88); color: #fff;
          font: 12px system-ui, sans-serif; box-shadow: 0 2px 12px rgba(0, 0, 0, .35);
          opacity: .45; transition: opacity .15s, transform .15s;
        }
        .panel:hover, .panel:focus-within { opacity: 1; }
        /* Hidden: only a sliver at the edge remains, and hovering it slides the panel out. */
        .edge { display: none; width: 14px; height: 340px; transform: translateY(-50%); }
        .edge::after {
          content: ''; position: absolute; left: 0; top: 50%; width: 5px; height: 60px;
          transform: translateY(-50%); border-radius: 0 5px 5px 0; background: rgba(128, 128, 128, .6);
        }
        .hidden .edge { display: block; }
        .revealed .edge::after { display: none; }
        .hidden:not(.revealed) .panel:not(:focus-within) {
          transform: translate(-110%, -50%); box-shadow: none;
        }
        button {
          width: 36px; height: 36px; padding: 0; border: 0; border-radius: 50%;
          background: #00d564; color: #000; font-size: 14px; line-height: 1; cursor: pointer;
        }
        .rotate { font-size: 22px; }
        .power { height: 24px; border-radius: 6px; background: #444; color: #fff; font-size: 14px; }
        .hide { height: 24px; border-radius: 6px; background: #444; color: #fff; font-size: 18px; }
        input[type=range] {
          writing-mode: vertical-lr; direction: rtl; /* fastest at the top */
          width: 20px; height: 130px; margin: 0; accent-color: #00d564;
        }
        input[type=number] {
          box-sizing: border-box; width: 44px; padding: 4px 2px; border: 1px solid #555;
          border-radius: 6px; background: #000; color: #fff; font: inherit; text-align: center;
          appearance: textfield; -moz-appearance: textfield;
        }
        input::-webkit-inner-spin-button { display: none; }
      </style>
      <div class="dock">
        <div class="edge"></div>
        <div class="panel">
          <button type="button" class="play" title="Auto-scroll (Space)" aria-label="Start auto-scroll">▶</button>
          <input type="range" min="${MIN_SPEED}" max="${SLIDER_MAX}" aria-label="Scroll speed" title="Slower: -   Faster: +">
          <input type="number" min="${MIN_SPEED}" max="${MAX_SPEED}" aria-label="Scroll speed in pixels per second">
          <span>px/s</span>
          <button type="button" class="rotate" title="Rotate page (R)" aria-label="Rotate page">⟳</button>
          <button type="button" class="power" title="Turn the extension off" aria-label="Turn the extension off">⏻</button>
          <button type="button" class="hide"></button>
        </div>
      </div>`;
    const ui = {
      dock: shadow.querySelector('.dock'),
      edge: shadow.querySelector('.edge'),
      play: shadow.querySelector('.play'),
      hide: shadow.querySelector('.hide'),
      rotate: shadow.querySelector('.rotate'),
      power: shadow.querySelector('.power'),
      slider: shadow.querySelector('[type=range]'),
      number: shadow.querySelector('[type=number]'),
    };

    ui.play.addEventListener('click', () => {
      setPlaying(!playing);
      ui.play.blur();
    });
    ui.rotate.addEventListener('click', () => {
      cycleRotation();
      ui.rotate.blur();
    });

    function setPanelHidden(hidden, save = true) {
      ui.dock.classList.toggle('hidden', hidden);
      ui.dock.classList.remove('revealed'); // hide at once, though the pointer is still on it
      ui.hide.textContent = hidden ? '›' : '‹';
      ui.hide.title = hidden ? 'Keep panel visible' : 'Hide panel (hover the edge to show it)';
      ui.hide.setAttribute('aria-label', hidden ? 'Keep panel visible' : 'Hide panel');
      if (save) chrome.storage.local.set({ panelHidden: hidden });
    }

    ui.hide.addEventListener('click', () => {
      setPanelHidden(!ui.dock.classList.contains('hidden'));
      ui.hide.blur();
    });
    ui.power.addEventListener('click', async () => {
      await chrome.storage.local.set({ enabled: false });
      location.reload(); // the page returns to the site's own, at the episode being read
    });
    ui.edge.addEventListener('pointerenter', () => ui.dock.classList.add('revealed'));
    ui.dock.addEventListener('pointerleave', () => ui.dock.classList.remove('revealed'));

    ui.slider.addEventListener('input', () => setSpeed(ui.slider.valueAsNumber, false));
    ui.slider.addEventListener('change', () => {
      setSpeed(ui.slider.valueAsNumber);
      ui.slider.blur(); // hand the keyboard back to the shortcuts
    });
    ui.number.addEventListener('change', () => setSpeed(ui.number.valueAsNumber));
    ui.number.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') ui.number.blur();
    });

    // At the very top there is no scroll event to notice, so watch for the intent.
    window.addEventListener('wheel', (event) => event.deltaY < 0 && !rotation && !modalOpen() && wantPrevious(), { passive: true });
    window.addEventListener('keydown', (event) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key) && !modalOpen()) wantPrevious();
    });

    window.addEventListener(
      'keydown',
      (event) => {
        if (modalOpen()) {
          if (event.key === 'Escape') subModal.open ? closeReplies() : closeDetails();
          else return;
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (event.ctrlKey || event.metaKey || event.altKey) return;
        const target = event.composedPath()[0];
        if (target instanceof Element && target.closest('input, textarea, select, button, [contenteditable]')) return;
        if (event.key === ' ' && !event.shiftKey) {
          if (!event.repeat) setPlaying(!playing);
        } else if (event.key === '+' || event.key === '=') nudge(1);
        else if (event.key === '-') nudge(-1);
        else if (event.key.toLowerCase() === 'r') {
          if (!event.repeat) cycleRotation();
        } else if (rotation && stageKeyDelta(event)) scrollView(stageKeyDelta(event));
        else return;
        event.preventDefault();
        event.stopPropagation();
      },
      true
    );

    // ---------------------------------------------------------------- bookmark

    // WEBTOON bookmarks your scroll position in localStorage and returns to it on
    // load. It only knows about window scrolling in the chapter the page was opened
    // on, so when leaving from a later one, or while rotated, correct it.
    const BOOKMARK_KEY = 'recentWebtoon';

    function fixBookmark() {
      if (current === origin && !rotation) return;
      try {
        const params = new URL(current.url).searchParams;
        const bookmarks = JSON.parse(localStorage.getItem(BOOKMARK_KEY));
        const bookmark = bookmarks.find((b) => String(b.titleNo) === params.get('title_no'));
        if (!bookmark) return;
        const pageTop = (rotation ? spacer : firstList).getBoundingClientRect().top + scrollY;
        const firstImage = topOf(current.el.querySelector('img'));
        bookmark.episodeNo = Number(params.get('episode_no'));
        bookmark.episodeSeq = Number(current.number.replace(/\D/g, '')) || bookmark.episodeNo;
        bookmark.scrollPosition = Math.max(0, Math.round(pageTop - firstImage));
        localStorage.setItem(BOOKMARK_KEY, JSON.stringify(bookmarks));
      } catch (error) {
        console.warn(TAG, 'could not update bookmark', error);
      }
    }

    history.scrollRestoration = 'manual'; // the browser's saved position spans several chapters
    window.addEventListener('pagehide', fixBookmark);

    document.body.append(host);
    setSpeed(DEFAULT_SPEED, false);
    setPanelHidden(false, false);
    chrome.storage.local.get(['speed', 'rotation', 'panelHidden']).then((stored) => {
      setSpeed(stored.speed, false);
      setPanelHidden(Boolean(stored.panelHidden), false);
      restoreRotation(stored.rotation);
    });

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize, { passive: true });
    onScroll();
  }
})();
