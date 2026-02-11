// ─── State ───────────────────────────────────────────
let authToken = null;
let currentUser = null;
let communities = [];
let activeFiles = {}; // fileId -> { filePath, displayName }
let manualFilePath = null;
let pendingDriveUpload = null;

// ─── Init ────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    // Try restore session
    const savedToken = localStorage.getItem('dt_token');
    const savedUser = localStorage.getItem('dt_user');
    if (savedToken && savedUser) {
        authToken = savedToken;
        currentUser = JSON.parse(savedUser);
        showDashboard();
    }

    // Login
    document.getElementById('login-form').addEventListener('submit', handleLogin);
    document.getElementById('logout-btn').addEventListener('click', handleLogout);

    // Distribution modal
    document.getElementById('start-distribution-btn').addEventListener('click', openDistributionModal);
    document.getElementById('dist-cancel-btn').addEventListener('click', () => closeModalById('dist-modal'));
    document.querySelector('#dist-modal .modal-close-btn').addEventListener('click', () => closeModalById('dist-modal'));
    document.getElementById('dist-create-btn').addEventListener('click', handleCreateDistribution);
    document.getElementById('dist-pick-file-btn').addEventListener('click', handlePickLocalFile);

    // Community -> Village cascade
    document.getElementById('dist-community').addEventListener('change', onCommunityChange);
    document.getElementById('dist-village').addEventListener('change', updateFileName);

    // Restore modal
    document.querySelector('#restore-modal .restore-close-btn').addEventListener('click', () => closeModalById('restore-modal'));
    document.querySelector('#restore-modal .restore-cancel-btn').addEventListener('click', () => closeModalById('restore-modal'));

    document.querySelector('#community-modal .community-close-btn').addEventListener('click', () => closeModalById('community-modal'));
    document.querySelector('#community-modal .community-cancel-btn').addEventListener('click', () => closeModalById('community-modal'));

    // Refresh files
    document.getElementById('refresh-files-btn').addEventListener('click', loadFiles);

    // Auto-save events
    if (window.electronAPI) {
        window.electronAPI.onAutoSaveDone((data) => {
            document.getElementById('last-save-time').textContent = formatTime(data.timestamp);
            showToast('Автозбереження виконано', 'success');
        });
        window.electronAPI.onAutoSaveError((data) => {
            showToast('Помилка автозбереження: ' + data.error, 'error');
        });
        window.electronAPI.onSyncStatus((data) => updateSyncIndicator(data));
    }
});

// ─── Auth ────────────────────────────────────────────
async function handleLogin(e) {
    e.preventDefault();
    const username = document.getElementById('login-username').value;
    const password = document.getElementById('login-password').value;
    const errorEl = document.getElementById('login-error');

    try {
        const res = await window.electronAPI.login(username, password);
        if (res.status !== 200) {
            errorEl.textContent = res.data?.error || 'Помилка входу';
            errorEl.style.display = 'block';
            return;
        }

        authToken = res.data.token;
        currentUser = res.data.user;
        localStorage.setItem('dt_token', authToken);
        localStorage.setItem('dt_user', JSON.stringify(currentUser));
        errorEl.style.display = 'none';
        showDashboard();
    } catch (err) {
        errorEl.textContent = 'Не вдалося з\'єднатися з сервером';
        errorEl.style.display = 'block';
    }
}

function handleLogout() {
    // Stop all auto-saves
    Object.keys(activeFiles).forEach(fileId => {
        window.electronAPI.stopAutoSave(fileId);
    });
    activeFiles = {};

    // Stop heartbeat
    window.electronAPI.stopHeartbeat();

    // Stop sync
    window.electronAPI.stopSync();

    authToken = null;
    currentUser = null;
    localStorage.removeItem('dt_token');
    localStorage.removeItem('dt_user');

    document.getElementById('login-screen').style.display = 'block';
    document.getElementById('dashboard-screen').style.display = 'none';
}

function showDashboard() {
    document.getElementById('login-screen').style.display = 'none';
    document.getElementById('dashboard-screen').style.display = 'block';

    const name = currentUser?.full_name || 'User';
    document.getElementById('user-name').textContent = name;
    document.getElementById('user-avatar').textContent = name.charAt(0).toUpperCase();

    loadFiles();
    loadCommunitiesCache();

    // Start heartbeat
    window.electronAPI.startHeartbeat(authToken);

    // Start sync
    window.electronAPI.startSync(authToken);
    refreshSyncStatus();

    // Local cleanup on login
    window.electronAPI.cleanupLocal();
}

