const { app, BrowserWindow, ipcMain, shell, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');
const http = require('http');

// ─── Config ──────────────────────────────────────────
const API_URL = process.env.API_URL || 'https://api.kozak.team/api';
const LOCAL_DATA_DIR = path.join(app.getPath('userData'), 'local-data');
const LOCAL_BACKUPS_DIR = path.join(LOCAL_DATA_DIR, 'backups');
const LOCAL_FILES_DIR = path.join(LOCAL_DATA_DIR, 'files');
const LOCAL_TEMPLATES_DIR = path.join(LOCAL_DATA_DIR, 'templates');
const SYNC_QUEUE_PATH = path.join(LOCAL_DATA_DIR, 'sync-queue.json');
const LOCAL_INDEX_PATH = path.join(LOCAL_DATA_DIR, 'local-index.json');
const TEMPLATE_CACHE_PATH = path.join(LOCAL_DATA_DIR, 'templates-cache.json');

let mainWindow;
let autoSaveIntervals = {}; // fileId -> intervalId
let heartbeatInterval = null;
let syncInterval = null;
let syncToken = null;
let lastSyncStatus = { online: false, pending: 0 };

// Activity tracking for heartbeat
const activityState = {
    activeDistributions: [], // [{ fileId, displayName, startedAt }]
    lastBackupAt: null,
    lastBackupFileId: null
};

// ─── Ensure directories ─────────────────────────────
function ensureDirs() {
    [LOCAL_DATA_DIR, LOCAL_BACKUPS_DIR, LOCAL_FILES_DIR, LOCAL_TEMPLATES_DIR].forEach(dir => {
        fs.mkdirSync(dir, { recursive: true });
    });
}

function readJson(filePath, fallback) {
    try {
        if (!fs.existsSync(filePath)) return fallback;
        return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
    } catch {
        return fallback;
    }
}

function writeJson(filePath, data) {
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2));
}

function getSyncQueue() {
    return readJson(SYNC_QUEUE_PATH, { pendingFiles: [], pendingBackups: [] });
}

function saveSyncQueue(queue) {
    writeJson(SYNC_QUEUE_PATH, queue);
}

function getLocalIndex() {
    return readJson(LOCAL_INDEX_PATH, { fileMap: {} });
}

function saveLocalIndex(index) {
    writeJson(LOCAL_INDEX_PATH, index);
}

function setLocalPath(fileId, filePath) {
    const index = getLocalIndex();
    index.fileMap[String(fileId)] = filePath;
    saveLocalIndex(index);
}

function getLocalPathFromIndex(fileId) {
    const index = getLocalIndex();
    return index.fileMap[String(fileId)] || null;
}

function getTemplateCache() {
    return readJson(TEMPLATE_CACHE_PATH, { templates: [] });
}

function saveTemplateCache(cache) {
    writeJson(TEMPLATE_CACHE_PATH, cache);
}

function getPendingCount() {
    const queue = getSyncQueue();
    return (queue.pendingFiles?.length || 0) + (queue.pendingBackups?.length || 0);
}

function notifySyncStatus(onlineOverride = null) {
    const pending = getPendingCount();
    const online = onlineOverride === null ? lastSyncStatus.online : onlineOverride;
    const next = { online, pending };
    if (next.online !== lastSyncStatus.online || next.pending !== lastSyncStatus.pending) {
        lastSyncStatus = next;
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('sync:status', next);
        }
    }
}

async function checkOnline(token) {
    try {
        const res = await apiRequest('/heartbeat', { method: 'POST', token, json: {} });
        return res.status === 200;
    } catch {
        return false;
    }
}

