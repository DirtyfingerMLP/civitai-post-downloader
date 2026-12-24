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

// --- SCRAPING LOGIC ---
function startDownloadProcess() {
    console.log("[CivitaiDL] Starting scrape...");
    
    try {
        const urlParts = window.location.pathname.split('/');
        const rawId = urlParts.find(part => /^\d+$/.test(part)) || '000000000';
        const postId = rawId.padStart(9, '0');

        const titlePath = '/html/body/div[1]/div/div/div/div[1]/div/main/div[2]/div[1]/div[1]/div[1]/h1';
        const titleEl = getElementByXPath(titlePath);
        const postTitle = titleEl ? sanitize(titleEl.textContent) : 'no_title';

        const userPath = '/html/body/div[1]/div/div/div/div[1]/div/main/div[2]/div[1]/div[2]/div/div[1]/div/a/div/div/p';
        const userEl = getElementByXPath(userPath);
        const username = userEl ? sanitize(userEl.textContent) : "unknown_user";

        const candidateCards = document.querySelectorAll('main div.mantine-Paper-root');
        
        if (candidateCards.length === 0) throw new Error("No image cards found.");

        const mediaItems = [];
        let validItemCount = 0; 

        candidateCards.forEach((child) => {
            if (child.id === 'CIS2SegA') return;

            const anchor = child.querySelector('a');
            if (!anchor) return;
            if (!anchor.href.includes('/images/')) return;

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
            
            // UI FEEDBACK: Immediate
            const btn = document.getElementById(BUTTON_ID);
            if (btn) btn.innerText = `Starting...`;

            browser.runtime.sendMessage({
                action: "download_media",
                data: { username, postId, postTitle, media: mediaItems }
            })
            .then(response => {
                if (response && response.status === "success") {
                    // Initial update before the first file finishes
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

    const containerPath = '/html/body/div[1]/div/div/div/header/div[2]/div/div[3]/div[1]';
    const containerEl = getElementByXPath(containerPath);
    if (containerEl) {
        if (containerEl.firstChild && containerEl.firstChild.id === BUTTON_ID) return;
        const btn = createButton();
        containerEl.insertBefore(btn, containerEl.firstChild);
        return;
    }

    const createBtn = document.querySelector('button[data-activity="create:navbar"]');
    if (createBtn) {
        const wrapperDiv = createBtn.parentElement; 
        const flexContainer = wrapperDiv ? wrapperDiv.parentElement : null;
        if (flexContainer) {
             const btn = createButton();
             flexContainer.insertBefore(btn, wrapperDiv);
        }
    }
}

setInterval(ensureButtonExists, 800);
document.addEventListener("visibilitychange", () => {
    if (!document.hidden) ensureButtonExists();
});