// ─── Load Data ───────────────────────────────────────
async function loadCommunitiesCache() {
    try {
        const res = await window.electronAPI.listCommunities(authToken);
        if (res.status === 200) {
            communities = res.data;
        }
    } catch (err) {
        console.error('Failed to load communities:', err);
    }
}

async function loadFiles() {
    try {
        const res = await window.electronAPI.listFiles(authToken);
        const localPending = await window.electronAPI.getLocalPendingFiles();
        if (res.status !== 200) {
            renderFiles([], localPending, true);
            showToast('Офлайн: показано локальні файли', 'info');
            return;
        }

        const files = res.data || [];
        renderFiles(files, localPending, false);
    } catch (err) {
        try {
            const localPending = await window.electronAPI.getLocalPendingFiles();
            renderFiles([], localPending, true);
        } catch {
            showToast('Помилка завантаження файлів', 'error');
        }
    }
}

function renderFiles(files, localPending, offlineMode) {
    const container = document.getElementById('file-list');
    const combined = [...(files || []), ...(localPending || [])];

    if (!combined || combined.length === 0) {
        container.innerHTML = `
            <div class="empty-state">
                <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1" opacity="0.3">
                    <path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>
                </svg>
                <p>Файлів ще немає</p>
                <p class="empty-hint">Натисніть "Почати дистрибуцію"</p>
            </div>
        `;
        return;
    }

    container.innerHTML = combined.map(f => {
        const isLocal = !!f.local;
        const isSent = !!f.sent_to_drive;
        const pendingBadge = isLocal ? '<span class="sent-badge" title="Очікує синхронізації">\u23F3 Очікує синхронізації</span>' : '';
        return `
        <div class="file-card ${isSent ? 'sent' : ''}" data-file-id="${f.id}">
            <div class="file-card-header">
                <span class="file-card-title">
                    ${f.display_name}
                    ${isSent ? '<span class="sent-badge" title="Відправлено на Google Drive">\u2705 \u0412\u0456\u0434\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u043e</span>' : ''}
                    ${pendingBadge}
                </span>
                <span class="file-card-date">${formatDate(f.created_at)}</span>
            </div>
            <div class="file-card-meta">
                ${f.village_name ? `\ud83d\udccd ${f.village_name}` : ''}
                ${f.community_name ? ` (${f.community_name})` : ''}
            </div>
            <div class="file-card-actions">
                <div class="actions-group">
                    <button class="btn btn-success btn-sm" onclick="openFile('${f.id}', '${encodeURIComponent(f.display_name)}')">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/><polyline points="15 3 21 3 21 9"/><line x1="10" y1="14" x2="21" y2="3"/></svg>
                        \u0412\u0456\u0434\u043a\u0440\u0438\u0442\u0438
                    </button>
                    <button class="btn btn-ghost btn-sm" onclick="showFileInFolder('${f.id}')" title="\u041f\u043e\u043a\u0430\u0437\u0430\u0442\u0438 \u0432 \u043f\u0440\u043e\u0432\u0456\u0434\u043d\u0438\u043a\u0443">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/></svg>
                        \u041f\u0430\u043f\u043a\u0430
                    </button>
                </div>
                <div class="actions-group">
                    ${(!isSent && !isLocal) ? `
                        <button class="btn btn-primary btn-sm btn-drive" onclick="sendToDrive('${f.id}', this)">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="17 8 12 3 7 8"/><line x1="12" y1="3" x2="12" y2="15"/></svg>
                            \u0412\u0456\u0434\u043f\u0440\u0430\u0432\u0438\u0442\u0438
                        </button>
                    ` : ''}
                    ${!isLocal ? `
                        <button class="btn btn-warning btn-sm" onclick="showRestoreModal('${f.id}', '${encodeURIComponent(f.display_name)}')">
                            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="1 4 1 10 7 10"/><path d="M3.51 15a9 9 0 1 0 2.13-9.36L1 10"/></svg>
                            \u0412\u0456\u0434\u043d\u043e\u0432\u0438\u0442\u0438
                        </button>
                    ` : ''}
                </div>
            </div>
        </div>`;
    }).join('');
}

