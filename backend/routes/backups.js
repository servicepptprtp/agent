const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { verifyToken } = require('../middleware/auth');

const uploadDir = path.join(__dirname, '..', 'uploads', 'files');

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        fs.mkdirSync(uploadDir, { recursive: true });
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueName = `backup_${Date.now()}_${file.originalname}`;
        cb(null, uniqueName);
    }
});

const upload = multer({ storage, limits: { fileSize: 50 * 1024 * 1024 } });

module.exports = function (db) {
    // GET /api/backups/:fileId — list backups for a file
    router.get('/:fileId', verifyToken, (req, res) => {
        try {
            const file = db.prepare('SELECT * FROM distribution_files WHERE id = ?').get(req.params.fileId);
            if (!file) {
                return res.status(404).json({ error: 'Файл не знайдено' });
            }

            if (file.user_id !== req.user.id && req.user.role !== 'admin') {
                return res.status(403).json({ error: 'Доступ заборонено' });
            }

            const backups = db.prepare(
                'SELECT id, file_id, filename, size, source, created_at FROM backups WHERE file_id = ? ORDER BY created_at DESC'
            ).all(req.params.fileId);

            res.json(backups);
        } catch (err) {
            console.error('List backups error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // POST /api/backups/:fileId — upload a new backup
    router.post('/:fileId', verifyToken, upload.single('file'), (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({ error: 'Файл не завантажено' });
            }

            const file = db.prepare('SELECT * FROM distribution_files WHERE id = ?').get(req.params.fileId);
            if (!file) {
                return res.status(404).json({ error: 'Файл не знайдено' });
            }

            if (file.user_id !== req.user.id && req.user.role !== 'admin') {
                return res.status(403).json({ error: 'Доступ заборонено' });
            }

            const source = req.body.source || 'auto';
            const result = db.prepare(
                'INSERT INTO backups (file_id, filename, size, source) VALUES (?, ?, ?, ?)'
            ).run(req.params.fileId, req.file.filename, req.file.size, source);

            res.status(201).json({
                id: result.lastInsertRowid,
                file_id: Number(req.params.fileId),
                filename: req.file.filename,
                size: req.file.size,
                source
            });
        } catch (err) {
            console.error('Upload backup error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // GET /api/backups/:fileId/:backupId/download — download specific backup
    router.get('/:fileId/:backupId/download', verifyToken, (req, res) => {
        try {
            const file = db.prepare('SELECT * FROM distribution_files WHERE id = ?').get(req.params.fileId);
            if (!file) {
                return res.status(404).json({ error: 'Файл не знайдено' });
            }

            if (file.user_id !== req.user.id && req.user.role !== 'admin') {
                return res.status(403).json({ error: 'Доступ заборонено' });
            }

            const backup = db.prepare(
                'SELECT * FROM backups WHERE id = ? AND file_id = ?'
            ).get(req.params.backupId, req.params.fileId);

            if (!backup) {
                return res.status(404).json({ error: 'Бекап не знайдено' });
            }

            const filePath = path.join(uploadDir, backup.filename);
            if (!fs.existsSync(filePath)) {
                return res.status(404).json({ error: 'Файл бекапу не знайдено на диску' });
            }

            const ext = path.extname(backup.filename);
            res.download(filePath, `${file.display_name}_backup_${backup.id}${ext}`);
        } catch (err) {
            console.error('Download backup error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    return router;
};
