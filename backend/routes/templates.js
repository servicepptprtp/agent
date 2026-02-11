const express = require('express');
const router = express.Router();
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const { verifyToken, requireAdmin } = require('../middleware/auth');

const uploadDir = path.join(__dirname, '..', 'uploads', 'templates');

const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        fs.mkdirSync(uploadDir, { recursive: true });
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueName = `template_${Date.now()}_${file.originalname}`;
        cb(null, uniqueName);
    }
});

const upload = multer({
    storage,
    fileFilter: (req, file, cb) => {
        const ext = path.extname(file.originalname).toLowerCase();
        if (['.xlsb', '.xlsx', '.xls'].includes(ext)) {
            cb(null, true);
        } else {
            cb(new Error('Дозволені лише файли Excel (.xlsb, .xlsx, .xls)'));
        }
    },
    limits: { fileSize: 50 * 1024 * 1024 } // 50MB
});

module.exports = function (db) {
    // GET /api/templates — list templates
    router.get('/', verifyToken, (req, res) => {
        try {
            const templates = db.prepare('SELECT * FROM templates ORDER BY uploaded_at DESC').all();
            res.json(templates);
        } catch (err) {
            console.error('List templates error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // GET /api/templates/:id/download — download template file
    router.get('/:id/download', verifyToken, (req, res) => {
        try {
            const template = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
            if (!template) {
                return res.status(404).json({ error: 'Шаблон не знайдено' });
            }

            const filePath = path.join(uploadDir, template.filename);
            if (!fs.existsSync(filePath)) {
                return res.status(404).json({ error: 'Файл шаблону не знайдено на диску' });
            }

            res.download(filePath, template.original_name || template.filename);
        } catch (err) {
            console.error('Download template error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // POST /api/templates — upload new template (admin)
    router.post('/', verifyToken, requireAdmin, upload.single('file'), (req, res) => {
        try {
            if (!req.file) {
                return res.status(400).json({ error: 'Файл не завантажено' });
            }

            const name = req.body.name || req.file.originalname;
            const result = db.prepare(
                'INSERT INTO templates (name, filename, original_name) VALUES (?, ?, ?)'
            ).run(name, req.file.filename, req.file.originalname);

            res.status(201).json({
                id: result.lastInsertRowid,
                name,
                filename: req.file.filename,
                original_name: req.file.originalname
            });
        } catch (err) {
            console.error('Upload template error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // DELETE /api/templates/:id — delete template (admin)
    router.delete('/:id', verifyToken, requireAdmin, (req, res) => {
        try {
            const template = db.prepare('SELECT * FROM templates WHERE id = ?').get(req.params.id);
            if (!template) {
                return res.status(404).json({ error: 'Шаблон не знайдено' });
            }

            // Delete file from disk
            const filePath = path.join(uploadDir, template.filename);
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
            }

            db.prepare('DELETE FROM templates WHERE id = ?').run(req.params.id);
            res.json({ message: 'Шаблон видалено' });
        } catch (err) {
            console.error('Delete template error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    return router;
};