// ─── Distribution Modal ──────────────────────────────
async function openDistributionModal() {
    // Set date
    const today = new Date().toLocaleDateString('uk-UA', { year: 'numeric', month: '2-digit', day: '2-digit' });
    document.getElementById('dist-date').value = today;

    // Set full name
    document.getElementById('dist-fullname').value = currentUser?.full_name || '';

    // Load templates
    const templateSelect = document.getElementById('dist-template');
    templateSelect.innerHTML = '<option value="">Оберіть шаблон...</option>';
    try {
        const res = await window.electronAPI.listTemplates(authToken);
        if (res.status === 200 && res.data.length > 0) {
            res.data.forEach(t => {
                templateSelect.innerHTML += `<option value="${t.id}">${t.name}</option>`;
            });
            if (res.offline) {
                showToast('Офлайн: використовується кеш шаблонів', 'info');
            }
        }
    } catch (err) { /* ignore */ }

    // Load communities
    if (communities.length === 0) await loadCommunitiesCache();
    const communitySelect = document.getElementById('dist-community');
    communitySelect.innerHTML = '<option value="">Оберіть громаду...</option>';
    communities.forEach(c => {
        communitySelect.innerHTML += `<option value="${c.id}">${c.name}</option>`;
    });

    // Reset village
    const villageSelect = document.getElementById('dist-village');
    villageSelect.innerHTML = '<option value="">Спочатку оберіть громаду</option>';
    villageSelect.disabled = true;

    // Reset filename
    updateFileName();

    // Reset manual file
    manualFilePath = null;
    document.getElementById('dist-picked-file').textContent = 'Файл не обрано';

    document.getElementById('dist-modal').style.display = 'flex';
}

async function handlePickLocalFile() {
    if (!window.electronAPI) return;
    const res = await window.electronAPI.pickLocalFile();
    if (res.canceled) return;
    manualFilePath = res.filePath;
    const name = res.filePath.split('\\').pop();
    document.getElementById('dist-picked-file').textContent = name || 'Файл обрано';

    const currentName = document.getElementById('dist-filename').value;
    if (!currentName) {
        document.getElementById('dist-filename').value = name || currentName;
    }
}

function onCommunityChange() {
    const communityId = document.getElementById('dist-community').value;
    const villageSelect = document.getElementById('dist-village');

    if (!communityId) {
        villageSelect.innerHTML = '<option value="">Спочатку оберіть громаду</option>';
        villageSelect.disabled = true;
        updateFileName();
        return;
    }

    const community = communities.find(c => c.id == communityId);
    villageSelect.innerHTML = '<option value="">Оберіть село...</option>';
    if (community && community.villages.length > 0) {
        community.villages.forEach(v => {
            villageSelect.innerHTML += `<option value="${v.id}">${v.name}</option>`;
        });
        villageSelect.disabled = false;
    } else {
        villageSelect.innerHTML = '<option value="">Сіл немає</option>';
        villageSelect.disabled = true;
    }
    updateFileName();
}

function updateFileName() {
    const date = document.getElementById('dist-date').value;
    const villageSelect = document.getElementById('dist-village');
    const villageName = villageSelect.selectedOptions[0]?.text || '';
    const fullName = document.getElementById('dist-fullname').value;

    let name = date;
    if (villageName && !villageName.startsWith('Оберіть') && !villageName.startsWith('Спочатку') && villageName !== 'Сіл немає') {
        name += ` ${villageName}`;
    }
    if (fullName) {
        name += ` ${fullName}`;
    }

    document.getElementById('dist-filename').value = name;
}

