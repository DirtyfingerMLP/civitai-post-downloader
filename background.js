// --- OPEN SETTINGS ON ICON CLICK ---
browser.action.onClicked.addListener(() => {
    browser.runtime.openOptionsPage();
});

// Defaults + naming live in shared.js so the options page, the content script and this
// background page can never drift apart. Desktop keeps using CPD_DESKTOP_DEFAULTS.
const DEFAULTS = CPD_DESKTOP_DEFAULTS;

// Defensive: GeckoView never settles downloads.download(), so if an Android page ever
// reaches this path (user-agent detection disagreed with the real platform) we answer
// with a visible error instead of hanging forever like v1.8.0 did.
let isAndroidPlatform = false;
browser.runtime.getPlatformInfo()
    .then((info) => { isAndroidPlatform = !!(info && info.os === 'android'); })
    .catch(() => { isAndroidPlatform = false; });

// TRACKING STATE
const downloadToTabMap = new Map(); 
const tabDownloadSets = new Map();  

// 1. Listen for requests from Content Script
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === "open_settings") {
        browser.runtime.openOptionsPage();
        return;
    }
    if (message.action === "get_settings") {
        // Used by the content script's Android pipeline, which cannot always reach
        // browser.storage from a content script. Never called on desktop.
        const scope = (message.scope === 'android') ? CPD_ANDROID_DEFAULTS : DEFAULTS;
        browser.storage.local.get(Object.keys(scope))
            .then((res) => sendResponse({ status: "success", settings: cpdResolveSettings(res || {}, scope) }))
            .catch((error) => sendResponse({ status: "error", message: error.message }));
        return true;
    }
    if (message.action === "download_media") {
        const tabId = sender.tab.id;
        processDownload(message.data, tabId, sendResponse);
        return true; 
    }
    if (message.action === "download_batch") {
        const tabId = sender.tab.id;
        processBatchDownload(message.data, tabId, sendResponse);
        return true;
    }
});

// --- ABORT SUPPORT ---
// Per-tab cancellation tokens: set when the user aborts, checked by the batch loop
// so it stops issuing new downloads instead of running to completion.
const batchTokens = new Map();

async function abortTabDownloads(tabId) {
    // 1. Stop the queue from issuing further downloads.
    const token = batchTokens.get(tabId);
    if (token) token.cancelled = true;

    // 2. Recall everything already handed to Firefox (partial files are discarded).
    const set = tabDownloadSets.get(tabId);
    let cancelled = 0;
    if (set && set.size > 0) {
        for (const id of Array.from(set)) {
            try {
                await browser.downloads.cancel(id);
                cancelled++;
            } catch (e) {
                console.warn("Abort: could not cancel download " + id, e);
            }
        }
    }

    // 3. Forget this tab's bookkeeping so the gate and progress counters reset.
    if (set) set.clear();
    for (const [downloadId, owner] of Array.from(downloadToTabMap.entries())) {
        if (owner === tabId) downloadToTabMap.delete(downloadId);
    }

    // 4. Tell the page to drop its "Downloading N" state.
    browser.tabs.sendMessage(tabId, { action: "batch_aborted", cancelled }).catch(() => {});

    return { status: "success", cancelled };
}

// Registered as its own listener so aborting stays independent of the batch flow.
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action !== "abort_downloads") return false;
    abortTabDownloads(sender.tab.id)
        .then(sendResponse)
        .catch((error) => {
            console.error("Abort Error:", error);
            sendResponse({ status: "error", message: error.message });
        });
    return true;
});

// 2. Listen for Download Changes (Finish/Fail)
browser.downloads.onChanged.addListener((delta) => {
    if (delta.state && (delta.state.current === 'complete' || delta.state.current === 'interrupted')) {
        handleDownloadFinish(delta.id);
    }
});

function handleDownloadFinish(downloadId) {
    const tabId = downloadToTabMap.get(downloadId);
    if (!tabId) return; 

    downloadToTabMap.delete(downloadId);
    
    if (tabDownloadSets.has(tabId)) {
        const set = tabDownloadSets.get(tabId);
        set.delete(downloadId);

        const remaining = set.size;
        browser.tabs.sendMessage(tabId, {
            action: "progress_update",
            remaining: remaining
        }).catch(() => {
            tabDownloadSets.delete(tabId);
        });

        if (remaining === 0) {
            tabDownloadSets.delete(tabId);
        }
    }
}