async function processSyncQueue() {
    if (!syncToken) return;
    const online = await checkOnline(syncToken);
    notifySyncStatus(online);
    if (!online) return;

    const queue = getSyncQueue();

    // 1) Sync pending files (created offline)
    const remainingFiles = [];
    for (const entry of queue.pendingFiles || []) {
        try {
            const res = await uploadFileToAPI('/files', entry.filePath, {
                display_name: entry.display_name,
                template_id: entry.template_id || '',
                village_id: entry.village_id || ''
            }, syncToken);

            if (res.status === 201 || res.status === 200) {
                const newId = res.data?.id;
                if (newId) {
                    setLocalPath(newId, entry.filePath);
                    // Re-map pending backups linked to temp id
                    const tempKey = `temp:${entry.temp_id}`;
                    queue.pendingBackups = (queue.pendingBackups || []).map(b => {
                        if (b.fileKey === tempKey) {
                            return { ...b, fileKey: `server:${newId}` };
                        }
                        return b;
                    });
                }
            } else {
                remainingFiles.push(entry);
            }
        } catch {
            remainingFiles.push(entry);
        }
    }
    queue.pendingFiles = remainingFiles;

    // 2) Sync pending backups
    const remainingBackups = [];
    for (const backup of queue.pendingBackups || []) {
        if (!backup.fileKey || !backup.fileKey.startsWith('server:')) {
            remainingBackups.push(backup);
            continue;
        }
        const fileId = backup.fileKey.replace('server:', '');
        try {
            const res = await uploadFileToAPI(`/backups/${fileId}`, backup.backupPath, {
                source: backup.source || 'auto'
            }, syncToken);

            if (res.status === 201 || res.status === 200) {
                if (backup.backupPath && fs.existsSync(backup.backupPath)) {
                    try { fs.unlinkSync(backup.backupPath); } catch { /* ignore */ }
                }
            } else {
                remainingBackups.push(backup);
            }
        } catch {
            remainingBackups.push(backup);
        }
    }
    queue.pendingBackups = remainingBackups;

    saveSyncQueue(queue);
    notifySyncStatus(true);
}

function ensureLocalCopy(originalPath, displayName) {
    const ext = path.extname(originalPath) || '.xlsb';
    const safeName = (displayName || path.basename(originalPath, ext)).replace(/[<>:"/\\|?*]/g, '_');
    const localPath = path.join(LOCAL_FILES_DIR, `${safeName}_${Date.now()}${ext}`);
    fs.copyFileSync(originalPath, localPath);
    return localPath;
}

// ─── Create Window ──────────────────────────────────
function createWindow() {
    ensureDirs();

    mainWindow = new BrowserWindow({
        width: 1100,
        height: 750,
        minWidth: 900,
        minHeight: 600,
        frame: false,
        titleBarStyle: 'hidden',
        titleBarOverlay: {
            color: '#0f1117',
            symbolColor: '#8b8fa3',
            height: 36
        },
        backgroundColor: '#0f1117',
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        },
        icon: path.join(__dirname, 'icon.ico')
    });

    mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ─── API Helper ─────────────────────────────────────
function apiRequest(endpoint, options = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(API_URL + endpoint);
        const isHttps = url.protocol === 'https:';
        const transport = isHttps ? https : http;

        const reqOptions = {
            hostname: url.hostname,
            port: url.port,
            path: url.pathname + url.search,
            method: options.method || 'GET',
            headers: { ...options.headers }
        };

        if (options.token) {
            reqOptions.headers['Authorization'] = `Bearer ${options.token}`;
        }

        if (options.json) {
            const body = JSON.stringify(options.json);
            reqOptions.headers['Content-Type'] = 'application/json';
            reqOptions.headers['Content-Length'] = Buffer.byteLength(body);
        }

        const req = transport.request(reqOptions, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                const buffer = Buffer.concat(chunks);
                const contentType = res.headers['content-type'] || '';
                if (contentType.includes('json')) {
                    try {
                        resolve({ status: res.statusCode, data: JSON.parse(buffer.toString()), buffer });
                    } catch {
                        resolve({ status: res.statusCode, data: buffer.toString(), buffer });
                    }
                } else {
                    resolve({ status: res.statusCode, data: null, buffer });
                }
            });
        });

        req.on('error', reject);

        if (options.json) {
            req.write(JSON.stringify(options.json));
        } else if (options.formData) {
            // Multipart form data for file upload
            const boundary = '----FormBoundary' + Date.now().toString(36);
            reqOptions.headers['Content-Type'] = `multipart/form-data; boundary=${boundary}`;

            // We'll handle this differently
            const parts = [];
            for (const [key, value] of Object.entries(options.formData)) {
                if (typeof value === 'string') {
                    parts.push(
                        `--${boundary}\r\n` +
                        `Content-Disposition: form-data; name="${key}"\r\n\r\n` +
                        `${value}\r\n`
                    );
                }
            }
            // File part
            if (options.filePath && options.fileFieldName) {
                const fileName = path.basename(options.filePath);
                const fileContent = fs.readFileSync(options.filePath);
                const fileHeader =
                    `--${boundary}\r\n` +
                    `Content-Disposition: form-data; name="${options.fileFieldName}"; filename="${fileName}"\r\n` +
                    `Content-Type: application/octet-stream\r\n\r\n`;
                const ending = `\r\n--${boundary}--\r\n`;

                const headerBuf = Buffer.from(parts.join('') + fileHeader, 'utf-8');
                const endBuf = Buffer.from(ending, 'utf-8');
                const body = Buffer.concat([headerBuf, fileContent, endBuf]);

                req.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`);
                req.setHeader('Content-Length', body.length);
                req.write(body);
            } else {
                const body = parts.join('') + `--${boundary}--\r\n`;
                req.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`);
                req.write(body);
            }
        }

        req.end();
    });
}

