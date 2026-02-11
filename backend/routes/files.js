const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { verifyToken, requireAdmin } = require('../middleware/auth');

const uploadDir = path.join(__dirname, '..', 'uploads', 'files');

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        fs.mkdirSync(uploadDir, { recursive: true });
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueName = `file_${Date.now()}_${file.originalname}`;
        cb(null, uniqueName);
    }
});

const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

module.exports = function (db) {
    // GET /api/files — list current user's files (or all files for admin)
    router.get('/', verifyToken, (req, res) => {
        try {
            let files;
            if (req.user.role === 'admin') {
                files = db.prepare(`
                    SELECT df.*, u.full_name as user_name, v.name as village_name, 
                           c.name as community_name
                    FROM distribution_files df
                    LEFT JOIN users u ON df.user_id = u.id
                    LEFT JOIN villages v ON df.village_id = v.id
                    LEFT JOIN communities c ON v.community_id = c.id
                    ORDER BY df.created_at DESC
                `).all();
            } else {
                files = db.prepare(`
                    SELECT df.*, v.name as village_name, c.name as community_name
                    FROM distribution_files df
                    LEFT JOIN villages v ON df.village_id = v.id
                    LEFT JOIN communities c ON v.community_id = c.id
                    WHERE df.user_id = ?
                    ORDER BY df.created_at DESC
                `).all(req.user.id);
            }
            res.json(files);
        } catch (err) {
            console.error('List files error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // POST /api/files — create a new distribution file
    router.post('/', verifyToken, upload.single('file'), (req, res) => {
        try {
            const { display_name, template_id, village_id } = req.body;
            if (!display_name) {
                return res.status(400).json({ error: 'Введіть назву файлу' });
            }

            const filename = req.file ? req.file.filename : null;

            const result = db.prepare(
                'INSERT INTO distribution_files (user_id, display_name, template_id, village_id) VALUES (?, ?, ?, ?)'
            ).run(req.user.id, display_name, template_id || null, village_id || null);

            const fileId = result.lastInsertRowid;

            // If a file was uploaded, save it as the initial version
            if (filename) {
                db.prepare(
                    'INSERT INTO backups (file_id, filename, size, source) VALUES (?, ?, ?, ?)'
                ).run(fileId, filename, req.file.size, 'manual');
            }

            res.status(201).json({
                id: fileId,
                display_name,
                user_id: req.user.id,
                template_id: template_id || null,
                village_id: village_id || null
            });
        } catch (err) {
            console.error('Create file error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // GET /api/files/:id/download — download latest version of a file
    router.get('/:id/download', verifyToken, (req, res) => {
        try {
            const file = db.prepare('SELECT * FROM distribution_files WHERE id = ?').get(req.params.id);
            if (!file) {
                return res.status(404).json({ error: 'Файл не знайдено' });
            }

            // Check ownership or admin
            if (file.user_id !== req.user.id && req.user.role !== 'admin') {
                return res.status(403).json({ error: 'Доступ заборонено' });
            }

            // Get latest backup
            const backup = db.prepare(
                'SELECT * FROM backups WHERE file_id = ? ORDER BY created_at DESC LIMIT 1'
            ).get(req.params.id);

            if (!backup) {
                return res.status(404).json({ error: 'Версія файлу не знайдена' });
            }

            const filePath = path.join(uploadDir, backup.filename);
            if (!fs.existsSync(filePath)) {
                return res.status(404).json({ error: 'Файл не знайдено на диску' });
            }

            res.download(filePath, file.display_name + path.extname(backup.filename));
        } catch (err) {
            console.error('Download file error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // DELETE /api/files/:id — delete file (admin or owner)
    router.delete('/:id', verifyToken, (req, res) => {
        try {
            const file = db.prepare('SELECT * FROM distribution_files WHERE id = ?').get(req.params.id);
            if (!file) {
                return res.status(404).json({ error: 'Файл не знайдено' });
            }

            if (file.user_id !== req.user.id && req.user.role !== 'admin') {
                return res.status(403).json({ error: 'Доступ заборонено' });
            }

            // Delete all backup files from disk
            const backups = db.prepare('SELECT * FROM backups WHERE file_id = ?').all(req.params.id);
            for (const backup of backups) {
                const bp = path.join(uploadDir, backup.filename);
                if (fs.existsSync(bp)) {
                    fs.unlinkSync(bp);
                }
            }

            db.prepare('DELETE FROM distribution_files WHERE id = ?').run(req.params.id);
            res.json({ message: 'Файл видалено' });
        } catch (err) {
            console.error('Delete file error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    return router;
};
