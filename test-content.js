// Dev-only harness: runs content.js against a real DOM dump to verify the
// batch/select-mode logic. Not part of the extension (see manifest.json).
const fs = require('fs');
const { JSDOM } = require('jsdom');

const DUMP = process.argv[2] || 'c:/Downloads/MasterDarhil Civitai post filled.txt';
if (!fs.existsSync(DUMP)) {
    console.log('SKIP  DOM dump not found at ' + DUMP);
    console.log('      (dev-only harness; save a posts-list page as HTML and pass its path)');
    process.exit(0);
}
const html = fs.readFileSync(DUMP, 'utf8');

const dom = new JSDOM(html, { url: 'https://civitai.red/user/MasterDarhil/posts' });
const { window } = dom;

// Minimal browser.* shim so content.js can load outside the extension.
window.browser = {
    runtime: { onMessage: { addListener() {} }, sendMessage: async () => ({ status: 'success', count: 0 }) }
};
global.window = window;
global.document = window.document;
global.browser = window.browser;
// jsdom provides these on the window, not as node globals.
for (const k of ['MutationObserver', 'NodeFilter', 'DOMParser', 'getComputedStyle', 'Node']) {
    if (window[k] && global[k] === undefined) global[k] = window[k];
}

// Load content.js source, strip its timers/listeners side effects we don't need.
// shared.js is prepended because the manifest loads it before content.js (same globals).
let src = fs.readFileSync('shared.js', 'utf8') + '\n' + fs.readFileSync('content.js', 'utf8');
src = src.replace(/setInterval\([^)]*\);/g, '');
src += '\nmodule.exports = { collectLoadedPosts, getVisualCard, normalizeMediaUrl, scrapeMediaFromCards, isPostListPage, applySelectMode, batchState, SELECT_CLASS, CHECK_CLASS, BUTTON_ID, BATCH_BTN_ID, buildBatchButton, getActiveDownloadButton, extractMediaFromPostHtml, buildCdnUrl, extractTitleFromHtml, MEDIA_CDN_BUCKET, syncBatchUi, resolveBatchTargets, noteLoadedPosts, notePostId, harvestFromRecords, resetSeenPosts, seenPosts, clearSelection, finishSelectedDownload, startBatchDownload, showBatchProgress, resetBatchProgressUi, findPostAnchor };';

const Module = require('module');
const m = new Module('content-test', null);
m._compile(src, 'content.js');
const api = m.exports;