// Simpler file upload with FormData-like approach using multipart
function uploadFileToAPI(endpoint, filePath, fields, token) {
    return new Promise((resolve, reject) => {
        const url = new URL(API_URL + endpoint);
        const transport = url.protocol === 'https:' ? https : http;
        const boundary = '----FormBoundary' + Date.now().toString(36) + Math.random().toString(36);

        let bodyParts = [];

        // Add text fields
        for (const [key, value] of Object.entries(fields || {})) {
            bodyParts.push(Buffer.from(
                `--${boundary}\r\n` +
                `Content-Disposition: form-data; name="${key}"\r\n\r\n` +
                `${value}\r\n`
            ));
        }

        // Add file
        const fileName = path.basename(filePath);
        const fileContent = fs.readFileSync(filePath);
        bodyParts.push(Buffer.from(
            `--${boundary}\r\n` +
            `Content-Disposition: form-data; name="file"; filename="${fileName}"\r\n` +
            `Content-Type: application/octet-stream\r\n\r\n`
        ));
        bodyParts.push(fileContent);
        bodyParts.push(Buffer.from(`\r\n--${boundary}--\r\n`));

        const body = Buffer.concat(bodyParts);

        const req = transport.request({
            hostname: url.hostname,
            port: url.port,
            path: url.pathname,
            method: 'POST',
            headers: {
                'Content-Type': `multipart/form-data; boundary=${boundary}`,
                'Content-Length': body.length,
                'Authorization': `Bearer ${token}`
            }
        }, (res) => {
            const chunks = [];
            res.on('data', chunk => chunks.push(chunk));
            res.on('end', () => {
                try {
                    resolve({ status: res.statusCode, data: JSON.parse(Buffer.concat(chunks).toString()) });
                } catch {
                    resolve({ status: res.statusCode, data: Buffer.concat(chunks).toString() });
                }
            });
        });

        req.on('error', reject);
        req.write(body);
        req.end();
    });
}

// ─── IPC Handlers ───────────────────────────────────

// Auth
ipcMain.handle('auth:login', async (event, { username, password }) => {
    try {
        const res = await apiRequest('/auth/login', {
            method: 'POST',
            json: { username, password }
        });
        return res;
    } catch (err) {
        return { status: 500, data: { error: 'Помилка з\'єднання з сервером' } };
    }
});

// Communities (for village selector)
ipcMain.handle('communities:list', async (event, { token }) => {
    try {
        const res = await apiRequest('/communities', { token });
        return res;
    } catch (err) {
        return { status: 500, data: { error: 'Помилка' } };
    }
});

