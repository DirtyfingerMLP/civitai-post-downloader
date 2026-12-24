// --- CONFIGURATION ---
const BUTTON_ID = 'civitai-dl-btn-custom';
const BATCH_BTN_ID = 'civitai-dl-batch-btn';
const SELECT_CLASS = 'cpd-selectable';
const CHECK_CLASS = 'cpd-checkmark';

// Injected once: select-mode visuals + dropdown menu styling.
function ensureStyles() {
    if (document.getElementById('cpd-styles')) return;
    const style = document.createElement('style');
    style.id = 'cpd-styles';
    style.textContent = `
        .${SELECT_CLASS} { outline: 3px solid #ffffff !important; outline-offset: -1px; }
        .${CHECK_CLASS} {
            position: absolute; inset: 0; z-index: 50;
            display: flex; align-items: center; justify-content: center;
            pointer-events: none; user-select: none;
            font-size: 120px; line-height: 1; font-weight: 700;
            color: rgba(64, 192, 87, 0.5);
        }
        .cpd-menu {
            position: absolute; top: calc(100% + 6px); left: 0; z-index: 1000;
            min-width: 220px; padding: 4px; border-radius: 8px;
            background: var(--mantine-color-body, #fff); color: inherit;
            box-shadow: 0 4px 16px rgba(0,0,0,0.25);
        }
        .cpd-menu-item {
            display: block; width: 100%; padding: 8px 12px; border: none;
            background: transparent; color: inherit; font-size: 14px;
            text-align: left; cursor: pointer; border-radius: 6px;
        }
        .cpd-menu-item:hover { background: rgba(128,128,128,0.15); }
    `;
    document.head.appendChild(style);
}