async function processDownload(data, tabId, sendResponse) {
    try {
        const result = await handleDownload(data, tabId);
        sendResponse({ status: "success", count: result.count, failed: result.failed });
    } catch (error) {
        console.error("Background Error:", error);
        sendResponse({ status: "error", message: error.message });
    }
}

// --- BATCH DOWNLOADING ---
// Queues several posts behind a concurrency gate so a large batch does not
// flood the downloads shelf. Progress messages reuse the single-post flow,
// since tabDownloadSets accumulates across every post of the batch.
const MAX_CONCURRENT = 25;

async function processBatchDownload(data, tabId, sendResponse) {
    const token = { cancelled: false };
    batchTokens.set(tabId, token);
    try {
        const posts = (data && data.posts) || [];
        if (posts.length === 0) throw new Error("No posts in batch.");

        let totalQueued = 0;
        const allFailed = [];
        for (const post of posts) {
            // Wait until the tab is below the concurrency gate, or until aborted.
            while (await getActiveCount(tabId) >= MAX_CONCURRENT) {
                if (token.cancelled) break;
                await sleep(500);
            }
            if (token.cancelled) break;
            const result = await handleDownload(post, tabId);
            totalQueued += result.count;
            // Tag each failure with its post so the page can name what went wrong.
            for (const f of result.failed) allFailed.push({ postId: post.postId, ...f });
        }

        sendResponse({ status: "success", count: totalQueued, aborted: token.cancelled, failed: allFailed });
    } catch (error) {
        console.error("Background Batch Error:", error);
        sendResponse({ status: "error", message: error.message });
    } finally {
        if (batchTokens.get(tabId) === token) batchTokens.delete(tabId);
    }
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

// Counts downloads still in flight for a tab by watching real download state.
async function getActiveCount(tabId) {
    const set = tabDownloadSets.get(tabId);
    if (!set || set.size === 0) return 0;

    let active = 0;
    for (const id of set) {
        try {
            const items = await browser.downloads.search({ id });
            if (items && items.length > 0) {
                const st = items[0].state;
                if (st !== 'complete' && st !== 'interrupted') active++;
            } else {
                // Gone from history: treat as finished.
                set.delete(id);
                downloadToTabMap.delete(id);
            }
        } catch (e) {
            active++;
        }
    }
    return active;
}

// --- SANITIZATION & GENERATION ---
// safeVar/sanitizeSegment/generatePrefix/applyTags/buildFullPath now live in shared.js so
// the options page can validate against exactly the rules the downloader applies.

// --- MAIN LOOP ---
async function handleDownload(data, tabId) {
    const stored = await browser.storage.local.get(Object.keys(DEFAULTS));
    // cpdResolveSettings keeps a deliberately empty pattern empty (the old "|| DEFAULT"
    // silently resurrected defaults for users who cleared a field on purpose).
    const config = cpdResolveSettings(stored || {}, DEFAULTS);

    if (!tabDownloadSets.has(tabId)) {
        tabDownloadSets.set(tabId, new Set());
    }
    const currentSet = tabDownloadSets.get(tabId);

    let downloadCount = 0;
    const failed = [];

    for (const item of data.media) {
        // One bad filename must never abort the rest of the post: collect and report.
        try {
            const prefix = cpdGeneratePrefix(config.prefixPattern, item.position);
            const fullPath = cpdBuildFullPath(data, item, config, prefix);

            const downloadId = await browser.downloads.download({
                url: item.url,
                filename: fullPath,
                conflictAction: 'uniquify',
                saveAs: false
            });

            if (downloadId) {
                downloadToTabMap.set(downloadId, tabId);
                currentSet.add(downloadId);
                downloadCount++;
            } else {
                failed.push({ position: item.position, message: "Download was not started." });
            }
        } catch (error) {
            console.warn(`[CivitaiDL] Item ${item.position} of post ${data.postId} failed:`, error);
            failed.push({ position: item.position, message: error.message || String(error) });
        }
    }

    return { count: downloadCount, failed };
}