let failures = 0;
function check(name, cond, extra) {
    console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra !== undefined ? ' -> ' + extra : ''}`);
    if (!cond) failures++;
}

// --- page detection ---
check('isPostListPage() true on /user/X/posts', api.isPostListPage() === true);

// --- post enumeration against the real dump ---
const posts = api.collectLoadedPosts();
check('collects loaded posts', posts.length > 0, posts.length + ' posts');
const uniqueIds = new Set(posts.map((p) => p.id));
check('post ids are unique', uniqueIds.size === posts.length);
check('ids are numeric', posts.every((p) => /^\d+$/.test(p.id)));

// --- visual card resolution (needed for border + checkmark overlay) ---
const first = posts[0];
const card = api.getVisualCard(first.anchor);
check('visual card resolved', !!card, card ? card.className.slice(0, 60) : 'null');
check('visual card is position:relative (overlay anchor)', !!card && /(^|\s)relative(\s|$)/.test(card.className));
check('visual card contains the post link', !!card && !!card.querySelector('a[href^="/posts/"]'));

// --- select mode applies border + checkmark to every loaded card ---
api.applySelectMode(true);
const bordered = document.querySelectorAll('.' + api.SELECT_CLASS).length;
check('select mode borders all cards', bordered === posts.length, `${bordered}/${posts.length}`);
document.querySelectorAll('.' + api.CHECK_CLASS).forEach((el) => el.remove());

// --- media URL normalization: both proxy parameter formats ---
const listStyle = 'https://image.civitai.com/xG1/uuid/anim=false,width=450,optimized=true/a.jpeg';
const ssrStyle = 'https://image.civitai.com/xG1/uuid/width=800,original=false,optimized=true/b.jpg';
check('normalizes anim=false,width= form', api.normalizeMediaUrl(listStyle).includes('/original=true,quality=90,optimized=true/'), api.normalizeMediaUrl(listStyle));
check('normalizes width= form', api.normalizeMediaUrl(ssrStyle).includes('/original=true,quality=90,optimized=true/'));
check('leaves plain urls untouched', api.normalizeMediaUrl('https://example.com/a.jpg') === 'https://example.com/a.jpg');

// --- SSR scrape path: parse a single-post dump and extract media ---
const postDump = 'c:/Downloads/MasterDarhil Civitai Image post.txt';
if (fs.existsSync(postDump)) {
    const doc2 = new JSDOM(fs.readFileSync(postDump, 'utf8')).window.document;
    const media = api.scrapeMediaFromCards(doc2);
    check('scrapes media from single-post page', media.length > 0, media.length + ' items');
    if (media.length) {
        check('scraped urls are absolute https', media.every((x) => /^https:\/\//.test(x.url)));
        check('no leftover width= param in scraped urls', !media.some((x) => /width=\d+/.test(x.url)));
        check('items carry filename + ext', media.every((x) => x.originalFilename && x.ext));
    }
} else {
    console.log('SKIP  single-post dump not found at ' + postDump);
}

// --- batch control construction + progress routing ---
const wrap = api.buildBatchButton();
document.body.appendChild(wrap);
check('batch wrapper created', !!document.getElementById(api.BATCH_BTN_ID));
const labelBtn = wrap.querySelector('button[data-cpd-label="true"]');
const caretBtn = [...wrap.querySelectorAll('button')].find((b) => b !== labelBtn);
check('has a labelled main button + separate caret', !!labelBtn && !!caretBtn, caretBtn ? caretBtn.innerText : 'no caret');
check('main button starts active offering select mode', labelBtn.disabled === false && labelBtn.innerText === 'Select to download' && labelBtn.dataset.cpdState === 'on', labelBtn.innerText);

// Progress must land on the LABEL button and leave the caret text intact.
const active = api.getActiveDownloadButton();
check('getActiveDownloadButton resolves batch label', active === labelBtn);
labelBtn.innerText = 'Downloading 42';
check('caret text survives progress update', caretBtn.innerText.length > 0, JSON.stringify(caretBtn.innerText));

// Single-post button takes priority when both exist.
const single = document.createElement('button');
single.id = api.BUTTON_ID;
document.body.appendChild(single);
check('single-post button wins when present', api.getActiveDownloadButton() === single);
single.remove();
check('falls back to batch label after removal', api.getActiveDownloadButton() === labelBtn);

// --- payload extraction: the real fix (completeness + display order) ---
// Expected order captured from post 33209264's own imageIds array.
const EXPECTED_ORDER = [
    'generator_import_1797562426857_6.jpg', 'generator_import_1797562427368_5.jpg',
    'generator_import_1797562428701_7.jpg', 'generator_import_1797562429746_8.jpg',
    'generator_import_1797562424837_0.jpg', 'generator_import_1797562426201_1.jpg',
    'generator_import_1797562425980_2.jpg', 'generator_import_1797562424682_3.jpg',
    'generator_import_1797562433049_4.mp4', 'generator_import_1797562429859_9.jpg',
    'generator_import_1797562430100_10.jpg', 'generator_import_1797562431688_11.jpg',
    'generator_import_1797562432660_12.jpg', 'generator_import_1797562432754_13.jpg',
    'generator_import_1797562433634_19.jpg', 'generator_import_1797562433405_17.jpg',
    'generator_import_1797562433146_15.jpg', 'generator_import_1797562432814_14.jpg',
    'generator_import_1797562433521_16.jpg', 'generator_import_1797562433810_18.jpg'
];
const galleryDump = 'c:/Downloads/Cutting Room Floor+Unfinished Ideas _ Civitai.txt';
if (fs.existsSync(galleryDump)) {
    const items = api.extractMediaFromPostHtml(fs.readFileSync(galleryDump, 'utf8'));
    check('payload extraction finds every gallery item', items.length === EXPECTED_ORDER.length, `${items.length}/${EXPECTED_ORDER.length}`);
    const gotOrder = items.map((x) => x.originalFilename + '.' + x.ext);
    check('payload order matches display order', JSON.stringify(gotOrder) === JSON.stringify(EXPECTED_ORDER),
        JSON.stringify(gotOrder.slice(0, 3)));
    check('profile picture excluded', !items.some((x) => /04b1f385/.test(x.originalFilename)));
    const videos = items.filter((x) => x.type === 'video');
    check('videos are typed as video with mp4 ext', videos.length === 1 && videos[0].ext === 'mp4', `${videos.length} video(s)`);
    check('positions are sequential from 1', items.every((x, i) => x.position === i + 1));
    check('urls use the original-quality CDN template',
        items.every((x) => x.url.startsWith(`https://image.civitai.com/${api.MEDIA_CDN_BUCKET}/`) &&
                           x.url.includes('/original=true,quality=90,optimized=true/')));
} else {
    console.log('SKIP  gallery dump not found at ' + galleryDump);
}

