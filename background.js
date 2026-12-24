// --- OPEN SETTINGS ON ICON CLICK ---
browser.action.onClicked.addListener(() => {
    browser.runtime.openOptionsPage();
});

const DEFAULTS = {
    prefixPattern: 'pos_###',
    imgPattern: 'civitai/%username %post-id [pics] %post-title',
    vidPattern: 'civitai/%username %post-id [vids] %post-title',
    filePattern: '%prefix %filename'
};

// TRACKING STATE
const downloadToTabMap = new Map(); 
const tabDownloadSets = new Map();  

// 1. Listen for requests from Content Script
browser.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message.action === "download_media") {
        const tabId = sender.tab.id;
        processDownload(message.data, tabId, sendResponse);
        return true; 
    }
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
        const count = await handleDownload(data, tabId);
        sendResponse({ status: "success", count: count });
    } catch (error) {
        console.error("Background Error:", error);
        sendResponse({ status: "error", message: error.message });
    }
}

// --- SANITIZATION & GENERATION ---
function safeVar(str) {
    if (!str) return "";
    let s = str.replace(/[\r\n\t]/g, ' ');
    s = s.replace(/[\x00-\x1F]/g, '');
    s = s.replace(/[<>:"/\\|?*]/g, '_');
    return s.trim();
}

function sanitizeSegment(str) {
    let s = str.replace(/[<>:"/\\|?*]/g, '');
    s = s.replace(/[\s\.]+$/, '');
    return s.trim();
}

function generatePrefix(pattern, index) {
    if (!pattern) return `pos_${index}`;
    const matches = pattern.match(/#+/);
    if (!matches) return pattern;
    const hashes = matches[0];
    const numberStr = String(index).padStart(hashes.length, '0');
    return pattern.replace(hashes, numberStr);
}

function applyTags(pattern, data, item, prefix) {
    let result = pattern;
    result = result.replace(/%username/g, safeVar(data.username));
    result = result.replace(/%post-id/g, safeVar(data.postId));
    result = result.replace(/%post-title/g, safeVar(data.postTitle));
    result = result.replace(/%tags/g, ''); 
    result = result.replace(/%prefix/g, safeVar(prefix));
    result = result.replace(/%filename/g, safeVar(item.originalFilename));
    return result;
}

function buildFullPath(data, item, settings, prefix) {
    const folderPattern = item.type === 'video' ? settings.vidPattern : settings.imgPattern;
    const filePattern = settings.filePattern;

    const rawPathString = applyTags(folderPattern, data, item, prefix);
    const pathSegments = rawPathString.split('/');
    const cleanPathSegments = pathSegments.map(seg => sanitizeSegment(seg)).filter(seg => seg.length > 0);
    const cleanFolderPath = cleanPathSegments.join('/');

    const rawFilenameString = applyTags(filePattern, data, item, prefix);
    let cleanFilename = sanitizeSegment(rawFilenameString);
    if (!cleanFilename) cleanFilename = `file_${Date.now()}`;
    if (!cleanFilename.toLowerCase().endsWith(`.${item.ext}`)) {
        cleanFilename += `.${item.ext}`;
    }

    return cleanFolderPath ? `${cleanFolderPath}/${cleanFilename}` : cleanFilename;
}

// --- MAIN LOOP ---
async function handleDownload(data, tabId) {
    const settings = await browser.storage.local.get(Object.keys(DEFAULTS));
    
    const config = {
        prefixPattern: settings.prefixPattern || DEFAULTS.prefixPattern,
        imgPattern: settings.imgPattern || DEFAULTS.imgPattern,
        vidPattern: settings.vidPattern || DEFAULTS.vidPattern,
        filePattern: settings.filePattern || DEFAULTS.filePattern
    };

    if (!tabDownloadSets.has(tabId)) {
        tabDownloadSets.set(tabId, new Set());
    }
    const currentSet = tabDownloadSets.get(tabId);

    let downloadCount = 0;

    for (const item of data.media) {
        const prefix = generatePrefix(config.prefixPattern, item.position);
        const fullPath = buildFullPath(data, item, config, prefix);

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
        }
    }
    
    return downloadCount;
}