async function handleCreateDistribution() {
    const templateId = document.getElementById('dist-template').value;
    const villageId = document.getElementById('dist-village').value;
    const displayName = document.getElementById('dist-filename').value;

    if (!templateId && !manualFilePath) {
        showToast('Оберіть шаблон або файл вручну', 'error');
        return;
    }

    if (!displayName) {
        showToast('Назва файлу порожня', 'error');
        return;
    }

    const createBtn = document.getElementById('dist-create-btn');
    createBtn.disabled = true;
    createBtn.innerHTML = '<span class="spinner"></span> Створення...';

    try {
        let localFilePath = manualFilePath;
        if (!localFilePath) {
            // 1. Download template with proper file name
            const dlRes = await window.electronAPI.downloadTemplate(authToken, templateId, displayName);
            if (dlRes.status !== 200) {
                showToast('Помилка завантаження шаблону', 'error');
                createBtn.disabled = false;
                createBtn.textContent = 'Створити';
                return;
            }
            localFilePath = dlRes.filePath;
        }

        // 2. Create file record on server
        const createRes = await window.electronAPI.createFile(
            authToken, displayName, templateId || null, villageId || null, localFilePath
        );

        if (createRes.status === 201 || createRes.status === 200 || createRes.status === 202) {
            if (createRes.status === 202 && createRes.data?.filePath) {
                localFilePath = createRes.data.filePath;
            }
            const fileId = createRes.data.id || createRes.data.localId;

            // Track active file
            activeFiles[fileId] = { filePath: localFilePath, displayName };

            // 3. Start auto-save
            await window.electronAPI.startAutoSave(authToken, fileId, localFilePath);

            if (createRes.status === 202) {
                showToast('Офлайн: файл створено локально, синхронізація при появі зв\'язку', 'info');
            } else {
                showToast('Файл створено! Відкривається в Excel...', 'success');
            }
            closeModalById('dist-modal');

            // 4. Open in Excel
            await window.electronAPI.openFile(localFilePath);

            // 5. Refresh file list
            await loadFiles();
        } else {
            showToast(createRes.data?.error || 'Помилка створення', 'error');
        }
    } catch (err) {
        showToast('Помилка: ' + err.message, 'error');
    }

    createBtn.disabled = false;
    createBtn.textContent = 'Створити';
}

// ─── Open File ───────────────────────────────────────
async function openFile(fileId, encodedName) {
    const displayName = decodeURIComponent(encodedName);

    if (String(fileId).startsWith('local_')) {
        const localPending = await window.electronAPI.getLocalPendingFiles();
        const match = (localPending || []).find(f => String(f.id) === String(fileId));
        if (!match || !match.localPath) {
            showToast('Локальний файл не знайдено', 'error');
            return;
        }
        activeFiles[fileId] = { filePath: match.localPath, displayName };
        await window.electronAPI.startAutoSave(authToken, fileId, match.localPath);
        const result = await window.electronAPI.openFile(match.localPath);
        if (result.success) {
            showToast('Файл відкрито в Excel', 'success');
        } else {
            showToast('Помилка відкриття: ' + result.error, 'error');
        }
        return;
    }

    // Check if we have the local path
    let localPath = activeFiles[fileId]?.filePath;

    if (!localPath) {
        const pathRes = await window.electronAPI.getLocalPath(fileId);
        localPath = pathRes?.filePath;
    }

    if (!localPath) {
        // Download latest from server
        showToast('Завантаження файлу з сервера...', 'info');
        const backupsRes = await window.electronAPI.listBackups(authToken, fileId);
        if (backupsRes.status === 200 && backupsRes.data.length > 0) {
            const latestBackup = backupsRes.data[0];
            const dlRes = await window.electronAPI.downloadBackup(authToken, fileId, latestBackup.id);
            if (dlRes.status === 200) {
                localPath = dlRes.filePath;
            }
        }
    }

    if (!localPath) {
        showToast('Не вдалося знайти файл', 'error');
        return;
    }

    activeFiles[fileId] = { filePath: localPath, displayName };

    // Start auto-save
    await window.electronAPI.startAutoSave(authToken, fileId, localPath);

    // Open in Excel
    const result = await window.electronAPI.openFile(localPath);
    if (result.success) {
        showToast('Файл відкрито в Excel', 'success');
    } else {
        showToast('Помилка відкриття: ' + result.error, 'error');
    }
}