// A second post guards against a fix that only works on one payload shape.
const fourDump = 'c:/Downloads/MasterDarhil Civitai Image post.txt';
if (fs.existsSync(fourDump)) {
    const items = api.extractMediaFromPostHtml(fs.readFileSync(fourDump, 'utf8'));
    check('second post extracts all 4 items', items.length === 4, items.length + ' items');
    check('second post keeps payload order',
        JSON.stringify(items.map((x) => x.ext)) === JSON.stringify(['jpg', 'jpg', 'jpg', 'jpg']));
} else {
    console.log('SKIP  second-post dump not found at ' + fourDump);
}

// Synthetic payload: exercises URL building, video typing and space handling.
// Built without backslash literals - the payload escapes quotes as \" and getting
// that wrong silently yields 0 matches.
const BSC = String.fromCharCode(92);
const esc = (s) => s.split(String.fromCharCode(34)).join(BSC + String.fromCharCode(34));
// Flat triple, exactly as the payload stores it: <id>,\"name\",\"uuid\"
const mediaObj = (id, name, uuid) => [id, BSC + '"' + name + BSC + '"', BSC + '"' + uuid + BSC + '"'].join(',');
const synthetic = '<script>' +
    mediaObj(123456789, 'my clip.mp4', 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee') + ',' +
    mediaObj(123456780, 'plain.png', '11111111-2222-3333-4444-555555555555') + ',' +
    esc('{"id":99,"userId":7,"profilePicture":true}') + ',' +
    mediaObj(111111111, 'avatar.jpeg', '99999999-9999-9999-9999-999999999999') + '</script>';
const synth = api.extractMediaFromPostHtml(synthetic);
check('synthetic payload extracts 2 media items', synth.length === 2, synth.length + ' items');
if (synth.length) {
    check('video detected from .mp4 name', synth[0].type === 'video' && synth[0].ext === 'mp4');
    check('spaces are url-encoded', synth[0].url.includes('my%20clip.mp4'), synth[0].url);
    check('image typed correctly', synth[1].type === 'image' && synth[1].ext === 'png');
}
check('empty html yields no items', api.extractMediaFromPostHtml('').length === 0);

// Batch titles: regex path must strip the site suffix and decode entities.
check('title strips | Civitai suffix', api.extractTitleFromHtml('<title>My &amp; That Post | Civitai</title>', '1') === 'My & That Post');
check('title falls back when missing', api.extractTitleFromHtml('<html></html>', '42') === 'post_42');

// --- DOM card scrape safety net still works (images + video, order preserved) ---
const fallbackDom = new JSDOM(`<main>
    <div class="mantine-Paper-root"><a href="/images/1"><img src="https://image.civitai.com/xG1/u1/width=800,original=false/a.jpg"></a></div>
    <div class="mantine-Paper-root"><a href="/images/2"><video><source type="video/mp4" src="https://image.civitai.com/xG1/u2/anim=false,width=450/b.mp4"></video></a></div>
    <div class="mantine-Paper-root"><a href="/images/3"><img src="https://image.civitai.com/xG1/u3/width=800/c.gif"></a></div>
</main>`).window.document;
const fallbackItems = api.scrapeMediaFromCards(fallbackDom);
check('DOM fallback finds all cards', fallbackItems.length === 3, fallbackItems.length + ' items');
check('DOM fallback preserves order and types',
    fallbackItems.map((x) => x.type).join(',') === 'image,video,image' &&
    fallbackItems[2].ext === 'gif');

// =====================================================================
// --- v1.7.0 behaviour: button states, selection semantics, registry ---
// =====================================================================

// --- #4 the counter must survive masonry card recycling ---
api.resetSeenPosts();
const domPostCount = api.collectLoadedPosts().length;
check('registry starts empty', api.seenPosts.length === 0);
api.noteLoadedPosts();
const registeredCount = api.seenPosts.length;
check('registry records every loaded post', registeredCount === domPostCount, registeredCount + '/' + domPostCount);

// --- #1 clicking a card must light the button up (and dim it again) ---
api.applySelectMode(true);
const clickable = document.querySelector('[data-masonry-item="true"] a[href^="/posts/"]');
const clickBtn = document.getElementById(api.BATCH_BTN_ID).querySelector('button[data-cpd-label="true"]');
clickable.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
check('card click selects the post', api.batchState.selected.size === 1, String(api.batchState.selected.size));
check('button activates on selection',
    clickBtn.disabled === false && clickBtn.dataset.cpdState === 'on' && clickBtn.innerText.indexOf('Download (') === 0,
    clickBtn.innerText);
clickable.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
check('second click deselects and reverts the button to its select-mode offer',
    api.batchState.selected.size === 0 && clickBtn.disabled === false && clickBtn.dataset.cpdState === 'on' && clickBtn.innerText === 'Select to download',
    clickBtn.innerText);
api.applySelectMode(false);

// Simulate the grid evicting half its cards while the user scrolls down.
const gridItems = Array.from(document.querySelectorAll('[data-masonry-item="true"]'));
const evictedEls = gridItems.slice(0, Math.ceil(gridItems.length / 2));
const evictedIds = evictedEls.map((el) => {
    const a = el.querySelector('a[href^="/posts/"]');
    return a ? a.getAttribute('href').split('/')[2] : null;
}).filter(Boolean);
evictedEls.forEach((el) => el.remove());

const afterEviction = api.collectLoadedPosts().length;
check('cards really left the DOM', afterEviction < registeredCount, afterEviction + ' left of ' + registeredCount);
api.noteLoadedPosts();
check('registry count does not shrink after eviction', api.seenPosts.length === registeredCount, String(api.seenPosts.length));
check('evicted ids are still remembered', evictedIds.every((id) => api.seenPosts.indexOf(id) !== -1), evictedIds.length + ' ids');

// --- #3 the registry must be fed by mutation records, not by sampling the live DOM ---
// This is what lost 44 of 86 posts when the feed was jumped with End: cards mounted and
// were evicted between two samples, so a DOM snapshot never saw them.
const harvestIds = ['990001', '990002', '990003'];
harvestIds.forEach((id) => {
    const item = document.createElement('div');
    item.setAttribute('data-masonry-item', 'true');
    const a = document.createElement('a');
    a.setAttribute('href', '/posts/' + id);
    item.appendChild(a);
    document.body.appendChild(item);
    api.harvestFromRecords([{ addedNodes: [item] }]);   // captured on insert...
    item.remove();                                      // ...then evicted before any sweep
});
const missedHarvest = harvestIds.filter((id) => api.seenPosts.indexOf(id) === -1);
check('harvest keeps cards that were evicted before the next sample',
    missedHarvest.length === 0, missedHarvest.join(',') || 'all captured');

// An anchor inserted without its wrapper (fragment/portal update) must be caught too.
const loneItem = document.createElement('div');
loneItem.setAttribute('data-masonry-item', 'true');
const loneAnchor = document.createElement('a');
loneAnchor.setAttribute('href', '/posts/990004');
loneItem.appendChild(loneAnchor);
document.body.appendChild(loneItem);
api.harvestFromRecords([{ addedNodes: [loneAnchor] }]);
check('harvest captures an anchor inserted without its wrapper', api.seenPosts.indexOf('990004') !== -1);

// Nav/footer links outside the grid must not pollute the registry.
const stray = document.createElement('a');
stray.setAttribute('href', '/posts/990005');
document.body.appendChild(stray);
api.harvestFromRecords([{ addedNodes: [stray] }]);
check('harvest ignores post links outside the masonry grid', api.seenPosts.indexOf('990005') === -1);

// Malformed records must not throw (the observer runs on every page mutation).
let harvestThrew = false;
try { api.harvestFromRecords([{ addedNodes: [document.createTextNode('x')] }, {}]); } catch (e) { harvestThrew = true; }
check('harvest tolerates text nodes and records without addedNodes', !harvestThrew);

// Drop the synthetic cards so they don't leak into later registry counts.
loneItem.remove();
stray.remove();

// --- #2 exiting select mode must preserve the selection ---
api.applySelectMode(true);
const keepAnchors = Array.from(document.querySelectorAll('[data-masonry-item="true"] a[href^="/posts/"]')).slice(0, 2);
keepAnchors.forEach((a) => a.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })));
check('two posts selected for the mode-toggle test', api.batchState.selected.size === 2, String(api.batchState.selected.size));
api.applySelectMode(false);
check('exiting select mode keeps the selection', api.batchState.selected.size === 2, String(api.batchState.selected.size));
check('...while clearing every card visual',
    document.querySelectorAll('.' + api.SELECT_CLASS).length === 0 &&
    document.querySelectorAll('.' + api.CHECK_CLASS).length === 0);