// --- HELPERS ---
function sanitize(str) {
    return str ? str.replace(/[<>:"/\\|?*]/g, '').trim() : '';
}

function getElementByXPath(path, contextNode = document) {
    const res = document.evaluate(path, contextNode, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
    return res.singleNodeValue;
}

// --- LISTENER FOR PROGRESS UPDATES ---
// Serves both the single-post button and the batch dropdown's main button.
browser.runtime.onMessage.addListener((message) => {
    if (message.action === "progress_update") {
        const btn = getActiveDownloadButton();
        if (!btn) return;

        if (message.remaining > 0) {
            btn.innerText = `Downloading ${message.remaining}`;
            btn.style.backgroundColor = '#228be6'; // Blue
        } else {
            btn.innerText = "All Downloaded";
            btn.style.backgroundColor = '#40c057'; // Green

            // Reset after 3 seconds
            setTimeout(() => {
                const cur = getActiveDownloadButton();
                if (!cur) return;
                cur.innerText = "Download";
                cur.style.backgroundColor = '#228be6'; // Back to Blue
            }, 3000);
        }
    }
});

// Returns the button that should display download progress, if any.
function getActiveDownloadButton() {
    const single = document.getElementById(BUTTON_ID);
    if (single) return single;
    const batchWrap = document.getElementById(BATCH_BTN_ID);
    if (batchWrap) return batchWrap.querySelector('button[data-cpd-label="true"]');
    return null;
}

// --- POST TITLE / AUTHOR EXTRACTION (robust against layout changes) ---
// Replaces the old absolute XPaths that broke after site redesigns.

const normText = (s) => (s || '').replace(/\s+/g, ' ').trim();
const foldText = (s) => normText(s).toLowerCase().replace(/[^\w\s]+/g, '');

// Primary source is the browser tab title (e.g. "The Bar Tab: Part 1 | Civitai"),
// which survives DOM redesigns; falls back to a heading scan inside <main>.
function getPostTitle() {
    const raw = (document.title || '').trim();
    if (raw) {
        let cleaned = raw.replace(/\s*[|\-–—·:]\s*Civitai\s*$/i, '').trim();
        if (!cleaned || cleaned.toLowerCase() === 'civitai') {
            cleaned = (raw.toLowerCase() === 'civitai') ? '' : raw;
        }
        const safe = sanitize(cleaned);
        if (safe && safe.length <= 300) return safe;
    }
    // Fallback: first plausible heading inside <main>
    const headings = document.querySelectorAll('main h1, main h2, main h3');
    for (const h of headings) {
        const txt = sanitize(h.textContent);
        if (txt && txt.length <= 300 && !/^(comments?|oldest|newest)$/i.test(txt)) return txt;
    }
    return 'no_title';
}

// Locates the DOM node that renders the post title, used as an anchor to find the author.
function findTitleElement(titleText) {
    if (!titleText || titleText === 'no_title') return null;
    const target = foldText(titleText);
    if (!target) return null;
    let best = null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
    while (walker.nextNode()) {
        const el = walker.currentNode;
        if (el.id === BUTTON_ID) continue;
        const txt = foldText(el.textContent);
        if (!txt || txt.length > target.length + 40) continue;
        if (txt === target || txt.startsWith(target)) {
            if (!best || best.contains(el)) best = el; // keep the deepest match
        }
    }
    return best;
}

function isAfter(refEl, node) {
    return !!(refEl.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);
}

// Author = first /user/<name> link appearing after the title in document order.
// The username comes from the href itself; text content only validates candidates
// (avatar-only links have empty text and remain valid).
function extractUsername(titleEl) {
    const candidates = [];
    for (const a of document.querySelectorAll('a[href*="/user/"]')) {
        let seg = '';
        try { seg = decodeURIComponent(a.pathname.split('/').filter(Boolean).pop() || ''); } catch (e) { continue; }
        if (!seg || !/^[^\/\s]{2,64}$/.test(seg)) continue;
        candidates.push({ el: a, seg, text: normText(a.textContent) });
    }
    if (candidates.length === 0) return null;

    const looksLikeNameLink = (c) => !c.text || c.text.startsWith(c.seg);

    // Pass 1+2: proximity to the title element
    if (titleEl) {
        for (const c of candidates) {
            if (looksLikeNameLink(c) && isAfter(titleEl, c.el)) return c.seg;
        }
        for (const c of candidates) {
            if (isAfter(titleEl, c.el)) return c.seg;
        }
    }

    // Pass 3: fallback — first valid link inside <main>, else first overall
    const main = document.querySelector('main');
    for (const c of candidates) {
        if (looksLikeNameLink(c) && main && main.contains(c.el)) return c.seg;
    }
    for (const c of candidates) {
        if (looksLikeNameLink(c)) return c.seg;
    }
    return candidates[0].seg;
}

// Rewrites Civitai's image-proxy parameter segment (e.g. "/width=800,original=false,optimized=true/"
// or "/anim=false,width=450,optimized=true/") to request the original quality file.
function normalizeMediaUrl(rawUrl) {
    if (!rawUrl) return rawUrl;
    return rawUrl.replace(/\/([^/]*width=[^/]*)\//, '/original=true,quality=90,optimized=true/');
}

// Scrapes media items from all image/video cards inside rootEl.
// Shared by the single-post flow (rootEl = document) and batch SSR parsing.
function scrapeMediaFromCards(rootEl) {
    const candidateCards = rootEl.querySelectorAll('main div.mantine-Paper-root, div.mantine-Paper-root');
    const mediaItems = [];
    let validItemCount = 0;

    candidateCards.forEach((child) => {
        // --- STRICT WHITELIST FILTER ---
        // 1. Must have an anchor tag <a>
        const anchor = child.querySelector('a');
        if (!anchor) return;

        // 2. The Link MUST contain '/images/'
        // This implicitly excludes:
        // - Avatars (/user/...)
        // - Ads (/api/...)
        // - Pricing (/pricing)
        // - Posts (/posts/...)
        if (!anchor.href.includes('/images/')) {
            return;
        }

        // --- MEDIA EXTRACTION ---
        let url = null;
        let ext = 'jpg';
        let type = 'image';

        const videoEl = child.querySelector('video');
        if (videoEl) {
            type = 'video';
            const mp4Source = child.querySelector('source[type="video/mp4"]');
            const otherSource = child.querySelector('source');

            if (mp4Source) url = mp4Source.src;
            else if (otherSource) url = otherSource.src;
            else url = videoEl.src;

            if (url && url.includes('.webm')) ext = 'webm';
            else ext = 'mp4';
        } else {
            const imgEl = child.querySelector('img');
            if (imgEl) {
                // SSR-parsed fragments carry relative URLs; resolve against the post page origin.
                url = normalizeMediaUrl(imgEl.getAttribute('src') || imgEl.src);

                type = 'image';
                if (url.includes('.gif')) ext = 'gif';
                else if (url.includes('.webp')) ext = 'webp';
                else if (url.includes('.avif')) ext = 'avif';
            }
        }

        if (url) {
            validItemCount++;
            const positionIndex = validItemCount;

            let baseName = url.split('/').pop().split('?')[0];
            try { baseName = decodeURIComponent(baseName); } catch(e){}
            const lastDotIndex = baseName.lastIndexOf('.');
            let originalFilename = baseName;
            if (lastDotIndex > 0) {
                originalFilename = baseName.substring(0, lastDotIndex);
            }

            mediaItems.push({
                url: url,
                type: type,
                position: positionIndex,
                originalFilename: originalFilename,
                ext: ext
            });
        }
    });

    return mediaItems;
}

// --- SCRAPING LOGIC ---
function startDownloadProcess() {
    console.log("[CivitaiDL] Starting scrape...");
    
    try {
        const urlParts = window.location.pathname.split('/');
        const rawId = urlParts.find(part => /^\d+$/.test(part)) || '000000000';
        const postId = rawId.padStart(9, '0');

        // --- ROBUST METADATA EXTRACTION (no absolute XPaths) ---
        const postTitle = getPostTitle();
        const titleAnchorEl = findTitleElement(postTitle);
        const username = extractUsername(titleAnchorEl) || "unknown_user";
        console.log(`[CivitaiDL] Metadata -> title: "${postTitle}" | user: "${username}"`);

        // --- GLOBAL CARD SCANNER (shared with batch flow) ---
        const mediaItems = scrapeMediaFromCards(document);

        if (mediaItems.length === 0) {
            throw new Error("No image cards found. Page structure may have changed.");
        }

        if (mediaItems.length > 0) {
            console.log(`[CivitaiDL] Sending ${mediaItems.length} valid items...`);
            
            // UI FEEDBACK: Initial
            const btn = document.getElementById(BUTTON_ID);
            if (btn) btn.innerText = `...`;

            browser.runtime.sendMessage({
                action: "download_media",
                data: { username, postId, postTitle, media: mediaItems }
            })
            .then(response => {
                if (response && response.status === "success") {
                    // SET INITIAL STATE: "Downloading 20"
                    if (btn) btn.innerText = `Downloading ${response.count}`;
                } else {
                    console.error(response);
                    alert(`❌ Error: ${response ? response.message : "Unknown error"}`);
                    if (btn) btn.innerText = "Download";
                }
            })
            .catch(err => {
                console.error("Msg Error:", err);
                if (btn) btn.innerText = "Download";
            });
        } else {
            console.log("No valid media found.");
            const btn = document.getElementById(BUTTON_ID);
            if(btn) {
                btn.innerText = "0 Files";
                setTimeout(() => { btn.innerText = "Download"; }, 2000);
            }
        }

    } catch (error) {
        console.error(error);
        alert("DL Error: " + error.message);
    }
}

// =====================================================================
// --- MULTI-POST BATCH DOWNLOADING (user post-list pages) ---
// =====================================================================

const batchState = {
    selectMode: false,
    selected: new Set(),   // postIds chosen in select mode
    busy: false            // a batch is running
};

function isPostListPage() {
    return /^\/user\/[^/]+\/posts\/?$/.test(window.location.pathname);
}

// Returns [{ id, anchor }] for every loaded post card, in DOM order.
function collectLoadedPosts() {
    const seen = new Set();
    const posts = [];
    document.querySelectorAll('a[href^="/posts/"]').forEach((a) => {
        const m = a.getAttribute('href').match(/^\/posts\/(\d+)/);
        if (!m || seen.has(m[1])) return;
        // Only cards inside the masonry grid count (skips nav/footer links).
        if (!a.closest('[data-masonry-item="true"]')) return;
        seen.add(m[1]);
        posts.push({ id: m[1], anchor: a });
    });
    return posts;
}

// The visual card = the positioned div wrapping preview + menu + reactions.
function getVisualCard(anchor) {
    const item = anchor.closest('[data-masonry-item="true"]');
    if (!item) return null;
    return item.querySelector('div.relative.overflow-hidden') || anchor.parentElement;
}

// --- SELECT MODE ---
function applySelectMode(on) {
    batchState.selectMode = on;
    document.querySelectorAll('.' + SELECT_CLASS).forEach((el) => el.classList.remove(SELECT_CLASS));
    document.querySelectorAll('.' + CHECK_CLASS).forEach((el) => el.remove());
    if (!on) return;

    collectLoadedPosts().forEach(({ id, anchor }) => {
        const card = getVisualCard(anchor);
        if (!card) return;
        card.classList.add(SELECT_CLASS);
        if (batchState.selected.has(id)) addCheckmark(card);
    });
}

function addCheckmark(card) {
    let mark = card.querySelector('.' + CHECK_CLASS);
    if (!mark) {
        mark = document.createElement('div');
        mark.className = CHECK_CLASS;
        mark.textContent = '✓';
        card.appendChild(mark);
    }
}

// Capture-phase intercept: in select mode a post click toggles selection
// instead of navigating.
document.addEventListener('click', (e) => {
    if (!batchState.selectMode) return;
    const anchor = e.target.closest && e.target.closest('a[href^="/posts/"]');
    if (!anchor || !anchor.closest('[data-masonry-item="true"]')) return;
    e.preventDefault();
    e.stopPropagation();
    const m = anchor.getAttribute('href').match(/^\/posts\/(\d+)/);
    if (!m) return;
    const card = getVisualCard(anchor);
    if (batchState.selected.has(m[1])) {
        batchState.selected.delete(m[1]);
        if (card) {
            card.classList.remove(SELECT_CLASS);
            const mark = card.querySelector('.' + CHECK_CLASS);
            if (mark) mark.remove();
        }
    } else {
        batchState.selected.add(m[1]);
        if (card) {
            card.classList.add(SELECT_CLASS);
            addCheckmark(card);
        }
    }
}, true);

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && batchState.selectMode) applySelectMode(false);
});

// --- BATCH START ---
async function startBatchDownload() {
    if (batchState.busy) return;
    const posts = collectLoadedPosts();
    if (posts.length === 0) return;

    // Selection wins when non-empty, else "download all loaded".
    let targets = posts.filter((p) => batchState.selected.has(p.id));
    if (targets.length === 0) targets = posts;

    applySelectMode(false);
    batchState.busy = true;
    const btnWrap = document.getElementById(BATCH_BTN_ID);
    const btn = btnWrap ? btnWrap.querySelector('button[data-cpd-label="true"]') : null;
    if (btn) {
        btn.innerText = '...';
        btn.disabled = false;
    }
    if (btnWrap) btnWrap.style.opacity = '0.7';

    try {
        const username = decodeURIComponent(window.location.pathname.split('/').filter(Boolean)[1] || '') || 'unknown_user';
        const payload = [];
        let fallbackCount = 0;
        for (const p of targets) {
            let postTitle = '';
            let media = [];
            try {
                const res = await fetch(`/posts/${p.id}`, { credentials: 'include' });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                const html = await res.text();
                const doc = new DOMParser().parseFromString(html, 'text/html');
                postTitle = (doc.title || '').replace(/\s*[|\-–—·:]\s*Civitai\s*$/i, '').trim() || ('post_' + p.id);
                media = scrapeMediaFromCards(doc);
            } catch (err) {
                console.warn(`[CivitaiDL] Batch: post ${p.id} fetch failed (${err.message}); falling back to card preview.`);
                fallbackCount++;
                // Fallback: the 450px preview shown on the listing card (single item).
                const img = p.anchor.querySelector('img');
                if (img) {
                    media = [{
                        url: normalizeMediaUrl(img.src),
                        type: 'image',
                        position: 1,
                        originalFilename: decodeURIComponent((img.src.split('/').pop() || '').split('?')[0].replace(/\.[^.]+$/, '')),
                        ext: (img.src.includes('.gif') ? 'gif' : img.src.includes('.webp') ? 'webp' : 'jpg')
                    }];
                }
            }
            if (media.length > 0) {
                payload.push({ postId: p.id.padStart(9, '0'), postTitle: sanitize(postTitle), username, media });
            }
        }

        const totalItems = payload.reduce((n, p) => n + p.media.length, 0);
        if (totalItems === 0) throw new Error('No media found in selected posts.');

        console.info(`[CivitaiDL] Batch ready: ${payload.length} post(s), ${totalItems} item(s)` +
            (fallbackCount ? `, ${fallbackCount} used the low-res preview fallback` : ''));

        const response = await browser.runtime.sendMessage({
            action: 'download_batch',
            data: { username, posts: payload }
        });

        if (response && response.status === 'success') {
            if (btn) btn.innerText = `Downloading ${response.count}`;
        } else {
            throw new Error(response && response.message ? response.message : 'Unknown error');
        }
    } catch (err) {
        console.error('[CivitaiDL] Batch error:', err);
        alert('Batch DL Error: ' + err.message);
        if (btn) btn.innerText = 'Download';
    } finally {
        batchState.busy = false;
        const wrapEl = document.getElementById(BATCH_BTN_ID);
        if (wrapEl) wrapEl.style.opacity = '';
    }
}

// --- DROPDOWN BUTTON INJECTION ---
function buildBatchButton() {
    const wrap = document.createElement('div');
    wrap.id = BATCH_BTN_ID;
    wrap.style.cssText = 'position: relative; display: flex; align-items: stretch; margin-right: 8px; height: 36px; z-index: 100;';

    // Copy the Create button's look so the pair reads as one control group.
    const createBtn = document.querySelector('button[data-activity="create:navbar"]');
    let baseStyle = '';
    if (createBtn) {
        const cs = getComputedStyle(createBtn);
        baseStyle = `background-color:${cs.backgroundColor};color:${cs.color};border-radius:6px 0 0 6px;`;
    }

    const main = document.createElement('button');
    main.type = 'button';
    main.dataset.cpdLabel = 'true'; // progress updates target this, not the wrapper
    main.innerText = 'Download';
    main.disabled = true;
    main.style.cssText = `border:none;padding:0 14px;font-weight:600;font-size:14px;cursor:pointer;height:36px;display:flex;align-items:center;${baseStyle}`;
    main.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        startBatchDownload();
    });

    const caret = document.createElement('button');
    caret.type = 'button';
    caret.setAttribute('aria-label', 'Download options');
    caret.style.cssText = `border:none;padding:0 8px;font-weight:600;font-size:12px;cursor:pointer;height:36px;display:flex;align-items:center;border-radius:0 6px 6px 0;margin-left:-1px;${baseStyle}`;
    caret.innerText = '▾';

    let menu = null;
    const closeMenu = () => { if (menu) { menu.remove(); menu = null; } };

    caret.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (menu) { closeMenu(); return; }
        ensureStyles();
        menu = document.createElement('div');
        menu.className = 'cpd-menu';

        const allItem = document.createElement('button');
        allItem.type = 'button';
        allItem.className = 'cpd-menu-item';
        const refreshCount = () => {
            const n = collectLoadedPosts().length;
            allItem.innerText = `Download all (${n} items)`;
            allItem.disabled = batchState.busy || n === 0;
        };
        refreshCount();
        allItem.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeMenu();
            startBatchDownload();
        });

        const selItem = document.createElement('button');
        selItem.type = 'button';
        selItem.className = 'cpd-menu-item';
        // Label reflects the mode at open time; re-opened menus rebuild it.
        selItem.innerText = batchState.selectMode ? 'Exit select mode' : 'Select';
        selItem.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeMenu();
            applySelectMode(!batchState.selectMode);
        });

        menu.appendChild(allItem);
        menu.appendChild(selItem);
        wrap.appendChild(menu);

        const onDocClick = () => { closeMenu(); document.removeEventListener('click', onDocClick, true); };
        setTimeout(() => document.addEventListener('click', onDocClick, true), 0);
    });

    // Keep the live count + disabled state in sync while the menu is open.
    const counter = setInterval(() => { if (!menu) { clearInterval(counter); return; } refreshCount(); }, 1000);

    wrap.appendChild(main);
    wrap.appendChild(caret);
    return wrap;
}

