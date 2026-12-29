// Settings page. Desktop and Android use separate key sets (see shared.js): GeckoView has
// no download-folder API, so the folder fields are hidden there and only the two Android
// patterns are read/written. Nothing migrates - each platform keeps its own values.

const DESKTOP_FIELDS = [
    { id: 'prefixPattern', defaults: CPD_DESKTOP_DEFAULTS.prefixPattern, scope: 'desktopFile' },
    { id: 'imgPattern', defaults: CPD_DESKTOP_DEFAULTS.imgPattern, scope: 'desktopFolder' },
    { id: 'vidPattern', defaults: CPD_DESKTOP_DEFAULTS.vidPattern, scope: 'desktopFolder' },
    { id: 'filePattern', defaults: CPD_DESKTOP_DEFAULTS.filePattern, scope: 'desktopFile' }
];

const ANDROID_FIELDS = [
    { id: 'androidPrefixPattern', defaults: CPD_ANDROID_DEFAULTS.androidPrefixPattern, scope: 'android' },
    { id: 'androidFilePattern', defaults: CPD_ANDROID_DEFAULTS.androidFilePattern, scope: 'android' }
];

let isAndroid = false;

function activeFields() {
    return isAndroid ? ANDROID_FIELDS : DESKTOP_FIELDS;
}

// Hides the desktop-only folder groups (and shows the Android ones) once the platform is known.
function applyPlatformUi() {
    const show = (id, visible) => {
        const el = document.getElementById(id);
        if (el) el.style.display = visible ? '' : 'none';
    };
    show('grp-img', !isAndroid);
    show('grp-vid', !isAndroid);
    show('grp-file', !isAndroid);
    show('grp-android-file', isAndroid);
    show('android-note', isAndroid);

    const note = document.getElementById('note-img');
    if (note) {
        // Was: "Illegal characters in titles will be auto-removed" - true, but it hid the
        // fact that a leading/trailing dot or space is stripped too. Say what happens.
        note.textContent = 'Characters a filename cannot contain are removed automatically.';
    }
}

// Validates one field against the exact rules the downloader applies, naming the offending
// characters instead of silently changing them at download time.
function validateField(field) {
    const input = document.getElementById(field.id);
    const errBox = document.getElementById('err-' + field.id);
    if (!input || !errBox) return '';

    const value = input.value;
    let message = '';

    const illegal = cpdIllegalCharsIn(value, field.scope);
    if (illegal.length > 0) {
        // '/' is the folder separator on desktop, so it is only a problem in filenames.
        message = `Cannot contain: ${illegal.map((c) => `"${c}"`).join(' ')}`;
    } else if (/^\s|\s$/.test(value)) {
        message = 'Leading or trailing spaces are trimmed.';
    } else if (/[.]$/.test(value)) {
        message = 'A trailing dot is removed.';
    }

    errBox.textContent = message;
    errBox.classList.toggle('visible', !!message);
    input.classList.toggle('invalid', !!message);
    return message;
}

function validateAll() {
    let firstError = null;
    for (const field of activeFields()) {
        const msg = validateField(field);
        if (msg && !firstError) firstError = { id: field.id, msg };
    }
    return firstError;
}

function showStatus(text, color) {
    const status = document.getElementById('status');
    status.textContent = text;
    status.style.color = color || '#2b8a3e';
    status.classList.add('visible');
    setTimeout(() => status.classList.remove('visible'), 1500);
}

async function loadSettings() {
    isAndroid = await cpdDetectAndroid();
    applyPlatformUi();

    const fields = activeFields();
    const res = await browser.storage.local.get(fields.map((f) => f.id));
    for (const field of fields) {
        // A stored empty string is intentional; only a missing key falls back.
        const value = (res && typeof res[field.id] === 'string') ? res[field.id] : field.defaults;
        document.getElementById(field.id).value = value;
        validateField(field);
    }

    for (const field of fields) {
        const input = document.getElementById(field.id);
        if (input) input.addEventListener('input', () => validateField(field));
    }
}

function saveSettings() {
    const error = validateAll();
    if (error) {
        showStatus('Fix the highlighted field', '#c92a2a');
        document.getElementById(error.id).focus();
        return;
    }

    // Only this platform's keys are written, so saving on one never clobbers the other.
    const data = {};
    for (const field of activeFields()) {
        data[field.id] = document.getElementById(field.id).value;
    }

    browser.storage.local.set(data).then(() => {
        showStatus('Saved!');
    });
}

document.addEventListener('DOMContentLoaded', () => {
    loadSettings().catch((err) => {
        console.error('[CivitaiDL] Options load failed:', err);
        showStatus('Could not load settings', '#c92a2a');
    });
});

document.getElementById('save').addEventListener('click', saveSettings);

document.getElementById('reset').addEventListener('click', () => {
    const data = {};
    for (const field of activeFields()) {
        document.getElementById(field.id).value = field.defaults;
        validateField(field);
        data[field.id] = field.defaults;
    }

    browser.storage.local.set(data);
    showStatus('Defaults Restored!');
});