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
        .cpd-menu-item:hover:not(:disabled) { background: rgba(128,128,128,0.15); }
        .cpd-menu-item:disabled { color: rgba(128,128,128,0.6); cursor: not-allowed; }
        .cpd-menu-sep { height: 1px; margin: 4px 6px; background: rgba(128,128,128,0.35); }
        /* Batch control: --cpd-bg is copied from the site's own Create button. */
        .cpd-batch-main, .cpd-batch-caret {
            border: none; height: 36px; display: flex; align-items: center;
            font-weight: 600; color: #ffffff; background-color: var(--cpd-bg, #228be6);
        }
        .cpd-batch-main { padding: 0 14px; font-size: 14px; border-radius: 6px 0 0 6px; }
        .cpd-batch-caret { padding: 0 8px; font-size: 12px; margin-left: -1px; border-radius: 0 6px 6px 0; cursor: pointer; }
        /* Active = white label + clickable. Inactive = dimmed label + not clickable. */
        .cpd-batch-main[data-cpd-state="on"] { color: #ffffff; cursor: pointer; }
        .cpd-batch-main[data-cpd-state="off"],
        .cpd-batch-main:disabled { color: rgba(255,255,255,0.45); cursor: not-allowed; }
        /* Progress rules come last so they win the tie against :disabled above. */
        .cpd-batch-main[data-cpd-progress="active"] { background-color: #228be6; color: #ffffff; }
        .cpd-batch-main[data-cpd-progress="done"] { background-color: #40c057; color: #ffffff; }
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
    if (message.action === "batch_aborted") {
        resetBatchProgressUi();
        return;
    }
    if (message.action === "progress_update") {
        const btn = getActiveDownloadButton();
        if (!btn) return;

        // The batch button is styled through data attributes, not inline colors.
        if (btn.dataset.cpdLabel === 'true') {
            showBatchProgress(message.remaining);
            return;
        }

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

// =====================================================================
// --- ANDROID FALLBACK (GeckoView has no downloads-API delegate) ---
// =====================================================================
// On Firefox for Android, browser.downloads.download() never settles: GeckoView queues the
// request in WebExtensionController.mPendingDownload and returns because no DownloadDelegate
// is registered (Bugzilla 1538348 / 1793214). search/onChanged/cancel throw "Not implemented"
// too, so progress tracking cannot work there either.
//
// Instead the page downloads the files itself: fetch() -> Blob -> object URL -> <a download>.
// image.civitai.com answers with Access-Control-Allow-Origin: * (verified), so the fetch is
// allowed without extra host_permissions, and because a blob: URL is same-origin the browser
// honours our filename - which a plain cross-origin anchor would not.
//
// What is genuinely lost on Android: subfolders/destination control (the system picks the
// directory) and downloads-API progress. Names, order and prefixes all still work.

const ANDROID_MAX_CONCURRENT = 3;   // blobs live in RAM; keep mobile memory sane
const ANDROID_FETCH_TIMEOUT_MS = 120000;

let androidSettingsCache = null;

// Settings come from storage when a content script can reach it, otherwise from the
// background page (which is woken on demand). Cached for the lifetime of the page.
async function getAndroidSettings() {
    if (androidSettingsCache) return androidSettingsCache;
    const keys = Object.keys(CPD_ANDROID_DEFAULTS);

    try {
        if (typeof browser !== 'undefined' && browser.storage && browser.storage.local) {
            const res = await browser.storage.local.get(keys);
            androidSettingsCache = cpdResolveSettings(res || {}, CPD_ANDROID_DEFAULTS);
            return androidSettingsCache;
        }
    } catch (err) {
        console.warn('[CivitaiDL] Android: content-script storage read failed, asking background.', err);
    }

    const res = await browser.runtime.sendMessage({ action: 'get_settings', scope: 'android' });
    androidSettingsCache = cpdResolveSettings((res && res.settings) || {}, CPD_ANDROID_DEFAULTS);
    return androidSettingsCache;
}

// Fetches one file and hands it to the browser as a named download.
async function androidFetchAndSave(url, filename) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), ANDROID_FETCH_TIMEOUT_MS);
    let blob;
    try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        blob = await res.blob();
    } finally {
        clearTimeout(timer);
    }

    // A blob: URL is same-origin, so the download attribute's filename is respected.
    const objectUrl = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = objectUrl;
    anchor.download = filename;
    anchor.rel = 'noopener';
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();

    // Revoke late enough for the browser to have started reading the blob.
    setTimeout(() => URL.revokeObjectURL(objectUrl), 60000);
}