const keepBtn = document.getElementById(api.BATCH_BTN_ID).querySelector('button[data-cpd-label="true"]');
check('...and the button stays clickable at Download (2)',
    keepBtn.disabled === false && keepBtn.dataset.cpdState === 'on' && keepBtn.innerText === 'Download (2)',
    keepBtn.innerText);
api.applySelectMode(true);
check('re-entering select mode restores the checkmarks',
    document.querySelectorAll('.' + api.CHECK_CLASS).length === 2,
    String(document.querySelectorAll('.' + api.CHECK_CLASS).length));

// --- #2 / #7 target resolution: button = selection only, menu = everything ---
// The selection now survives leaving select mode (that is the point of #2), so start
// from a known-empty state instead of assuming the previous block left none behind.
api.batchState.selected.clear();
api.syncBatchUi();
const allSeen = api.seenPosts.slice();
check('no selection means nothing to download', api.resolveBatchTargets('selected').length === 0);
api.batchState.selected.add(allSeen[0]);
api.batchState.selected.add(allSeen[1]);
const selTargets = api.resolveBatchTargets('selected');
check('download-selected targets only checked posts', selTargets.length === 2, selTargets.length + ' targets');
check('download-all ignores the selection and covers every seen post',
    api.resolveBatchTargets('all').length === allSeen.length);

