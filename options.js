const DEFAULTS = {
    prefixPattern: 'pos_###',
    imgPattern: 'civitai/%username %post-id [pics] %post-title',
    vidPattern: 'civitai/%username %post-id [vids] %post-title',
    filePattern: '%prefix %filename'
};

document.addEventListener('DOMContentLoaded', () => {
    browser.storage.local.get(Object.keys(DEFAULTS)).then((res) => {
        document.getElementById('prefixPattern').value = res.prefixPattern || DEFAULTS.prefixPattern;
        document.getElementById('imgPattern').value = res.imgPattern || DEFAULTS.imgPattern;
        document.getElementById('vidPattern').value = res.vidPattern || DEFAULTS.vidPattern;
        document.getElementById('filePattern').value = res.filePattern || DEFAULTS.filePattern;
    });
});

function saveSettings() {
    const data = {
        prefixPattern: document.getElementById('prefixPattern').value,
        imgPattern: document.getElementById('imgPattern').value,
        vidPattern: document.getElementById('vidPattern').value,
        filePattern: document.getElementById('filePattern').value
    };

    browser.storage.local.set(data).then(() => {
        const status = document.getElementById('status');
        status.textContent = "Saved!";
        status.classList.add('visible');
        setTimeout(() => { status.classList.remove('visible'); }, 1500);
    });
}

document.getElementById('save').addEventListener('click', saveSettings);

document.getElementById('reset').addEventListener('click', () => {
    // Fill inputs with Defaults
    document.getElementById('prefixPattern').value = DEFAULTS.prefixPattern;
    document.getElementById('imgPattern').value = DEFAULTS.imgPattern;
    document.getElementById('vidPattern').value = DEFAULTS.vidPattern;
    document.getElementById('filePattern').value = DEFAULTS.filePattern;

    // Save and Notify
    const status = document.getElementById('status');
    status.textContent = "Defaults Restored!";
    status.classList.add('visible');
    
    // Actually save to storage
    const data = {
        prefixPattern: DEFAULTS.prefixPattern,
        imgPattern: DEFAULTS.imgPattern,
        vidPattern: DEFAULTS.vidPattern,
        filePattern: DEFAULTS.filePattern
    };
    browser.storage.local.set(data);

    setTimeout(() => { status.classList.remove('visible'); }, 1500);
});