// Runs a queue with a fixed concurrency cap, reporting progress through onProgress.
async function androidRunQueue(jobs, onProgress) {
    const failed = [];
    let next = 0;
    let done = 0;

    async function worker() {
        while (next < jobs.length) {
            const job = jobs[next++];
            try {
                await androidFetchAndSave(job.url, job.filename);
            } catch (err) {
                console.warn(`[CivitaiDL] Android: item ${job.position} failed:`, err);
                failed.push({ position: job.position, message: err.message || String(err) });
            }
            done++;
            if (onProgress) onProgress(done, jobs.length, failed.length);
        }
    }

    const workers = [];
    for (let i = 0; i < Math.min(ANDROID_MAX_CONCURRENT, jobs.length); i++) workers.push(worker());
    await Promise.all(workers);
    return { count: done - failed.length, failed };
}

// Builds the flat job list for a set of posts using the Android naming rules.
function androidBuildJobs(posts, settings) {
    const jobs = [];
    for (const post of posts) {
        for (const item of post.media) {
            const prefix = cpdGeneratePrefix(settings.androidPrefixPattern, item.position);
            jobs.push({
                url: item.url,
                position: item.position,
                filename: cpdBuildAndroidFilename(post, item, settings, prefix)
            });
        }
    }
    return jobs;
}

// Turns a partial-failure list into something the user can actually see.
function reportAndroidFailures(failed, total, btn) {
    if (!failed || failed.length === 0) return false;
    const sample = failed.slice(0, 3).map((f) => `#${f.position}: ${f.message}`).join('\n');
    const more = failed.length > 3 ? `\n...and ${failed.length - 3} more` : '';
    console.error(`[CivitaiDL] Android: ${failed.length} of ${total} item(s) failed.`, failed);
    alert(`⚠️ Downloaded ${total - failed.length} of ${total} items.\n\n${sample}${more}`);
    if (btn) { btn.innerText = 'Download'; btn.style.backgroundColor = '#228be6'; }
    return true;
}