// --- #1 button states: always active, two idle labels ---
const mainBtn = document.getElementById(api.BATCH_BTN_ID).querySelector('button[data-cpd-label="true"]');
api.applySelectMode(false);
api.batchState.selected.clear();
api.syncBatchUi();
check('active offering select mode with no selection',
    mainBtn.disabled === false && mainBtn.dataset.cpdState === 'on' && mainBtn.innerText === 'Select to download',
    mainBtn.innerText);

// Clicking that offer must enter select mode instead of downloading nothing.
mainBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
check('clicking the idle button enters select mode', api.batchState.selectMode === true);

api.applySelectMode(false);
api.batchState.selected.add(allSeen[0]);
api.syncBatchUi();
check('active + clickable once posts are selected',
    mainBtn.disabled === false && mainBtn.dataset.cpdState === 'on');
check('label reports the selection count', mainBtn.innerText.indexOf('Download (') === 0, mainBtn.innerText);

// --- #3 downloading the selection consumes it ---
api.batchState.selected.add(allSeen[1]);
api.clearSelection();
check('clearSelection empties the selection', api.batchState.selected.size === 0);
api.syncBatchUi();
check('button reverts to its select-mode offer after clearing',
    mainBtn.disabled === false && mainBtn.dataset.cpdState === 'on' && mainBtn.innerText === 'Select to download',
    mainBtn.innerText);

