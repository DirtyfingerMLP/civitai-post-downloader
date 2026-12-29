// Shared naming + defaults for background.js, content.js and options.js.
// Loaded as a classic script BEFORE the others (see manifest.json / options.html), so
// every top-level declaration here is visible to all three contexts. Deliberately free
// of any browser.* call at load time: that keeps it unit-testable under node.
//
// Why two naming pipelines? GeckoView has no downloads-API delegate, so a
// downloads.download() promise never settles there (GeckoView WebExtensionController.java:
// "if (delegate == null) { mPendingDownload.add(...); return; }"). Android therefore
// downloads through the page itself (fetch -> blob -> <a download>) and needs its own,
// folder-free settings set. Desktop keeps using the downloads API unchanged.

const CPD_DESKTOP_DEFAULTS = {
    prefixPattern: 'pos_###',
    imgPattern: 'civitai/%username %post-id [pics] %post-title',
    vidPattern: 'civitai/%username %post-id [vids] %post-title',
    filePattern: '%prefix %filename'
};

// Android has no subfolders (the system picks the directory), so only two knobs exist.
const CPD_ANDROID_DEFAULTS = {
    androidPrefixPattern: 'pos_###',
    androidFilePattern: '%username %post-id %prefix %post-title %filename'
};

// Gecko's own rules, from xpcom/base/nsCRTGlue.h (OS_FILE_ILLEGAL_CHARACTERS):
//   #if defined(ANDROID) -> "/:*?\"<>|;,+=[]"   else -> "/:*?\"<>|"
// '/' stays legal inside a desktop *folder* pattern because it is the separator we use.
const CPD_ILLEGAL_CHARS = {
    android: '/:*?"<>|;,+=[]%',
    desktopFile: '<>:"/\\|?*',
    desktopFolder: '<>:"\\|?*'
};

// Characters Gecko's DownloadPaths.sanitize() also rejects beyond the list above.
const CPD_CONTROL_RE = /[\u0000-\u001F\u007F-\u009F]/g;
const CPD_FORMAT_RE = /\p{Cf}/gu;          // e.g. U+200D ZERO WIDTH JOINER (emoji), U+200B
const CPD_LINESEP_RE = /[\u2028\u2029]/gu;
const CPD_EXOTIC_SPACE_RE = /[\u00A0\u1680\u2000-\u200A\u202F\u205F\u3000\uFEFF]/g;

// Returns the distinct illegal characters found in value, for inline settings errors.
function cpdIllegalCharsIn(value, scope) {
    const bad = CPD_ILLEGAL_CHARS[scope] || '';
    const found = [];
    for (const ch of String(value == null ? '' : value)) {
        if (bad.indexOf(ch) !== -1 && found.indexOf(ch) === -1) found.push(ch);
    }
    return found;
}

// Android additionally collapses control/format/line-separator characters and exotic
// spaces, because Civitai titles carry emoji joiners and non-breaking spaces that would
// otherwise end up in the filename. Desktop behaviour is left exactly as it was.
function cpdAndroidNormalize(str) {
    let s = String(str == null ? '' : str);
    s = s.replace(CPD_CONTROL_RE, '');
    s = s.replace(CPD_FORMAT_RE, '');
    s = s.replace(CPD_LINESEP_RE, ' ');
    s = s.replace(CPD_EXOTIC_SPACE_RE, ' ');
    return s;
}

// Replaces (or removes) illegal characters. Desktop's safeVar() swapped them for '_',
// which is why the replacement character is a parameter rather than hard-coded.
function cpdTransformIllegal(str, scope, replacement) {
    const bad = CPD_ILLEGAL_CHARS[scope];
    let out = '';
    for (const ch of String(str == null ? '' : str)) {
        out += (bad.indexOf(ch) !== -1) ? replacement : ch;
    }
    return out;
}