// Single-post entry point for Android. Mirrors the desktop button states locally because
// no progress events will ever arrive from the downloads API here.
async function androidStartDownload(data, btn) {
    try {
        const settings = await getAndroidSettings();
        const jobs = androidBuildJobs([data], settings);
        if (btn) { btn.innerText = `Downloading ${jobs.length}`; btn.style.backgroundColor = '#228be6'; }

        const result = await androidRunQueue(jobs, (done, total) => {
            if (!btn) return;
            const remaining = total - done;
            if (remaining > 0) {
                btn.innerText = `Downloading ${remaining}`;
                btn.style.backgroundColor = '#228be6';
            } else {
                btn.innerText = 'All Downloaded';
                btn.style.backgroundColor = '#40c057';
                setTimeout(() => {
                    const cur = document.getElementById(BUTTON_ID);
                    if (!cur) return;
                    cur.innerText = 'Download';
                    cur.style.backgroundColor = '#228be6';
                }, 3000);
            }
        });

        reportAndroidFailures(result.failed, jobs.length, btn);
    } catch (err) {
        console.error('[CivitaiDL] Android single-post error:', err);
        alert('❌ Error: ' + (err.message || String(err)));
        if (btn) { btn.innerText = 'Download'; btn.style.backgroundColor = '#228be6'; }
    }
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

// --- PAYLOAD-BASED MEDIA EXTRACTION (primary path) ---
// Civitai ships every post page with its full gallery inside a dehydrated tRPC
// payload, e.g.:
//     152558812,\"generator_import_1797562426857_6.jpg\",\"<uuid>\",1216,832,...
// (quotes are backslash-escaped because the JSON is embedded inside a script tag).
// The document order of those triples equals the on-screen carousel order, so this
// path is both complete and correctly ordered — DOM scraping only ever sees the
// cards that happen to be rendered, which is why galleries came back truncated.
const MEDIA_CDN_BUCKET = 'xG1nkqKTMzGDvpLrqFT7WA'; // verified constant across users/hosts
const PAYLOAD_MEDIA_RE = /(\d{6,9}),\\"([^"\\]+?\.(?:jpe?g|png|webp|gif|mp4|webm))\\",\\"([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\\"/g;
const VIDEO_EXTENSIONS = ['mp4', 'webm'];

// Profile pictures live in the same payload. Their object template references a
// user ("userId"/"profilePicture") and never a post, so scanning backwards to the
// nearest preceding object tells the two apart.
function isProfilePictureObject(html, index) {
    const before = html.slice(Math.max(0, index - 900), index);
    const objStart = before.lastIndexOf('{\\"id\\":');
    if (objStart < 0) return false;
    const template = before.slice(objStart);
    return /userId|profilePicture/.test(template) && !/postId/.test(template);
}

function buildCdnUrl(uuid, filename) {
    // encodeURI escapes spaces but leaves already-encoded names untouched.
    return encodeURI(`https://image.civitai.com/${MEDIA_CDN_BUCKET}/${uuid}/original=true,quality=90,optimized=true/${filename}`);
}

// Returns items shaped exactly like scrapeMediaFromCards() output, so the download
// pipeline (naming patterns, [pics]/[vids] routing) is unchanged.
function extractMediaFromPostHtml(html) {
    if (!html) return [];
    const items = [];
    const seenIds = new Set();
    PAYLOAD_MEDIA_RE.lastIndex = 0;
    let match;
    while ((match = PAYLOAD_MEDIA_RE.exec(html)) !== null) {
        const id = match[1];
        const filename = match[2];
        const uuid = match[3];
        if (seenIds.has(id)) continue; // keep first occurrence => display order
        seenIds.add(id);
        if (isProfilePictureObject(html, match.index)) continue;

        const extMatch = filename.match(/\.([A-Za-z0-9]+)$/);
        const ext = extMatch ? extMatch[1].toLowerCase() : 'jpg';
        items.push({
            url: buildCdnUrl(uuid, filename),
            type: VIDEO_EXTENSIONS.includes(ext) ? 'video' : 'image',
            position: items.length + 1,
            originalFilename: extMatch ? filename.slice(0, filename.lastIndexOf('.')) : filename,
            ext: ext
        });
    }
    return items;
}

// Single-post entry point: payload first (complete + ordered), DOM scrape kept as a
// safety net in case the payload ever stops carrying the gallery.
function collectPostMedia() {
    const fromPayload = extractMediaFromPostHtml(document.documentElement.outerHTML);
    if (fromPayload.length > 0) return fromPayload;
    console.warn('[CivitaiDL] Payload extraction found 0 items; falling back to DOM card scrape.');
    return scrapeMediaFromCards(document);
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

        // --- MEDIA EXTRACTION (payload first, DOM scrape as safety net) ---
        const mediaItems = collectPostMedia();

        if (mediaItems.length === 0) {
            throw new Error("No image cards found. Page structure may have changed.");
        }

        if (mediaItems.length > 0) {
            console.log(`[CivitaiDL] Sending ${mediaItems.length} valid items...`);
            
            // UI FEEDBACK: Initial
            const btn = document.getElementById(BUTTON_ID);
            if (btn) btn.innerText = `...`;

            // Android: download from the page itself (the downloads API never settles there).
            if (cpdIsAndroid()) {
                androidStartDownload({ username, postId, postTitle, media: mediaItems }, btn);
                return;
            }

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
                // Surface it: a silent failure here used to leave the button stuck on "...".
                alert(`❌ Error: ${err && err.message ? err.message : 'Unknown error'}`);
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
    busy: false,           // a batch is being queued
    downloadsActive: false,// downloads are still in flight for this tab
    resetTimer: null       // pending "All Downloaded" -> label reset
};

// Every distinct post id ever rendered on this listing page, in first-seen order.
// The masonry grid recycles cards while scrolling, so a live DOM query undercounts
// (and can even shrink). This registry is append-only: the counter never goes down.
const seenPosts = [];
const seenPostSet = new Set();

function notePostId(id) {
    if (!id || seenPostSet.has(id)) return;
    seenPostSet.add(id);
    seenPosts.push(id);
}

// Safety net only: whatever happens to be in the DOM right now (e.g. SSR markup that
// predates the observer). The primary source is harvestFromRecords() below.
function noteLoadedPosts() {
    collectLoadedPosts().forEach(({ id }) => notePostId(id));
}

const POST_HREF_RE = /^\/posts\/(\d+)/;

// Primary registry source. Sampling the live DOM loses every card the masonry grid
// evicts between two passes - pressing End can drop half the feed that way - so ids are
// taken from the mutation records themselves: anything ever inserted is captured once,
// no matter how fast it is removed again. This path only reads, never writes to the DOM,
// so it cannot feed back into the observer.
function harvestFromRecords(records) {
    for (const rec of records) {
        if (!rec.addedNodes || !rec.addedNodes.length) continue;
        rec.addedNodes.forEach((node) => {
            if (!node.querySelectorAll) return; // text/comment nodes carry no links
            const anchors = [];
            // The inserted node may itself be the anchor (fragment/portal updates).
            if (node.matches && node.matches('a[href^="/posts/"]')) anchors.push(node);
            anchors.push(...node.querySelectorAll('a[href^="/posts/"]'));
            anchors.forEach((a) => {
                // Same filter as collectLoadedPosts(): masonry cards only, no nav links.
                if (!a.closest('[data-masonry-item="true"]')) return;
                const m = (a.getAttribute('href') || '').match(POST_HREF_RE);
                if (m) notePostId(m[1]);
            });
        });
    }
}

// SPA navigation away from the listing must not leak a stale count into the next page.
function resetSeenPosts() {
    if (!seenPosts.length && !batchState.selected.size) return;
    seenPosts.length = 0;
    seenPostSet.clear();
    batchState.selected.clear();
}

// Live anchor for an id, or null when that card has been scrolled out of the DOM.
function findPostAnchor(postId) {
    const a = document.querySelector('a[href^="/posts/' + postId + '"]');
    return (a && a.closest('[data-masonry-item="true"]')) ? a : null;
}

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

// Batch titles come from the fetched HTML's <title>, so a regex beats parsing a
// megabyte-sized document once per post.
function extractTitleFromHtml(html, postId) {
    const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    if (!m) return 'post_' + postId;
    let title = m[1]
        .replace(/\s*[|\-–—·:]\s*Civitai\s*$/i, '')
        .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
        .trim();
    return sanitize(title) || ('post_' + postId);
}

// The visual card = the positioned div wrapping preview + menu + reactions.
function getVisualCard(anchor) {
    const item = anchor.closest('[data-masonry-item="true"]');
    if (!item) return null;
    return item.querySelector('div.relative.overflow-hidden') || anchor.parentElement;
}

// --- SELECT MODE ---
// Toggling the mode off only strips the outlines/checkmarks: the selection itself
// survives, so the button keeps offering "Download (N)" for posts chosen earlier.
function applySelectMode(on) {
    batchState.selectMode = on;
    document.querySelectorAll('.' + SELECT_CLASS).forEach((el) => el.classList.remove(SELECT_CLASS));
    document.querySelectorAll('.' + CHECK_CLASS).forEach((el) => el.remove());
    syncBatchUi();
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
    syncBatchUi();
}, true);

document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && batchState.selectMode) applySelectMode(false);
});

