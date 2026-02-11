const express = require('express');
const { google } = require('googleapis');
const path = require('path');
const fs = require('fs');
const { verifyToken } = require('../middleware/auth');

// Ukrainian month names for folder matching
const UA_MONTHS = [
    'Січень', 'Лютий', 'Березень', 'Квітень', 'Травень', 'Червень',
    'Липень', 'Серпень', 'Вересень', 'Жовтень', 'Листопад', 'Грудень'
];

const PARENT_FOLDER_ID = '1cOmwbdqNap8beoBjT31tVhI1K3CMmIr6';
const SHARED_DRIVE_ID = process.env.GDRIVE_SHARED_DRIVE_ID || '0AGk4Wm66KG20Uk9PVA';

module.exports = function (db) {
    const router = express.Router();

    // ─── Google Drive auth ───────────────────────────────
    function getDriveClient() {
        const credPath = path.join(__dirname, '..', 'credentials.json');
        const creds = JSON.parse(fs.readFileSync(credPath, 'utf-8'));

        const auth = new google.auth.GoogleAuth({
            credentials: creds,
            scopes: ['https://www.googleapis.com/auth/drive']
        });

        return google.drive({ version: 'v3', auth });
    }

    // ─── Find subfolder by name (partial match) ──────────
    async function listFolders(drive, parentId) {
        const listOptions = {
            q: `'${parentId}' in parents AND mimeType = 'application/vnd.google-apps.folder' AND trashed = false`,
            fields: 'files(id, name)',
            pageSize: 200,
            supportsAllDrives: true,
            includeItemsFromAllDrives: true
        };
        if (SHARED_DRIVE_ID) {
            listOptions.corpora = 'drive';
            listOptions.driveId = SHARED_DRIVE_ID;
        }
        const res = await drive.files.list(listOptions);
        console.log(`[GDrive] listFolders parent=${parentId} drive=${SHARED_DRIVE_ID || 'auto'} count=${res.data.files?.length || 0}`);
        return res.data.files || [];
    }

    function normalizeName(name) {
        return (name || '')
            .toLowerCase()
            .replace(/[^a-zа-яіїє0-9]+/gi, '')
            .trim();
    }

    function scoreMonthFolder(name, monthNum, monthName, year) {
        const lower = (name || '').toLowerCase();
        let score = 0;
        if (lower.includes(String(year))) score += 3;
        if (lower.includes(monthName.toLowerCase())) score += 3;
        if (lower.includes(monthNum)) score += 2;
        if (lower.startsWith(monthNum)) score += 1;
        return score;
    }

    async function findMonthFolderHeuristic(drive, parentId, monthNum, monthName, year) {
        const folders = await listFolders(drive, parentId);
        let best = null;
        let bestScore = -1;
        for (const f of folders) {
            const score = scoreMonthFolder(f.name, monthNum, monthName, year);
            if (score > bestScore) {
                bestScore = score;
                best = f;
            }
        }
        if (best && bestScore > 0) {
            return { folder: best, matchType: 'heuristic', candidates: [best] };
        }
        return { folder: null, matchType: 'none', candidates: [] };
    }

    async function findFolderAdvanced(drive, parentId, searchNames) {
        const folders = await listFolders(drive, parentId);
        const names = Array.isArray(searchNames) ? searchNames : [searchNames];

        console.log(`[GDrive] findFolderAdvanced parent=${parentId} search=${names.join(' | ')}`);

        // Exact match
        for (const n of names) {
            const exact = folders.find(f => f.name === n);
            if (exact) return { folder: exact, matchType: 'exact', candidates: [exact] };
        }

        // Contains match
        for (const n of names) {
            const contains = folders.find(f => f.name.includes(n));
            if (contains) return { folder: contains, matchType: 'contains', candidates: [contains] };
        }

        // Fuzzy normalize match
        const normalizedSearches = names.map(n => normalizeName(n));
        let best = null;
        let bestScore = -1;
        const candidates = [];

        for (const f of folders) {
            const norm = normalizeName(f.name);
            for (const s of normalizedSearches) {
                if (!s) continue;
                if (norm === s || norm.includes(s) || s.includes(norm)) {
                    const score = Math.min(norm.length, s.length);
                    if (score > bestScore) {
                        bestScore = score;
                        best = f;
                    }
                    candidates.push(f);
                }
            }
        }

        if (best) {
            console.log(`[GDrive] findFolderAdvanced fuzzy match: ${best.name}`);
            return { folder: best, matchType: 'fuzzy', candidates };
        }
        return { folder: null, matchType: 'none', candidates: [] };
    }

    // ─── Create folder if not found ──────────────────────
    async function findOrCreateFolder(drive, parentId, folderName) {
        let folder = await findFolderAdvanced(drive, parentId, folderName);
        if (folder?.folder) return folder.folder;

        // Create the folder
        const res = await drive.files.create({
            requestBody: {
                name: folderName,
                mimeType: 'application/vnd.google-apps.folder',
                parents: [parentId]
            },
            fields: 'id, name',
            supportsAllDrives: true
        });

        return res.data;
    }

    async function resolveFolders(drive, file, allowCreate = false) {
        const now = new Date();
        const monthNum = String(now.getMonth() + 1).padStart(2, '0');
        const monthName = UA_MONTHS[now.getMonth()];
        const year = now.getFullYear();
        const monthSearch = `${monthNum}. ${monthName} ${year}`;
        const monthAlt = [`${monthName} ${year}`, `${monthNum} ${monthName} ${year}`];

        console.log(`[GDrive] resolveFolders fileId=${file.id} community=${file.community_name} village=${file.village_name} drive=${SHARED_DRIVE_ID || 'auto'}`);
        console.log(`[GDrive] month search: ${monthSearch} | alt: ${monthAlt.join(' | ')}`);

        let monthRes = await findFolderAdvanced(drive, PARENT_FOLDER_ID, [monthSearch, ...monthAlt]);
        if (!monthRes.folder) {
            monthRes = await findMonthFolderHeuristic(drive, PARENT_FOLDER_ID, monthNum, monthName, year);
        }
        if (monthRes.folder) {
            console.log(`[GDrive] month folder: ${monthRes.folder.name} (${monthRes.matchType})`);
        }
        if (!monthRes.folder) {
            const all = await listFolders(drive, PARENT_FOLDER_ID);
            const suggestions = all.map(f => f.name).slice(0, 30);
            return {
                error: `Не знайдено папку місяця "${monthSearch}" на Google Drive`,
                suggestions
            };
        }

        if (!file.community_name) {
            return { error: 'Файл не прив\'язаний до громади' };
        }

        let communityRes = await findFolderAdvanced(drive, monthRes.folder.id, file.community_name);
        let communityFolder = communityRes.folder;
        let communityMatch = communityRes.matchType;
        if (!communityFolder && allowCreate) {
            communityFolder = await findOrCreateFolder(drive, monthRes.folder.id, file.community_name);
            communityMatch = 'created';
        }
        if (communityFolder) {
            console.log(`[GDrive] community folder: ${communityFolder.name} (${communityMatch})`);
        }
        if (!communityFolder) {
                const communityFolders = await listFolders(drive, monthRes.folder.id);
                return {
                    error: `Не знайдено папку громади "${file.community_name}"`,
                monthFolder: { id: monthRes.folder.id, name: monthRes.folder.name },
                communitySuggestions: communityFolders.map(f => ({ id: f.id, name: f.name })).slice(0, 50)
                };
        }

        if (!file.village_name) {
            return { error: 'Файл не прив\'язаний до села' };
        }

        let villageRes = await findFolderAdvanced(drive, communityFolder.id, file.village_name);
        let villageFolder = villageRes.folder;
        let villageMatch = villageRes.matchType;
        if (!villageFolder && allowCreate) {
            villageFolder = await findOrCreateFolder(drive, communityFolder.id, file.village_name);
            villageMatch = 'created';
        }
        if (villageFolder) {
            console.log(`[GDrive] village folder: ${villageFolder.name} (${villageMatch})`);
        }
        if (!villageFolder) {
            return { error: `Не знайдено папку села "${file.village_name}"` };
        }

        const needsConfirmation = [monthRes.matchType, communityMatch, villageMatch].some(t => t === 'contains' || t === 'fuzzy');

        return {
            monthFolder: { id: monthRes.folder.id, name: monthRes.folder.name, matchType: monthRes.matchType },
            communityFolder: { id: communityFolder.id, name: communityFolder.name, matchType: communityMatch },
            villageFolder: { id: villageFolder.id, name: villageFolder.name, matchType: villageMatch },
            needsConfirmation
        };
    }

    // ─── Resolve folders for confirmation ───────────────
    router.get('/resolve/:fileId', verifyToken, async (req, res) => {
        try {
            const fileId = parseInt(req.params.fileId);

            const file = db.prepare(`
                SELECT df.*, v.name AS village_name, v.community_id,
                       c.name AS community_name
                FROM distribution_files df
                LEFT JOIN villages v ON df.village_id = v.id
                LEFT JOIN communities c ON v.community_id = c.id
                WHERE df.id = ?
            `).get(fileId);

            if (!file) {
                return res.status(404).json({ error: 'Файл не знайдено' });
            }

            if (file.user_id !== req.user.id && req.user.role !== 'admin') {
                return res.status(403).json({ error: 'Доступ заборонено' });
            }

            const drive = getDriveClient();
            const resolved = await resolveFolders(drive, file, false);
            if (resolved.error) {
                return res.status(404).json({ ...resolved });
            }

            res.json(resolved);
        } catch (err) {
            console.error('[GDrive] Resolve error:', err);
            res.status(500).json({ error: 'Помилка пошуку папки', details: err.message });
        }
    });

    // ─── Upload file to Google Drive ─────────────────────
    // POST /api/gdrive/upload/:fileId
    router.post('/upload/:fileId', verifyToken, async (req, res) => {
        try {
            const fileId = parseInt(req.params.fileId);

            // Get file info from DB
            const file = db.prepare(`
                SELECT df.*, v.name AS village_name, v.community_id,
                       c.name AS community_name
                FROM distribution_files df
                LEFT JOIN villages v ON df.village_id = v.id
                LEFT JOIN communities c ON v.community_id = c.id
                WHERE df.id = ?
            `).get(fileId);

            if (!file) {
                return res.status(404).json({ error: 'Файл не знайдено' });
            }

            // Check ownership or admin
            if (file.user_id !== req.user.id && req.user.role !== 'admin') {
                return res.status(403).json({ error: 'Доступ заборонено' });
            }

            // Get latest backup to find the actual file
            const backup = db.prepare(
                'SELECT * FROM backups WHERE file_id = ? ORDER BY created_at DESC LIMIT 1'
            ).get(fileId);

            if (!backup) {
                return res.status(404).json({ error: 'Немає бекапів файлу для відправки' });
            }

            const uploadDir = path.join(__dirname, '..', 'uploads', 'files');
            const filePath = path.join(uploadDir, backup.filename);

            if (!fs.existsSync(filePath)) {
                return res.status(404).json({ error: 'Файл бекапу не знайдено на диску' });
            }

            // Initialize Drive
            const drive = getDriveClient();

            let monthFolder;
            let communityFolder;
            let villageFolder;

            const folderIds = req.body?.folderIds || {};
            const hasAnyOverride = !!(folderIds.monthId || folderIds.communityId || folderIds.villageId);

            if (hasAnyOverride) {
                if (folderIds.monthId) {
                    monthFolder = { id: folderIds.monthId };
                } else {
                    const resolvedMonth = await resolveFolders(drive, file, false);
                    if (resolvedMonth.error) {
                        return res.status(404).json({ error: resolvedMonth.error });
                    }
                    monthFolder = resolvedMonth.monthFolder;
                }

                if (folderIds.communityId) {
                    communityFolder = { id: folderIds.communityId };
                } else {
                    const resolvedCommunity = await findFolderAdvanced(drive, monthFolder.id, file.community_name);
                    if (!resolvedCommunity.folder) {
                        communityFolder = await findOrCreateFolder(drive, monthFolder.id, file.community_name);
                    } else {
                        communityFolder = resolvedCommunity.folder;
                    }
                }

                if (folderIds.villageId) {
                    villageFolder = { id: folderIds.villageId };
                } else {
                    const resolvedVillage = await findFolderAdvanced(drive, communityFolder.id, file.village_name);
                    if (!resolvedVillage.folder) {
                        villageFolder = await findOrCreateFolder(drive, communityFolder.id, file.village_name);
                    } else {
                        villageFolder = resolvedVillage.folder;
                    }
                }
            } else {
                const resolved = await resolveFolders(drive, file, true);
                if (resolved.error) {
                    return res.status(404).json({ error: resolved.error, ...resolved });
                }

                if (resolved.needsConfirmation) {
                    return res.status(409).json({
                        error: 'Потрібне підтвердження папки',
                        needsConfirmation: true,
                        ...resolved
                    });
                }

                monthFolder = resolved.monthFolder;
                communityFolder = resolved.communityFolder;
                villageFolder = resolved.villageFolder;
            }

            // Step 4: Upload the file
            const ext = path.extname(backup.filename) || '.xlsb';
            const uploadName = file.display_name + ext;

            const driveRes = await drive.files.create({
                requestBody: {
                    name: uploadName,
                    parents: [villageFolder.id]
                },
                media: {
                    mimeType: 'application/octet-stream',
                    body: fs.createReadStream(filePath)
                },
                fields: 'id, name, webViewLink',
                supportsAllDrives: true
            });

            console.log(`[GDrive] Uploaded: "${driveRes.data.name}" (${driveRes.data.id})`);

            // Step 5: Mark as sent in DB
            db.prepare(
                'UPDATE distribution_files SET sent_to_drive = 1, sent_at = ? WHERE id = ?'
            ).run(new Date().toISOString(), fileId);

            res.json({
                success: true,
                driveFileId: driveRes.data.id,
                driveFileName: driveRes.data.name,
                driveLink: driveRes.data.webViewLink,
                path: `${monthFolder.name} / ${communityFolder.name} / ${villageFolder.name}`
            });

        } catch (err) {
            console.error('[GDrive] Upload error:', err);
            res.status(500).json({
                error: 'Помилка завантаження на Google Drive',
                details: err.message
            });
        }
    });

    // GET status of file (is it sent?)
    router.get('/status/:fileId', verifyToken, async (req, res) => {
        const file = db.prepare(
            'SELECT sent_to_drive, sent_at FROM distribution_files WHERE id = ?'
        ).get(req.params.fileId);

        if (!file) return res.status(404).json({ error: 'Файл не знайдено' });

        res.json({
            sent: !!file.sent_to_drive,
            sentAt: file.sent_at
        });
    });

    return router;
};
