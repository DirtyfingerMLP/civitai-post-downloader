// Dev-only tests for shared.js (naming, sanitization, settings resolution). Not part of
// the extension. Run with: node test-shared.js
const fs = require('fs');
const Module = require('module');

let failures = 0;
function check(name, cond, extra) {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? ' -> ' + extra : ''}`);
    if (!cond) failures++;
}

// Load shared.js the same way the extension does (classic script, no browser.* at load).
const src = fs.readFileSync('shared.js', 'utf8') +
    '\nmodule.exports = { CPD_DESKTOP_DEFAULTS, CPD_ANDROID_DEFAULTS, CPD_ILLEGAL_CHARS,' +
    ' cpdIllegalCharsIn, cpdSafeVar, cpdSanitizeSegment, cpdApplyTags, cpdGeneratePrefix,' +
    ' cpdBuildFullPath, cpdBuildAndroidFilename, cpdTruncateName, cpdResolveSettings, CPD_MAX_NAME_LEN,' +
    ' cpdIsAndroid };';
const m = new Module('shared-test', null);
m._compile(src, 'shared.js');
const S = m.exports;

// --- desktop naming must be byte-identical to the v1.8.0 implementation ---
// Re-implements the OLD background.js functions verbatim as a reference oracle.
function oldSafeVar(str) {
    if (!str) return "";
    let s = str.replace(/[\r\n\t]/g, ' ');
    s = s.replace(/[\x00-\x1F]/g, '');
    s = s.replace(/[<>:"/\\|?*]/g, '_');
    return s.trim();
}
function oldSanitizeSegment(str) {
    let s = str.replace(/[<>:"/\\|?*]/g, '');
    s = s.replace(/[\s\.]+$/, '');
    return s.trim();
}
function oldApplyTags(pattern, data, item, prefix) {
    let r = pattern;
    r = r.replace(/%username/g, oldSafeVar(data.username));
    r = r.replace(/%post-id/g, oldSafeVar(data.postId));
    r = r.replace(/%post-title/g, oldSafeVar(data.postTitle));
    r = r.replace(/%tags/g, '');
    r = r.replace(/%prefix/g, oldSafeVar(prefix));
    r = r.replace(/%filename/g, oldSafeVar(item.originalFilename));
    return r;
}
function oldBuildFullPath(data, item, settings, prefix) {
    const folderPattern = item.type === 'video' ? settings.vidPattern : settings.imgPattern;
    const raw = oldApplyTags(folderPattern, data, item, prefix);
    const cleanFolder = raw.split('/').map(oldSanitizeSegment).filter((s) => s.length > 0).join('/');
    let name = oldSanitizeSegment(oldApplyTags(settings.filePattern, data, item, prefix));
    if (!name) name = 'file_X';
    if (!name.toLowerCase().endsWith('.' + item.ext)) name += '.' + item.ext;
    return cleanFolder ? `${cleanFolder}/${name}` : name;
}

const CASES = [
    { username: 'MasterDarhil', postId: '012345678', postTitle: 'The Bar Tab: Part 1', originalFilename: 'img_01', ext: 'jpg' },
    { username: 'user with spaces', postId: '000000001', postTitle: 'A/B: test <title> "quoted"', originalFilename: 'we?ird|name', ext: 'png' },
    { username: '', postId: '000000002', postTitle: '   ', originalFilename: 'trailing...   ', ext: 'mp4' },
    { username: 'emoji\u200Duser', postId: '000000003', postTitle: 'Tab\u00A0title', originalFilename: 'x', ext: 'webm' }
];

let identical = true;
for (const c of CASES) {
    for (const type of ['image', 'video']) {
        const item = { type, ext: c.ext, originalFilename: c.originalFilename };
        const data = { username: c.username, postId: c.postId, postTitle: c.postTitle };
        const oldPath = oldBuildFullPath(data, item, S.CPD_DESKTOP_DEFAULTS, 'pos_001');
        const newPath = S.cpdBuildFullPath(data, item, S.CPD_DESKTOP_DEFAULTS, 'pos_001');
        if (oldPath !== newPath) {
            identical = false;
            console.log(`      differs: old="${oldPath}" new="${newPath}"`);
        }
    }
}
check('desktop paths are byte-identical to v1.8.0 across sample posts', identical);

// Empty folder patterns stay empty (the "|| DEFAULT" bug is gone).
const flat = S.cpdBuildFullPath(
    { username: 'u', postId: '1', postTitle: 't' },
    { type: 'image', ext: 'jpg', originalFilename: 'f' },
    { ...S.CPD_DESKTOP_DEFAULTS, imgPattern: '', vidPattern: '' },
    'pos_001');
check('empty folder pattern yields a bare filename', flat === 'pos_001 f.jpg', flat);

// --- Android naming ---
const androidItem = { type: 'image', ext: 'jpg', originalFilename: 'my_image' };
const androidData = { username: 'MasterDarhil', postId: '012345678', postTitle: 'Cool Post' };
const androidName = S.cpdBuildAndroidFilename(androidData, androidItem, S.CPD_ANDROID_DEFAULTS, 'pos_001');
check('android default pattern builds the agreed order',
    androidName === 'MasterDarhil 012345678 pos_001 Cool Post my_image.jpg', androidName);

// Android's illegal set is Gecko's ANDROID list; none may survive in a filename.
const nasty = S.cpdBuildAndroidFilename(
    { username: 'a/b', postId: '1', postTitle: 'x:y*z?w"v<>|;,+=[]%t' },
    { type: 'image', ext: 'png', originalFilename: 'n' },
    S.CPD_ANDROID_DEFAULTS, 'pos_002');
check('android filename keeps no illegal character',
    !/[\/:*?"<>|;,+=[\]%]/.test(nasty), nasty);

// Emoji joiner (Cf) and exotic spaces must not survive either.
const emojiName = S.cpdBuildAndroidFilename(
    { username: 'u\u200Dser', postId: '1', postTitle: 'a\u00A0b\u2009c' },
    { type: 'image', ext: 'jpg', originalFilename: 'f' },
    S.CPD_ANDROID_DEFAULTS, 'pos_003');
check('android filename strips format chars and normalizes exotic spaces',
    !/[\u200B-\u200F\u00A0\u2009]/.test(emojiName), JSON.stringify(emojiName));

// Truncation keeps the extension.
const longName = S.cpdBuildAndroidFilename(
    { username: 'u', postId: '1', postTitle: 'L'.repeat(400) },
    { type: 'image', ext: 'jpeg', originalFilename: 'f' },
    S.CPD_ANDROID_DEFAULTS, 'pos_004');
check('long android names are truncated with the extension intact',
    longName.length <= S.CPD_MAX_NAME_LEN && longName.endsWith('.jpeg'),
    `len=${longName.length} tail=${longName.slice(-6)}`);

// --- settings resolution (persistence fix) ---
const resolved = S.cpdResolveSettings({ imgPattern: '' }, S.CPD_DESKTOP_DEFAULTS);
check('a stored empty string is kept, not replaced by the default', resolved.imgPattern === '');
check('a missing key still falls back to its default',
    resolved.filePattern === S.CPD_DESKTOP_DEFAULTS.filePattern);

// --- validation helper used by the options page ---
check('illegal chars are reported for android filenames',
    S.cpdIllegalCharsIn('a[b]c,d', 'android').join('') === '[],');
check('"[" is legal on desktop but not on android',
    S.cpdIllegalCharsIn('[pics]', 'desktopFolder').length === 0 &&
    S.cpdIllegalCharsIn('[pics]', 'android').length > 0);
check('"/" is the desktop folder separator, so it is legal there',
    S.cpdIllegalCharsIn('a/b', 'desktopFolder').length === 0);

// --- prefix generation (unchanged behaviour) ---
check('prefix pads to the number of hashes', S.cpdGeneratePrefix('pos_###', 7) === 'pos_007');
check('prefix without hashes is returned as-is', S.cpdGeneratePrefix('pre', 7) === 'pre');

// --- platform detection ---
// cpdIsAndroid reads navigator.userAgent, which node exposes as a getter-only global, so
// the UA has to be injected with defineProperty rather than plain assignment.
function withUserAgent(ua, fn) {
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: ua }, configurable: true, writable: true });
    try { return fn(); } finally { delete globalThis.navigator; }
}
check('detects Fenix (Android UA)', withUserAgent(
    'Mozilla/5.0 (Android 13; Mobile) Gecko/140.0 Firefox/140.0', () => S.cpdIsAndroid()) === true);
check('does not detect desktop Windows', withUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0', () => S.cpdIsAndroid()) === false);
check('does not detect desktop Linux/macOS', withUserAgent(
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0', () => S.cpdIsAndroid()) === false);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);