// --- BATCH UI STATE ---
function getBatchMainButton() {
    const wrap = document.getElementById(BATCH_BTN_ID);
    return wrap ? wrap.querySelector('button[data-cpd-label="true"]') : null;
}

// Idempotent DOM writes. Civitai mutates the page constantly, and re-writing an
// unchanged label still emits a MutationObserver record - conditional writes are what
// stop our own UI updates from feeding back into the observer (that loop froze tabs).
function setText(el, txt) { if (el.innerText !== txt) el.innerText = txt; }
function setDisabled(el, val) { if (el.disabled !== val) el.disabled = val; }
function setStateAttr(el, key, val) {
    if (val === undefined) { if (key in el.dataset) delete el.dataset[key]; return; }
    if (el.dataset[key] !== val) el.dataset[key] = val;
}

// Single source of truth for the main button's label, enabled state and look.
// The button is always active when idle: with no selection it offers to enter
// select mode ("Select to download"), with a selection it downloads them.
function syncBatchUi() {
    const main = getBatchMainButton();
    if (!main) return;
    const nSel = batchState.selected.size;
    const inProgress = batchState.busy || !!main.dataset.cpdProgress;

    // While a download runs, the progress text owns the label and the button stays disabled.
    if (!inProgress) {
        setText(main, nSel > 0 ? 'Download (' + nSel + ')' : 'Select to download');
        setStateAttr(main, 'cpdState', 'on');
    }
    setDisabled(main, inProgress);
}