// ─── Google Drive Upload ───────────────────────────
async function sendToDrive(fileId, btn) {
    if (!authToken) return;

    btn.disabled = true;
    const originalHTML = btn.innerHTML;
    btn.innerHTML = '<span class="spinner"></span> \u0412\u0456\u0434\u043f\u0440\u0430\u0432\u043a\u0430...';

    try {
        const resolveRes = await window.electronAPI.resolveGDrive(authToken, fileId);
        if (resolveRes.status !== 200) {
            const err = resolveRes.data?.error || 'Помилка пошуку папки';
            const suggestions = resolveRes.data?.suggestions;
            const communitySuggestions = resolveRes.data?.communitySuggestions;
            if (Array.isArray(communitySuggestions) && communitySuggestions.length > 0) {
                pendingDriveUpload = {
                    fileId,
                    btn,
                    originalHTML,
                    monthFolder: resolveRes.data?.monthFolder,
                    communitySuggestions
                };
                showCommunityModal(communitySuggestions);
            } else if (Array.isArray(suggestions) && suggestions.length > 0) {
                window.alert(`${err}\n\nПапки у корені Google Drive:\n- ${suggestions.join('\n- ')}`);
            } else {
                showToast(err, 'error');
            }
            btn.disabled = false;
            btn.innerHTML = originalHTML;
            return;
        }

        const pathText = `${resolveRes.data?.monthFolder?.name || ''} / ${resolveRes.data?.communityFolder?.name || ''} / ${resolveRes.data?.villageFolder?.name || ''}`.trim();
        if (resolveRes.data?.needsConfirmation) {
            const ok = window.confirm(`Папку знайдено автоматично:\n${pathText}\nПідтвердити відправку?`);
            if (!ok) {
                btn.disabled = false;
                btn.innerHTML = originalHTML;
                return;
            }
        }

        const res = await window.electronAPI.uploadToGDriveResolved(authToken, fileId, {
            monthId: resolveRes.data?.monthFolder?.id,
            communityId: resolveRes.data?.communityFolder?.id,
            villageId: resolveRes.data?.villageFolder?.id
        });

        if (res.status === 200) {
            showToast('\u0424\u0430\u0439\u043b \u0443\u0441\u043f\u0456\u0448\u043d\u043e \u0432\u0456\u0434\u043f\u0440\u0430\u0432\u043b\u0435\u043d\u043e \u043d\u0430 Google Drive', 'success');
            loadFiles(); // Refresh list to show badge
        } else {
            showToast(res.data?.error || '\u041f\u043e\u043c\u0438\u043b\u043a\u0430 \u0432\u0456\u0434\u043f\u0440\u0430\u0432\u043a\u0438', 'error');
            btn.disabled = false;
            btn.innerHTML = originalHTML;
        }
    } catch (err) {
        showToast('\u041f\u043e\u043c\u0438\u043b\u043a\u0430 \u0437\'\u0454\u0434\u043d\u0430\u043d\u043d\u044f', 'error');
        btn.disabled = false;
        btn.innerHTML = originalHTML;
    }
}

function showCommunityModal(list) {
    const container = document.getElementById('community-list');
    if (!list || list.length === 0) {
        container.innerHTML = '<div class="empty-state"><p>Папок не знайдено</p></div>';
    } else {
        container.innerHTML = list.map(item => `
            <div class="community-item">
                <span class="community-item-name">${item.name}</span>
                <button class="btn btn-primary btn-sm" onclick="selectCommunityFolder('${item.id}', '${encodeURIComponent(item.name)}')">Обрати</button>
            </div>
        `).join('');
    }
    document.getElementById('community-modal').style.display = 'flex';
}

async function selectCommunityFolder(folderId, encodedName) {
    if (!pendingDriveUpload) return;
    const { fileId, btn, originalHTML, monthFolder } = pendingDriveUpload;
    closeModalById('community-modal');

    try {
        const res = await window.electronAPI.uploadToGDriveResolved(authToken, fileId, {
            monthId: monthFolder?.id,
            communityId: folderId
        });

        if (res.status === 200) {
            showToast('Файл успішно відправлено на Google Drive', 'success');
            loadFiles();
        } else {
            showToast(res.data?.error || 'Помилка відправки', 'error');
        }
    } catch (err) {
        showToast('Помилка з\'єднання', 'error');
    } finally {
        if (btn) {
            btn.disabled = false;
            btn.innerHTML = originalHTML || btn.innerHTML;
        }
        pendingDriveUpload = null;
    }
}