// --- #6 progress + abort reset the label ---
api.showBatchProgress(7);
check('progress state disables the button and shows the count',
    mainBtn.innerText === 'Downloading 7' && mainBtn.disabled === true, mainBtn.innerText);
check('abort is offered while downloads are active', api.batchState.downloadsActive === true);
api.resetBatchProgressUi();
check('reset clears progress styling and label',
    !mainBtn.dataset.cpdProgress && mainBtn.innerText === 'Select to download' && api.batchState.downloadsActive === false,
    mainBtn.innerText);

// --- #5 / #6 the dropdown exposes the new actions ---
caretBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
const menuEl = document.querySelector('.cpd-menu');
check('dropdown opens', !!menuEl);
if (menuEl) {
    // Full structure incl. separators, in display order.
    const kinds = Array.from(menuEl.children).map((el) => el.classList.contains('cpd-menu-sep') ? '---' : el.innerText);
    check('menu matches the agreed layout',
        kinds.length === 8 &&
        /^Download all \(\d+ posts\)$/.test(kinds[0]) &&
        /^Select all \(\d+ posts\)$/.test(kinds[1]) &&
        kinds[2] === 'Deselect all' && kinds[3] === '---' &&
        (kinds[4] === 'Select mode' || kinds[4] === 'Exit select mode') &&
        kinds[5] === 'Abort downloads' && kinds[6] === '---' && kinds[7] === 'Settings',
        JSON.stringify(kinds));

    const abortBtn = Array.from(menuEl.querySelectorAll('.cpd-menu-item')).find((b) => b.innerText === 'Abort downloads');
    check('abort is disabled while idle', !!abortBtn && abortBtn.disabled === true);
    const deselectBtn = Array.from(menuEl.querySelectorAll('.cpd-menu-item')).find((b) => b.innerText === 'Deselect all');
    check('deselect-all is disabled with an empty selection', !!deselectBtn && deselectBtn.disabled === true);

    // --- "Select all" covers the whole registry, same scope as "Download all" ---
    const ghostId = '880001'; // deliberately not in the DOM and not in the registry
    api.batchState.selected.add(ghostId);
    const seenIds = api.seenPosts.slice();
    const cntOf = (t) => (String(t).match(/\((\d+) posts\)/) || [])[1];
    const downloadAllBtn = Array.from(menuEl.querySelectorAll('.cpd-menu-item')).find((b) => b.innerText.indexOf('Download all (') === 0);
    const saBtn = Array.from(menuEl.querySelectorAll('.cpd-menu-item')).find((b) => b.innerText.indexOf('Select all (') === 0);
    check('select-all is enabled while posts are registered', !!saBtn && saBtn.disabled === false && seenIds.length > 0, seenIds.length + ' seen');
    // The reported bug: the DOM only holds a window of cards (~53), so a snapshot count
    // froze there while Download all kept growing. Both labels must show the registry size.
    check('select-all count matches download-all count', !!saBtn && !!downloadAllBtn && cntOf(saBtn.innerText) === cntOf(downloadAllBtn.innerText), saBtn ? saBtn.innerText + ' vs ' + (downloadAllBtn ? downloadAllBtn.innerText : '?') : 'missing');
    if (saBtn) saBtn.dispatchEvent(new window.MouseEvent('click', { bubbles: true }));
    check('menu closes after select-all', !document.querySelector('.cpd-menu'));
    check('select-all adds every registered post', seenIds.every((id) => api.batchState.selected.has(id)));
    check('...including posts the grid already evicted', evictedIds.length > 0 && evictedIds.every((id) => api.batchState.selected.has(id)), evictedIds.filter((id) => !api.batchState.selected.has(id)).join(',') || 'all covered');
    check('select-all keeps the pre-existing selection', api.batchState.selected.has(ghostId));
    check('button reflects the union count', mainBtn.innerText === 'Download (' + (seenIds.length + 1) + ')', mainBtn.innerText);

    // Leave a clean slate for the download test below.
    api.batchState.selected.clear();
    api.applySelectMode(false);
    api.syncBatchUi();
}