function showBatchProgress(remaining) {
    const main = getBatchMainButton();
    if (!main) return;
    clearTimeout(batchState.resetTimer);

    if (remaining > 0) {
        batchState.downloadsActive = true;
        setStateAttr(main, 'cpdProgress', 'active');
        setText(main, 'Downloading ' + remaining);
    } else {
        batchState.downloadsActive = false;
        setStateAttr(main, 'cpdProgress', 'done');
        setText(main, 'All Downloaded');
        // Hold the green state briefly, then hand the label back to syncBatchUi().
        batchState.resetTimer = setTimeout(() => {
            setStateAttr(main, 'cpdProgress', undefined);
            syncBatchUi();
        }, 3000);
    }
    syncBatchUi();
}

function resetBatchProgressUi() {
    const main = getBatchMainButton();
    if (!main) return;
    clearTimeout(batchState.resetTimer);
    setStateAttr(main, 'cpdProgress', undefined);
    batchState.downloadsActive = false;
    batchState.busy = false;
    syncBatchUi();
}

// "Deselect all": drops the checkmarks but keeps select mode on.
function clearSelection() {
    batchState.selected.clear();
    applySelectMode(batchState.selectMode);
    syncBatchUi();
}

// A successful download consumes the selection, so the mode ends with it: back to a
// plain grey "Download" instead of a stale count for posts that are already saved.
function finishSelectedDownload() {
    batchState.selected.clear();
    applySelectMode(false);
}

// 'selected' -> only checked posts. 'all' -> every distinct post seen on this page,
// including cards the masonry grid has already recycled out of the DOM.
function resolveBatchTargets(mode) {
    const ids = (mode === 'all')
        ? seenPosts.slice()
        : seenPosts.filter((id) => batchState.selected.has(id));

    // Selections that predate the registry still have to be downloadable.
    if (mode !== 'all') {
        batchState.selected.forEach((id) => { if (!seenPostSet.has(id)) ids.push(id); });
    }
    return ids.map((id) => ({ id: id, anchor: findPostAnchor(id) }));
}

async function abortBatchDownloads() {
    // Android has no downloads.cancel() ("Not implemented"), so there is nothing to recall:
    // just drop the local queue state and let the button recover.
    if (cpdIsAndroid()) {
        console.info('[CivitaiDL] Abort (Android): stopping the local queue.');
        resetBatchProgressUi();
        return;
    }
    try {
        const res = await browser.runtime.sendMessage({ action: 'abort_downloads' });
        console.info('[CivitaiDL] Abort:', res);
    } catch (err) {
        console.warn('[CivitaiDL] Abort failed:', err);
    }
}

