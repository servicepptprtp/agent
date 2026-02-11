const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    // Auth
    login: (username, password) => ipcRenderer.invoke('auth:login', { username, password }),

    // Communities
    listCommunities: (token) => ipcRenderer.invoke('communities:list', { token }),

    // Templates
    listTemplates: (token) => ipcRenderer.invoke('templates:list', { token }),
    downloadTemplate: (token, templateId, displayName) => ipcRenderer.invoke('templates:download', { token, templateId, displayName }),

    // Files
    listFiles: (token) => ipcRenderer.invoke('files:list', { token }),
    createFile: (token, displayName, templateId, villageId, filePath) =>
        ipcRenderer.invoke('files:create', { token, displayName, templateId, villageId, filePath }),
    openFile: (filePath) => ipcRenderer.invoke('files:open', { filePath }),
    showInFolder: (filePath) => ipcRenderer.invoke('files:showInFolder', { filePath }),
    getLocalPath: (fileId) => ipcRenderer.invoke('files:getLocalPath', { fileId }),
    uploadToGDrive: (token, fileId) => ipcRenderer.invoke('gdrive:upload', { token, fileId }),
    resolveGDrive: (token, fileId) => ipcRenderer.invoke('gdrive:resolve', { token, fileId }),
    uploadToGDriveResolved: (token, fileId, folderIds) =>
        ipcRenderer.invoke('gdrive:uploadResolved', { token, fileId, folderIds }),

    // Backups
    listBackups: (token, fileId) => ipcRenderer.invoke('backups:list', { token, fileId }),
    uploadBackup: (token, fileId, filePath, source) =>
        ipcRenderer.invoke('backups:upload', { token, fileId, filePath, source }),
    downloadBackup: (token, fileId, backupId) =>
        ipcRenderer.invoke('backups:download', { token, fileId, backupId }),

    // Auto-save
    startAutoSave: (token, fileId, filePath) =>
        ipcRenderer.invoke('autosave:start', { token, fileId, filePath }),
    stopAutoSave: (fileId) => ipcRenderer.invoke('autosave:stop', { fileId }),

    // Cleanup
    cleanupLocal: () => ipcRenderer.invoke('cleanup:local'),

    // Heartbeat
    startHeartbeat: (token) => ipcRenderer.invoke('heartbeat:start', { token }),
    stopHeartbeat: () => ipcRenderer.invoke('heartbeat:stop'),

    // Sync
    startSync: (token) => ipcRenderer.invoke('sync:start', { token }),
    stopSync: () => ipcRenderer.invoke('sync:stop'),
    getSyncStatus: () => ipcRenderer.invoke('sync:status'),
    getLocalPendingFiles: () => ipcRenderer.invoke('sync:getLocalFiles'),
    onSyncStatus: (callback) => ipcRenderer.on('sync:status', (event, data) => callback(data)),

    // Manual file pick
    pickLocalFile: () => ipcRenderer.invoke('files:pickLocal'),

    // Events from main process
    onAutoSaveDone: (callback) => ipcRenderer.on('autosave:done', (event, data) => callback(data)),
    onAutoSaveError: (callback) => ipcRenderer.on('autosave:error', (event, data) => callback(data)),

    // Window controls
    minimize: () => ipcRenderer.invoke('window:minimize'),
    maximize: () => ipcRenderer.invoke('window:maximize'),
    close: () => ipcRenderer.invoke('window:close')
});