// --- registry lookup helper tolerates recycled cards ---
check('findPostAnchor returns null for an evicted card', api.findPostAnchor(evictedIds[0] || '0') === null);

// --- #1 a successful download must also leave select mode ---
// Payload-shaped HTML: PAYLOAD_MEDIA_RE wants JSON-escaped \" separators.
const FAKE_POST_HTML = '<title>Test Post | Civitai</title>' +
    'x {\\"postId\\":42,\\"media\\":[{\\"id\\":123456,' +
    '\\"https://image.civitai.com/xG/abc.jpg\\",\\"11111111-2222-3333-4444-555555555555\\"}]}';

global.fetch = async () => ({ ok: true, text: async () => FAKE_POST_HTML });
api.applySelectMode(true);
const dlAnchor = document.querySelector('[data-masonry-item="true"] a[href^="/posts/"]');
dlAnchor.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
check('selection prepared for the download test', api.batchState.selected.size === 1, String(api.batchState.selected.size));

(async () => {
    await api.startBatchDownload('selected');
    check('a successful download exits select mode', api.batchState.selectMode === false, String(api.batchState.selectMode));
    check('...and consumes the selection', api.batchState.selected.size === 0);
    check('...leaving no checkmarks behind', document.querySelectorAll('.' + api.CHECK_CLASS).length === 0);

    // Regression guard for the tab-freeze bug: our own UI updates must NOT emit DOM
    // mutations when nothing changed - that fed back into the MutationObserver and pegged
    // the CPU until Firefox flagged the extension. Zero records here means no feedback loop.
    const target = document.getElementById(api.BATCH_BTN_ID);
    let records = -2;
    if (target) {
        let seen = 0;
        const mo = new MutationObserver((rs) => { seen += rs.length; });
        mo.observe(target, { childList: true, subtree: true, attributes: true, characterData: true });
        for (let i = 0; i < 5; i++) api.syncBatchUi();
        await new Promise((r) => setTimeout(r, 250)); // no mutations -> seen stays 0
        mo.disconnect();
        records = seen;
    }
    check('repeated syncBatchUi emits no DOM mutations (no observer feedback loop)',
        records === 0, 'mutation records=' + records);

    console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
    process.exit(failures === 0 ? 0 : 1);
})();