// --- BATCH START ---
async function startBatchDownload(mode) {
    if (batchState.busy) return;
    const targets = resolveBatchTargets(mode || 'selected');
    if (targets.length === 0) {
        console.warn('[CivitaiDL] Batch: nothing to download (' + (mode || 'selected') + ').');
        syncBatchUi();
        return;
    }

    batchState.busy = true;
    const btnWrap = document.getElementById(BATCH_BTN_ID);
    const btn = getBatchMainButton();
    if (btn) {
        setStateAttr(btn, 'cpdProgress', undefined);
        setText(btn, '...');
        setDisabled(btn, true);
        setStateAttr(btn, 'cpdState', 'off');
    }
    if (btnWrap) btnWrap.style.opacity = '0.7';

    try {
        const username = decodeURIComponent(window.location.pathname.split('/').filter(Boolean)[1] || '') || 'unknown_user';
        const payload = [];
        const failedPosts = [];
        let fallbackCount = 0;
        for (const p of targets) {
            let postTitle = '';
            let media = [];
            try {
                const res = await fetch(`/posts/${p.id}`, { credentials: 'include' });
                if (!res.ok) throw new Error('HTTP ' + res.status);
                const html = await res.text();
                postTitle = extractTitleFromHtml(html, p.id);
                media = extractMediaFromPostHtml(html);
                if (media.length === 0) {
                    // Loud, not silent: an empty result means the payload format moved.
                    console.warn(`[CivitaiDL] Batch: post ${p.id} yielded 0 items; HTML head was ` + html.slice(0, 300));
                    failedPosts.push(p.id);
                }
            } catch (err) {
                console.warn(`[CivitaiDL] Batch: post ${p.id} fetch failed (${err.message}); falling back to card preview.`);
                fallbackCount++;
                // Fallback: the 450px preview shown on the listing card (single item).
                // That card may have been recycled out of the DOM since it was seen.
                const anchorEl = p.anchor || findPostAnchor(p.id);
                const img = anchorEl ? anchorEl.querySelector('img') : null;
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
        if (totalItems === 0) {
            throw new Error(`No media found in ${targets.length} post(s).` +
                (failedPosts.length ? ` Empty posts: ${failedPosts.join(', ')}` : ''));
        }

        console.info(`[CivitaiDL] Batch ready: ${payload.length} post(s), ${totalItems} item(s)` +
            (fallbackCount ? `, ${fallbackCount} used the low-res preview fallback` : '') +
            (failedPosts.length ? `, ${failedPosts.length} yielded 0 items` : ''));

        // Android: run the queue here. The background gate counts in-flight downloads via
        // downloads.search(), which throws "Not implemented" on GeckoView - that would make
        // getActiveCount() treat every item as active and stall the batch at MAX_CONCURRENT.
        if (cpdIsAndroid()) {
            const settings = await getAndroidSettings();
            const jobs = androidBuildJobs(payload, settings);

            let shown = false;
            const result = await androidRunQueue(jobs, (done, total) => {
                // Reuse the batch button's progress styling; it is driven locally here.
                if (!shown && done > 0) { shown = true; showBatchProgress(total); }
                showBatchProgress(total - done);
            });

            if ((mode || 'selected') === 'selected') finishSelectedDownload();
            const hadFailures = reportAndroidFailures(result.failed, jobs.length, null);
            if (!hadFailures) showBatchProgress(0); // green "All Downloaded", then auto-reset
            else resetBatchProgressUi();

            batchState.busy = false;
            const wrapEl = document.getElementById(BATCH_BTN_ID);
            if (wrapEl) wrapEl.style.opacity = '';
            syncBatchUi();
            return;
        }

        const response = await browser.runtime.sendMessage({
            action: 'download_batch',
            data: { username, posts: payload }
        });

        if (response && response.status === 'success') {
            // Only the "selected" action is consumed by clicking Download;
            // "Download all" deliberately leaves the selection alone.
            if ((mode || 'selected') === 'selected') finishSelectedDownload();
            // An abort can land while this call was still building the queue; in that
            // case no further progress messages will arrive, so don't re-arm the label.
            if (response.aborted) resetBatchProgressUi();
            else showBatchProgress(response.count);

            // Per-item failures no longer abort the batch, so they have to be reported.
            const failed = response.failed || [];
            if (failed.length > 0) {
                const sample = failed.slice(0, 3)
                    .map((f) => `post ${f.postId} item #${f.position}: ${f.message}`).join('\n');
                const more = failed.length > 3 ? `\n...and ${failed.length - 3} more` : '';
                console.error(`[CivitaiDL] Batch: ${failed.length} of ${response.count + failed.length} item(s) failed.`, failed);
                alert(`⚠️ Downloaded ${response.count} items, ${failed.length} failed.\n\n${sample}${more}`);
            }
        } else {
            throw new Error(response && response.message ? response.message : 'Unknown error');
        }
    } catch (err) {
        console.error('[CivitaiDL] Batch error:', err);
        alert('Batch DL Error: ' + err.message);
        resetBatchProgressUi();
    } finally {
        batchState.busy = false;
        const wrapEl = document.getElementById(BATCH_BTN_ID);
        if (wrapEl) wrapEl.style.opacity = '';
        syncBatchUi();
    }
}

// --- DROPDOWN BUTTON INJECTION ---
function buildBatchButton() {
    const wrap = document.createElement('div');
    wrap.id = BATCH_BTN_ID;
    wrap.style.cssText = 'position: relative; display: flex; align-items: stretch; margin-right: 8px; height: 36px; z-index: 100;';

    // Copy the Create button's background so the pair reads as one control group.
    const createBtn = document.querySelector('button[data-activity="create:navbar"]');
    if (createBtn) {
        wrap.style.setProperty('--cpd-bg', getComputedStyle(createBtn).backgroundColor);
    }

    const main = document.createElement('button');
    main.type = 'button';
    main.className = 'cpd-batch-main';
    main.dataset.cpdLabel = 'true'; // progress updates target this, not the wrapper
    main.dataset.cpdState = 'on';   // always active when idle (syncBatchUi keeps it true)
    main.innerText = 'Select to download';
    main.disabled = false;
    main.title = 'Choose posts, then download them';
    main.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // No selection yet: the button is a shortcut into select mode.
        if (batchState.selected.size === 0) applySelectMode(true);
        else startBatchDownload('selected');
    });

    const caret = document.createElement('button');
    caret.type = 'button';
    caret.className = 'cpd-batch-caret';
    caret.setAttribute('aria-label', 'Download options');
    caret.innerText = '▾';

    let menu = null;
    // Assigned when the menu is built. It must live in THIS scope: a const declared
    // inside the caret's click closure is invisible to the ticker below (ReferenceError).
    let refreshMenu = null;
    const closeMenu = () => { if (menu) { menu.remove(); menu = null; } };

    caret.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (menu) { closeMenu(); return; }
        ensureStyles();
        menu = document.createElement('div');
        menu.className = 'cpd-menu';

        const makeItem = (label) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.className = 'cpd-menu-item';
            b.innerText = label;
            return b;
        };

        // Downloads every distinct post seen on this page, including cards the grid
        // has recycled away. The current selection is deliberately left untouched.
        const allItem = makeItem('Download all');
        allItem.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeMenu();
            startBatchDownload('all');
        });

        // Selects every post seen on this page - same scope as "Download all", so both
        // counts always agree. A live DOM snapshot would sit at the masonry window size
        // (~50 cards) no matter how far the user scrolls, because the grid recycles
        // cards out of the DOM. Evicted picks stay downloadable: startBatchDownload
        // fetches each post by id and only needs an anchor for the low-res fallback.
        const selectAllItem = makeItem('Select all');
        selectAllItem.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeMenu();
            seenPosts.forEach((id) => batchState.selected.add(id));
            applySelectMode(batchState.selectMode); // refresh checkmarks; syncs the button either way
        });

        const deselectItem = makeItem('Deselect all');
        deselectItem.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeMenu();
            clearSelection();
        });

        const sep = document.createElement('div');
        sep.className = 'cpd-menu-sep';

        // Redundant with the main button's "Select to download" state on purpose:
        // it is also the only way back into select mode while keeping a selection.
        const selItem = makeItem(batchState.selectMode ? 'Exit select mode' : 'Select mode');
        selItem.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeMenu();
            applySelectMode(!batchState.selectMode);
            syncBatchUi();
        });

        // Cancels the pending queue AND the downloads already handed to Firefox.
        const abortItem = makeItem('Abort downloads');
        abortItem.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeMenu();
            abortBatchDownloads();
        });

        const sep2 = document.createElement('div');
        sep2.className = 'cpd-menu-sep';

        const settingsItem = makeItem('Settings');
        settingsItem.addEventListener('click', (ev) => {
            ev.stopPropagation();
            closeMenu();
            browser.runtime.sendMessage({ action: 'open_settings' });
        });

        // Recomputed while the menu is open, so a stale count can never be clicked.
        // Writes are conditional: an unchanged label must not emit DOM mutations.
        refreshMenu = () => {
            const n = seenPosts.length;
            setText(allItem, 'Download all (' + n + ' posts)');
            setDisabled(allItem, batchState.busy || n === 0);

            // Same registry count as "Download all" - see selectAllItem's comment.
            setText(selectAllItem, 'Select all (' + n + ' posts)');
            setDisabled(selectAllItem, batchState.busy || n === 0);

            setText(selItem, batchState.selectMode ? 'Exit select mode' : 'Select mode');

            setDisabled(deselectItem, batchState.selected.size === 0);
            setDisabled(abortItem, !batchState.downloadsActive && !batchState.busy);
        };
        refreshMenu();

        menu.appendChild(allItem);
        menu.appendChild(selectAllItem);
        menu.appendChild(deselectItem);
        menu.appendChild(sep);
        menu.appendChild(selItem);
        menu.appendChild(abortItem);
        menu.appendChild(sep2);
        menu.appendChild(settingsItem);
        wrap.appendChild(menu);

        const onDocClick = () => { closeMenu(); document.removeEventListener('click', onDocClick, true); };
        setTimeout(() => document.addEventListener('click', onDocClick, true), 0);
    });

    // Keep the live count + disabled state in sync while the menu is open. The old
    // version cancelled itself on its first tick (the menu is never open yet then),
    // so counts froze at whatever they were when the menu was last opened.
    setInterval(() => { if (menu && refreshMenu) refreshMenu(); }, 500);

    wrap.appendChild(main);
    wrap.appendChild(caret);
    return wrap;
}

