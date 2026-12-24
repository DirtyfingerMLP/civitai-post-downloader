// --- CONFIGURATION ---
const BUTTON_ID = 'civitai-dl-btn-custom';

// --- HELPERS ---
function sanitize(str) {
    return str ? str.replace(/[<>:"/\\|?*]/g, '').trim() : '';
}

function getElementByXPath(path, contextNode = document) {
    const res = document.evaluate(path, contextNode, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null);
    return res.singleNodeValue;
}

// --- LISTENER FOR PROGRESS UPDATES ---
browser.runtime.onMessage.addListener((message) => {
    if (message.action === "progress_update") {
        const btn = document.getElementById(BUTTON_ID);
        if (btn) {
            if (message.remaining > 0) {
                btn.innerText = `Downloading ${message.remaining}`;
                btn.style.backgroundColor = '#228be6'; // Blue
            } else {
                btn.innerText = "All Downloaded";
                btn.style.backgroundColor = '#40c057'; // Green
                
                // Reset after 3 seconds
                setTimeout(() => {
                    btn.innerText = "Download";
                    btn.style.backgroundColor = '#228be6'; // Back to Blue
                }, 3000);
            }
        }
    }
});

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

        // --- GLOBAL CARD SCANNER ---
        const candidateCards = document.querySelectorAll('main div.mantine-Paper-root');
        
        if (candidateCards.length === 0) {
            throw new Error("No image cards found. Page structure may have changed.");
        }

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
                    let rawUrl = imgEl.src;
                    
                    // --- HIGH QUALITY REPLACEMENT ---
                    if (rawUrl.includes('/width=')) {
                        url = rawUrl.replace(/\/width=\d+[^/]*\//, '/original=true,quality=90,optimized=true/');
                    } else {
                        url = rawUrl; 
                    }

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