// Equivalent of background.js safeVar(): sanitizes a single tag value.
function cpdSafeVar(str, android) {
    if (!str) return '';
    let s = String(str).replace(/[\r\n\t]/g, ' ');
    if (android) {
        s = cpdAndroidNormalize(s);
        // Android rejects the whole character, so drop it instead of substituting '_'.
        return cpdTransformIllegal(s.trim(), 'android', '');
    }
    s = s.replace(/[\x00-\u001F]/g, '');
    s = s.replace(/[<>:"/\\|?*]/g, '_');
    return s.trim();
}

// Equivalent of background.js sanitizeSegment(): sanitizes one path component / filename.
function cpdSanitizeSegment(str, android) {
    let s = String(str == null ? '' : str);
    if (android) {
        s = cpdAndroidNormalize(s);
        s = cpdTransformIllegal(s, 'android', '');
        // Gecko rejects components that start or end with a space or a dot.
        return s.replace(/^[\s.]+/, '').replace(/[\s.]+$/, '').trim();
    }
    s = s.replace(/[<>:"/\\|?*]/g, '');
    s = s.replace(/[\s.]+$/, '');
    return s.trim();
}

// Substitutes every %tag in one pass, so a title containing "%prefix" cannot be
// substituted twice (the old sequential .replace() chain could).
const CPD_TAG_RE = /%(username|post-id|post-title|tags|prefix|filename)/g;

function cpdApplyTags(pattern, data, item, prefix, android) {
    return String(pattern == null ? '' : pattern).replace(CPD_TAG_RE, (match, tag) => {
        switch (tag) {
            case 'username': return cpdSafeVar(data.username, android);
            case 'post-id': return cpdSafeVar(data.postId, android);
            case 'post-title': return cpdSafeVar(data.postTitle, android);
            case 'prefix': return cpdSafeVar(prefix, android);
            case 'filename': return cpdSafeVar(item.originalFilename, android);
            default: return ''; // %tags is unsupported; kept so it never leaks into a name
        }
    });
}

function cpdGeneratePrefix(pattern, index) {
    if (!pattern) return `pos_${index}`;
    const matches = pattern.match(/#+/);
    if (!matches) return pattern;
    const hashes = matches[0];
    const numberStr = String(index).padStart(hashes.length, '0');
    return pattern.replace(hashes, numberStr);
}

// Desktop: folder path + filename, exactly as v1.8.0 produced it.
function cpdBuildFullPath(data, item, settings, prefix) {
    const folderPattern = item.type === 'video' ? settings.vidPattern : settings.imgPattern;
    const rawPathString = cpdApplyTags(folderPattern, data, item, prefix, false);
    const cleanFolderPath = rawPathString
        .split('/')
        .map((seg) => cpdSanitizeSegment(seg, false))
        .filter((seg) => seg.length > 0)
        .join('/');

    let cleanFilename = cpdSanitizeSegment(cpdApplyTags(settings.filePattern, data, item, prefix, false), false);
    if (!cleanFilename) cleanFilename = `file_${Date.now()}`;
    if (!cleanFilename.toLowerCase().endsWith(`.${item.ext}`)) {
        cleanFilename += `.${item.ext}`;
    }
    return cleanFolderPath ? `${cleanFolderPath}/${cleanFilename}` : cleanFilename;
}

// Android: one flat filename. No '/' may survive, and very long names are truncated so
// they fit the storage layer's limits (the extension is always preserved).
const CPD_MAX_NAME_LEN = 180;

function cpdTruncateName(name, max) {
    if (!name || name.length <= max) return name;
    const dot = name.lastIndexOf('.');
    const ext = (dot > 0 && name.length - dot <= 12) ? name.slice(dot) : '';
    return name.slice(0, Math.max(1, max - ext.length)) + ext;
}

function cpdBuildAndroidFilename(data, item, settings, prefix) {
    let name = cpdSanitizeSegment(cpdApplyTags(settings.androidFilePattern, data, item, prefix, true), true);
    if (!name) name = `file_${Date.now()}`;
    const ext = String(item.ext || '').toLowerCase();
    if (ext && !name.toLowerCase().endsWith(`.${ext}`)) {
        name += `.${ext}`;
    }
    return cpdTruncateName(name, CPD_MAX_NAME_LEN);
}

// Reads stored values without the old "|| DEFAULT" trap: an empty string is a deliberate
// choice (e.g. no folder), while a missing/undefined key still falls back to the default.
function cpdResolveSettings(stored, defaults) {
    const out = {};
    for (const key of Object.keys(defaults)) {
        out[key] = (typeof stored[key] === 'string') ? stored[key] : defaults[key];
    }
    return out;
}

// Platform detection. navigator.userAgent is the only signal usable inside a content
// script without depending on runtime.getPlatformInfo() being whitelisted there, and
// Fenix always reports "Android". options.js upgrades this with the real API when it can.
function cpdIsAndroid() {
    if (typeof navigator === 'undefined' || !navigator) return false;
    const ua = String(navigator.userAgent || '');
    // Android phones/tablets, including Fenix's own UA and Chrome-on-Android fallbacks.
    return /android/i.test(ua);
}

async function cpdDetectAndroid() {
    try {
        if (typeof browser !== 'undefined' && browser.runtime && browser.runtime.getPlatformInfo) {
            const info = await browser.runtime.getPlatformInfo();
            if (info && info.os) return info.os === 'android';
        }
    } catch (err) {
        console.warn('[CivitaiDL] getPlatformInfo failed; falling back to userAgent.', err);
    }
    return cpdIsAndroid();
}