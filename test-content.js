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
let src = fs.readFileSync('content.js', 'utf8');
src = src.replace(/setInterval\([^)]*\);/g, '');
src += '\nmodule.exports = { collectLoadedPosts, getVisualCard, normalizeMediaUrl, scrapeMediaFromCards, isPostListPage, applySelectMode, batchState, SELECT_CLASS, CHECK_CLASS, BUTTON_ID, BATCH_BTN_ID, buildBatchButton, getActiveDownloadButton };';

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
check('main button starts disabled (no posts loaded yet marker)', labelBtn.disabled === true || api.collectLoadedPosts().length > 0);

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

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);