function ensureBatchButton() {
    if (document.hidden) return;
    if (!isPostListPage()) return;
    ensureStyles();
    const existing = document.getElementById(BATCH_BTN_ID);
    if (existing) {
        // Re-enable main button once posts are loaded.
        const main = existing.querySelector('button[data-cpd-label="true"]');
        if (main && !batchState.busy) main.disabled = collectLoadedPosts().length === 0;
        return;
    }

    // Insert left of the visible Create button's wrapper group.
    const createBtns = Array.from(document.querySelectorAll('button[data-activity="create:navbar"]'));
    const createBtn = createBtns.find((b) => b.offsetParent !== null) || createBtns[0];
    if (!createBtn) return;
    const wrapperDiv = createBtn.parentElement;
    const flexContainer = wrapperDiv ? wrapperDiv.parentElement : null;
    if (!flexContainer) return;
    flexContainer.insertBefore(buildBatchButton(), wrapperDiv);
}

setInterval(ensureBatchButton, 800);
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) ensureBatchButton();
});

// Keep select-mode borders/checkmarks on lazily loaded cards.
const cpdObserver = new MutationObserver(() => {
    if (!batchState.selectMode) return;
    collectLoadedPosts().forEach(({ id, anchor }) => {
        const card = getVisualCard(anchor);
        if (card && !card.classList.contains(SELECT_CLASS)) {
            card.classList.add(SELECT_CLASS);
            if (batchState.selected.has(id)) addCheckmark(card);
        }
    });
});
cpdObserver.observe(document.body, { childList: true, subtree: true });