// Templates
ipcMain.handle('templates:list', async (event, { token }) => {
    try {
        const res = await apiRequest('/templates', { token });
        if (res.status === 200 && Array.isArray(res.data) && res.data.length > 0) {
            // Cache latest template
            const latest = res.data[0];
            try {
                const dl = await apiRequest(`/templates/${latest.id}/download`, { token });
                if (dl.status === 200 && dl.buffer) {
                    const ext = '.xlsb';
                    const safeName = (latest.name || `template_${latest.id}`).replace(/[<>:"/\\|?*]/g, '_');
                    const localPath = path.join(LOCAL_TEMPLATES_DIR, `${safeName}_${latest.id}${ext}`);
                    fs.writeFileSync(localPath, dl.buffer);

                    const cache = getTemplateCache();
                    const filtered = (cache.templates || []).filter(t => t.id !== latest.id);
                    filtered.unshift({
                        id: latest.id,
                        name: latest.name,
                        localPath,
                        cachedAt: new Date().toISOString()
                    });
                    cache.templates = filtered.slice(0, 5);
                    saveTemplateCache(cache);
                }
            } catch { /* ignore cache errors */ }
        }
        return res;
    } catch (err) {
        const cache = getTemplateCache();
        if (cache.templates && cache.templates.length > 0) {
            return { status: 200, data: cache.templates, offline: true };
        }
        return { status: 500, data: { error: 'Помилка' } };
    }
});

ipcMain.handle('templates:download', async (event, { token, templateId, displayName }) => {
    try {
        const res = await apiRequest(`/templates/${templateId}/download`, { token });
        if (res.status === 200) {
            const ext = '.xlsb';
            const safeName = (displayName || `template_${templateId}`).replace(/[<>:"/\\|?*]/g, '_');
            const localPath = path.join(LOCAL_FILES_DIR, `${safeName}${ext}`);
            fs.writeFileSync(localPath, res.buffer);
            return { status: 200, filePath: localPath };
        }
        return { status: res.status, data: res.data };
    } catch (err) {
        // Fallback to cached template
        const cache = getTemplateCache();
        const cached = (cache.templates || []).find(t => String(t.id) === String(templateId));
        if (cached && cached.localPath && fs.existsSync(cached.localPath)) {
            const ext = path.extname(cached.localPath) || '.xlsb';
            const safeName = (displayName || `template_${templateId}`).replace(/[<>:"/\\|?*]/g, '_');
            const localPath = path.join(LOCAL_FILES_DIR, `${safeName}${ext}`);
            fs.copyFileSync(cached.localPath, localPath);
            return { status: 200, filePath: localPath, offline: true };
        }
        return { status: 500, data: { error: 'Помилка завантаження' } };
    }
});

// Files
ipcMain.handle('files:list', async (event, { token }) => {
    try {
        const res = await apiRequest('/files', { token });
        return res;
    } catch (err) {
        return { status: 500, data: { error: 'Помилка' } };
    }
});

ipcMain.handle('files:create', async (event, { token, displayName, templateId, villageId, filePath }) => {
    try {
        const res = await uploadFileToAPI('/files', filePath, {
            display_name: displayName,
            template_id: templateId || '',
            village_id: villageId || ''
        }, token);

        // Track active distribution
        if (res.status === 201 || res.status === 200) {
            const fileId = res.data?.id || res.data?.fileId;
            activityState.activeDistributions.push({
                fileId: fileId,
                displayName: displayName,
                startedAt: new Date().toISOString()
            });
        }

        if (res.status === 201 || res.status === 200) {
            const fileId = res.data?.id || res.data?.fileId;
            if (fileId) setLocalPath(fileId, filePath);
        }

        return res;
    } catch (err) {
        // Offline fallback: queue file for sync
        const localPath = ensureLocalCopy(filePath, displayName);
        const queue = getSyncQueue();
        const tempId = Date.now();
        queue.pendingFiles = queue.pendingFiles || [];
        queue.pendingFiles.push({
            temp_id: tempId,
            display_name: displayName,
            template_id: templateId || null,
            village_id: villageId || null,
            filePath: localPath,
            created_at: new Date().toISOString()
        });
        saveSyncQueue(queue);
        notifySyncStatus(null);

        return { status: 202, data: { localId: `local_${tempId}`, offline: true, filePath: localPath } };
    }
});

// Upload to Google Drive
ipcMain.handle('gdrive:upload', async (event, { token, fileId }) => {
    try {
        const res = await apiRequest(`/gdrive/upload/${fileId}`, {
            method: 'POST',
            token,
            json: {}
        });
        return res;
    } catch (err) {
        return { status: 500, data: { error: 'Помилка відправки на Google Drive' } };
    }
});

ipcMain.handle('gdrive:resolve', async (event, { token, fileId }) => {
    try {
        const res = await apiRequest(`/gdrive/resolve/${fileId}`, { token });
        return res;
    } catch (err) {
        return { status: 500, data: { error: 'Помилка пошуку папки' } };
    }
});

ipcMain.handle('gdrive:uploadResolved', async (event, { token, fileId, folderIds }) => {
    try {
        const res = await apiRequest(`/gdrive/upload/${fileId}`, {
            method: 'POST',
            token,
            json: { folderIds }
        });
        return res;
    } catch (err) {
        return { status: 500, data: { error: 'Помилка відправки на Google Drive' } };
    }
});

// Open file in Excel
ipcMain.handle('files:open', async (event, { filePath }) => {
    try {
        await shell.openPath(filePath);
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
});

// Show file in Explorer
ipcMain.handle('files:showInFolder', async (event, { filePath }) => {
    try {
        shell.showItemInFolder(filePath);
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message };
    }
});

// Backups
ipcMain.handle('backups:list', async (event, { token, fileId }) => {
    try {
        const res = await apiRequest(`/backups/${fileId}`, { token });
        return res;
    } catch (err) {
        return { status: 500, data: { error: 'Помилка' } };
    }
});

ipcMain.handle('backups:upload', async (event, { token, fileId, filePath, source }) => {
    try {
        const res = await uploadFileToAPI(`/backups/${fileId}`, filePath, {
            source: source || 'auto'
        }, token);
        return res;
    } catch (err) {
        return { status: 500, data: { error: 'Помилка завантаження бекапу' } };
    }
});

ipcMain.handle('backups:download', async (event, { token, fileId, backupId }) => {
    try {
        const res = await apiRequest(`/backups/${fileId}/${backupId}/download`, { token });
        if (res.status === 200) {
            const localPath = path.join(LOCAL_FILES_DIR, `restore_${fileId}_${backupId}_${Date.now()}.xlsb`);
            fs.writeFileSync(localPath, res.buffer);
            setLocalPath(fileId, localPath);
            return { status: 200, filePath: localPath };
        }
        return { status: res.status, data: res.data };
    } catch (err) {
        return { status: 500, data: { error: 'Помилка' } };
    }
});

// Auto-save: start periodic backup for a file
ipcMain.handle('autosave:start', async (event, { token, fileId, filePath }) => {
    // Clear existing if any
    if (autoSaveIntervals[fileId]) {
        clearInterval(autoSaveIntervals[fileId]);
    }

    // Save every 5 minutes
    autoSaveIntervals[fileId] = setInterval(async () => {
        try {
            if (!fs.existsSync(filePath)) return;

            // Local backup
            const backupName = `backup_${fileId}_${Date.now()}.xlsb`;
            const localBackupPath = path.join(LOCAL_BACKUPS_DIR, backupName);
            fs.copyFileSync(filePath, localBackupPath);

            const queue = getSyncQueue();

            // Upload to server or queue if offline
            if (String(fileId).startsWith('local_')) {
                const tempId = String(fileId).replace('local_', '');
                queue.pendingBackups = queue.pendingBackups || [];
                queue.pendingBackups.push({
                    fileKey: `temp:${tempId}`,
                    backupPath: localBackupPath,
                    source: 'auto',
                    created_at: new Date().toISOString()
                });
                saveSyncQueue(queue);
                notifySyncStatus(null);
            } else {
                try {
                    await uploadFileToAPI(`/backups/${fileId}`, filePath, { source: 'auto' }, token);
                } catch (err) {
                    queue.pendingBackups = queue.pendingBackups || [];
                    queue.pendingBackups.push({
                        fileKey: `server:${fileId}`,
                        backupPath: localBackupPath,
                        source: 'auto',
                        created_at: new Date().toISOString()
                    });
                    saveSyncQueue(queue);
                    notifySyncStatus(null);
                }
            }

            // Track last backup
            activityState.lastBackupAt = new Date().toISOString();
            activityState.lastBackupFileId = fileId;

            // Notify renderer
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('autosave:done', { fileId, timestamp: new Date().toISOString() });
            }
        } catch (err) {
            console.error('Auto-save error:', err);
            if (mainWindow && !mainWindow.isDestroyed()) {
                mainWindow.webContents.send('autosave:error', { fileId, error: err.message });
            }
        }
    }, 5 * 60 * 1000); // 5 minutes

    return { success: true };
});

ipcMain.handle('autosave:stop', async (event, { fileId }) => {
    if (autoSaveIntervals[fileId]) {
        clearInterval(autoSaveIntervals[fileId]);
        delete autoSaveIntervals[fileId];
    }
    return { success: true };
});

// Heartbeat: send every 30 seconds to keep connection alive
ipcMain.handle('heartbeat:start', async (event, { token }) => {
    if (heartbeatInterval) clearInterval(heartbeatInterval);

    const sendBeat = async () => {
        try {
            await apiRequest('/heartbeat', {
                method: 'POST',
                token,
                json: {
                    activeDistributions: activityState.activeDistributions,
                    lastBackupAt: activityState.lastBackupAt,
                    lastBackupFileId: activityState.lastBackupFileId
                }
            });
        } catch (err) {
            console.error('Heartbeat error:', err.message);
        }
    };

    sendBeat(); // send immediately
    heartbeatInterval = setInterval(sendBeat, 30 * 1000);
    return { success: true };
});

ipcMain.handle('heartbeat:stop', async () => {
    if (heartbeatInterval) {
        clearInterval(heartbeatInterval);
        heartbeatInterval = null;
    }
    return { success: true };
});

// Local backup cleanup (delete older than 1 day)
ipcMain.handle('cleanup:local', async () => {
    try {
        const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
        const files = fs.readdirSync(LOCAL_BACKUPS_DIR);
        let deleted = 0;
        for (const file of files) {
            const filePath = path.join(LOCAL_BACKUPS_DIR, file);
            const stat = fs.statSync(filePath);
            if (stat.mtimeMs < oneDayAgo) {
                fs.unlinkSync(filePath);
                deleted++;
            }
        }
        return { deleted };
    } catch (err) {
        return { error: err.message };
    }
});

// Get local file path for a distribution file
ipcMain.handle('files:getLocalPath', async (event, { fileId }) => {
    const fromIndex = getLocalPathFromIndex(fileId);
    if (fromIndex && fs.existsSync(fromIndex)) return { filePath: fromIndex };

    try {
        const files = fs.readdirSync(LOCAL_FILES_DIR);
        const match = files.filter(f => f.includes(`_${fileId}_`) || f.startsWith(`file_${fileId}_`));
        if (match.length > 0) {
            return { filePath: path.join(LOCAL_FILES_DIR, match[match.length - 1]) };
        }
    } catch { /* ignore */ }

    return { filePath: null };
});

ipcMain.handle('files:pickLocal', async () => {
    const result = await dialog.showOpenDialog({
        title: 'Оберіть файл Excel',
        properties: ['openFile'],
        filters: [{ name: 'Excel', extensions: ['xlsb', 'xlsx', 'xls'] }]
    });
    if (result.canceled || !result.filePaths?.length) {
        return { canceled: true };
    }
    return { canceled: false, filePath: result.filePaths[0] };
});

ipcMain.handle('sync:start', async (event, { token }) => {
    syncToken = token;
    if (syncInterval) clearInterval(syncInterval);
    await processSyncQueue();
    syncInterval = setInterval(processSyncQueue, 30 * 1000);
    return { success: true };
});

ipcMain.handle('sync:stop', async () => {
    syncToken = null;
    if (syncInterval) {
        clearInterval(syncInterval);
        syncInterval = null;
    }
    return { success: true };
});

ipcMain.handle('sync:status', async () => {
    return { online: lastSyncStatus.online, pending: getPendingCount() };
});

ipcMain.handle('sync:getLocalFiles', async () => {
    const queue = getSyncQueue();
    return (queue.pendingFiles || []).map(p => ({
        id: `local_${p.temp_id}`,
        display_name: p.display_name,
        created_at: p.created_at,
        localPath: p.filePath,
        local: true
    }));
});

// Window controls
ipcMain.handle('window:minimize', () => mainWindow.minimize());
ipcMain.handle('window:maximize', () => {
    if (mainWindow.isMaximized()) mainWindow.unmaximize();
    else mainWindow.maximize();
});
ipcMain.handle('window:close', () => mainWindow.close());

// Run local cleanup on startup
ensureDirs();
setTimeout(() => {
    const oneDayAgo = Date.now() - 24 * 60 * 60 * 1000;
    try {
        const files = fs.readdirSync(LOCAL_BACKUPS_DIR);
        for (const file of files) {
            const fp = path.join(LOCAL_BACKUPS_DIR, file);
            const stat = fs.statSync(fp);
            if (stat.mtimeMs < oneDayAgo) fs.unlinkSync(fp);
        }
    } catch (e) { /* ignore */ }
}, 5000);