// Wrapper so one bad pass can never stop the 800 ms retry loop (or injection) for good.
function ensureBatchButton() {
    try {
        injectBatchButton();
    } catch (err) {
        console.warn('[CivitaiDL] batch button injection failed:', err);
    }
}

function injectBatchButton() {
    if (document.hidden) return;
    // Leaving the listing via SPA navigation must not leak a stale count/selection.
    if (!isPostListPage()) { resetSeenPosts(); return; }
    ensureStyles();
    startCpdObserver(); // retry: the observer only starts once document.body exists
    const existing = document.getElementById(BATCH_BTN_ID);
    if (existing) {
        noteLoadedPosts();
        syncBatchUi();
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
    noteLoadedPosts();
    syncBatchUi();
}

setInterval(ensureBatchButton, 800);
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) ensureBatchButton();
});

// --- OBSERVED DOM WORK (coalesced) ---
// Civitai's feed mutates constantly while scrolling. Scanning the whole grid on every
// MutationObserver record pegged the CPU until Firefox flagged the extension, so all
// observer work is collapsed into at most one pass per CPD_SCAN_MS - and that pass only
// writes to the DOM when something actually changed (see setText/setDisabled), so it can
// never trigger itself.
const CPD_SCAN_MS = 400;
let cpdScanTimer = null;