// ─── Show in Folder ──────────────────────────────────
async function showFileInFolder(fileId) {
    let localPath = activeFiles[fileId]?.filePath;

    if (!localPath && String(fileId).startsWith('local_')) {
        const localPending = await window.electronAPI.getLocalPendingFiles();
        const match = (localPending || []).find(f => String(f.id) === String(fileId));
        localPath = match?.localPath || null;
    }

    if (!localPath) {
        const pathRes = await window.electronAPI.getLocalPath(fileId);
        localPath = pathRes?.filePath;
    }

    if (!localPath) {
        showToast('Файл ще не завантажено локально. Спочатку відкрийте його.', 'info');
        return;
    }

    const result = await window.electronAPI.showInFolder(localPath);
    if (!result.success) {
        showToast('Не вдалося відкрити папку', 'error');
    }
}

// ─── Restore Modal ───────────────────────────────────
async function showRestoreModal(fileId, encodedName) {
    if (String(fileId).startsWith('local_')) {
        showToast('Локальні файли ще не синхронізовано', 'info');
        return;
    }
    const displayName = decodeURIComponent(encodedName);
    document.querySelector('#restore-modal .modal-header h3').textContent = `Відновити: ${displayName}`;

    const backupList = document.getElementById('backup-list');
    backupList.innerHTML = '<div class="empty-state"><span class="spinner"></span><p>Завантаження...</p></div>';

    document.getElementById('restore-modal').style.display = 'flex';

    try {
        const res = await window.electronAPI.listBackups(authToken, fileId);
        if (res.status !== 200) {
            backupList.innerHTML = '<div class="empty-state"><p>Помилка завантаження бекапів</p></div>';
            return;
        }

        const backups = res.data;
        if (!backups || backups.length === 0) {
            backupList.innerHTML = '<div class="empty-state"><p>Бекапів не знайдено</p></div>';
            return;
        }

        backupList.innerHTML = backups.map(b => `
            <div class="backup-item">
                <div class="backup-info">
                    <span class="backup-time">${formatDateTime(b.created_at)}</span>
                    <span class="backup-meta">
                        ${(b.size / 1024).toFixed(1)} KB
                        <span class="backup-badge backup-badge-${b.source}">${b.source === 'auto' ? 'Авто' : 'Ручний'}</span>
                    </span>
                </div>
                <button class="btn btn-success btn-sm" onclick="restoreBackup('${fileId}', ${b.id})">Відновити</button>
            </div>
        `).join('');
    } catch (err) {
        backupList.innerHTML = '<div class="empty-state"><p>Помилка з\'єднання</p></div>';
    }
}

async function restoreBackup(fileId, backupId) {
    showToast('Відновлення файлу...', 'info');
    try {
        const res = await window.electronAPI.downloadBackup(authToken, fileId, backupId);
        if (res.status === 200) {
            activeFiles[fileId] = { filePath: res.filePath, displayName: '' };

            // Start auto-save for restored file
            await window.electronAPI.startAutoSave(authToken, fileId, res.filePath);

            // Open restored file
            await window.electronAPI.openFile(res.filePath);

            showToast('Файл відновлено та відкрито в Excel!', 'success');
            closeModalById('restore-modal');
        } else {
            showToast('Помилка відновлення', 'error');
        }
    } catch (err) {
        showToast('Помилка: ' + err.message, 'error');
    }
}

// ─── Helpers ─────────────────────────────────────────
function closeModalById(id) {
    document.getElementById(id).style.display = 'none';
}

function formatDate(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleDateString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function formatDateTime(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleString('uk-UA', {
        day: '2-digit', month: '2-digit', year: 'numeric',
        hour: '2-digit', minute: '2-digit', second: '2-digit'
    });
}

function formatTime(dateStr) {
    if (!dateStr) return '';
    const d = new Date(dateStr);
    return d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateY(16px)';
        toast.style.transition = '0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, 3500);
}

async function refreshSyncStatus() {
    if (!window.electronAPI) return;
    try {
        const status = await window.electronAPI.getSyncStatus();
        updateSyncIndicator(status);
    } catch { /* ignore */ }
}

function updateSyncIndicator(status) {
    const indicator = document.getElementById('status-indicator');
    const text = indicator.querySelector('.status-text');

    indicator.classList.remove('offline', 'syncing');
    if (!status?.online) {
        indicator.classList.add('offline');
        text.textContent = 'Офлайн';
    } else if (status?.pending > 0) {
        indicator.classList.add('syncing');
        text.textContent = `Синхронізація: ${status.pending}`;
    } else {
        text.textContent = 'Підключено';
    }
}