// --- INJECTION ENGINE ---
function createButton() {
    const btn = document.createElement('button');
    btn.id = BUTTON_ID;
    btn.innerText = 'Download';
    btn.style.cssText = `
        background-color: #228be6;
        color: white;
        border: none;
        padding: 0 16px;
        border-radius: 4px;
        font-weight: 600;
        font-size: 14px;
        cursor: pointer;
        margin-right: 8px;
        height: 36px;
        display: flex;
        align-items: center;
        justify-content: center;
        z-index: 100;
        transition: background-color 0.3s ease; 
    `;
    btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        startDownloadProcess();
    });
    return btn;
}

function ensureButtonExists() {
    if (document.hidden) return;
    if (!window.location.pathname.includes('/posts/')) return;
    // Post-list pages are handled by the batch injector instead.
    if (isPostListPage()) return;
    if (document.getElementById(BUTTON_ID)) return;

    // STRATEGY A: XPath
    const containerPath = '/html/body/div[1]/div/div/div/header/div[2]/div/div[3]/div[1]';
    const containerEl = getElementByXPath(containerPath);
    if (containerEl) {
        if (containerEl.firstChild && containerEl.firstChild.id === BUTTON_ID) return;
        const btn = createButton();
        containerEl.insertBefore(btn, containerEl.firstChild);
        return;
    }

    // STRATEGY B: Anchor
    const createBtn = document.querySelector('button[data-activity="create:navbar"]');
    if (createBtn) {
        const wrapperDiv = createBtn.parentElement; 
        const flexContainer = wrapperDiv ? wrapperDiv.parentElement : null;
        if (flexContainer) {
             const btn = createButton();
             flexContainer.insertBefore(btn, wrapperDiv);
        }
    }
    // STRATEGY C: last resort — any "Create" action button in the header area
    if (!document.getElementById(BUTTON_ID)) {
        const header = document.querySelector('header');
        if (header) {
            const createLikeBtn = Array.from(header.querySelectorAll('button')).find(b =>
                /create/i.test(b.getAttribute('data-activity') || '') || /^create$/i.test((b.textContent || '').trim())
            );
            if (createLikeBtn) {
                const wrapperDiv = createLikeBtn.parentElement;
                const flexContainer = wrapperDiv ? wrapperDiv.parentElement : null;
                if (flexContainer) {
                    const btn = createButton();
                    flexContainer.insertBefore(btn, wrapperDiv);
                }
            }
        }
    }
}

setInterval(ensureButtonExists, 800);
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) ensureButtonExists();
});