function runObservedScan() {
    try {
        if (!isPostListPage()) return;
        noteLoadedPosts(); // keeps the registry (and the "Download all" count) current
        if (!batchState.selectMode) return;
        collectLoadedPosts().forEach(({ id, anchor }) => {
            const card = getVisualCard(anchor);
            if (card && !card.classList.contains(SELECT_CLASS)) {
                card.classList.add(SELECT_CLASS);
                if (batchState.selected.has(id)) addCheckmark(card);
            }
        });
    } catch (err) {
        // A bad pass must never take the observer (or injection) down with it.
        console.warn('[CivitaiDL] scan failed:', err);
    } finally {
        cpdScanTimer = null;
    }
}

function scheduleObservedScan() {
    if (cpdScanTimer) return; // a pass is already pending: coalesce this burst
    cpdScanTimer = setTimeout(runObservedScan, CPD_SCAN_MS);
}

// Observer entry point. Harvesting runs on every batch (it is cheap and lossless),
// while the border/registry sweep stays coalesced so scrolling can't peg the CPU.
function onDomMutations(records) {
    try {
        harvestFromRecords(records);
    } catch (err) {
        console.warn('[CivitaiDL] harvest failed:', err);
    }
    scheduleObservedScan();
}

// Started lazily and retried from the injection loop below. It used to be a bare
// top-level statement sitting BEFORE the button-injection timers, so anything thrown
// here (e.g. document.body not ready) would silently kill every button on the page.
let cpdObserverStarted = false;
function startCpdObserver() {
    if (cpdObserverStarted || !document.body) return;
    try {
        const obs = new MutationObserver(onDomMutations);
        obs.observe(document.body, { childList: true, subtree: true });
        cpdObserverStarted = true;
    } catch (err) {
        console.warn('[CivitaiDL] observer start failed:', err);
    }
}
startCpdObserver();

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

// Startup marker: makes "is the content script even running on this page?" answerable
// from the console instead of guesswork. Absent line => extension not injecting here.
try {
    console.info('[CivitaiDL] content script loaded (v' + browser.runtime.getManifest().version + ')');
} catch (_) { /* manifest lookup unavailable - ignore */ }