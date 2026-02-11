const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { verifyToken, requireAdmin } = require('../middleware/auth');

module.exports = function (db) {
    // GET /api/users — list all users (admin)
    router.get('/', verifyToken, requireAdmin, (req, res) => {
        try {
            const users = db.prepare(
                'SELECT id, username, full_name, role, created_at FROM users ORDER BY created_at DESC'
            ).all();
            res.json(users);
        } catch (err) {
            console.error('List users error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // POST /api/users — create user (admin)
    router.post('/', verifyToken, requireAdmin, (req, res) => {
        try {
            const { username, password, full_name, role } = req.body;
            if (!username || !password || !full_name) {
                return res.status(400).json({ error: 'Заповніть всі поля' });
            }

            const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
            if (existing) {
                return res.status(409).json({ error: 'Користувач вже існує' });
            }

            const hash = bcrypt.hashSync(password, 10);
            const result = db.prepare(
                'INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)'
            ).run(username, hash, full_name, role || 'user');

            res.status(201).json({
                id: result.lastInsertRowid,
                username, full_name,
                role: role || 'user'
            });
        } catch (err) {
            console.error('Create user error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // PUT /api/users/:id — update user (admin)
    router.put('/:id', verifyToken, requireAdmin, (req, res) => {
        try {
            const { id } = req.params;
            const { username, password, full_name, role } = req.body;

            const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
            if (!user) {
                return res.status(404).json({ error: 'Користувача не знайдено' });
            }

            const updates = [];
            const params = [];

            if (username) { updates.push('username = ?'); params.push(username); }
            if (full_name) { updates.push('full_name = ?'); params.push(full_name); }
            if (role) { updates.push('role = ?'); params.push(role); }
            if (password) {
                updates.push('password_hash = ?');
                params.push(bcrypt.hashSync(password, 10));
            }

            if (updates.length === 0) {
                return res.status(400).json({ error: 'Немає даних для оновлення' });
            }

            params.push(id);
            db.prepare(`UPDATE users SET ${updates.join(', ')} WHERE id = ?`).run(...params);

            const updated = db.prepare('SELECT id, username, full_name, role, created_at FROM users WHERE id = ?').get(id);
            res.json(updated);
        } catch (err) {
            console.error('Update user error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // DELETE /api/users/:id — delete user (admin)
    router.delete('/:id', verifyToken, requireAdmin, (req, res) => {
        try {
            const { id } = req.params;
            const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
            if (!user) {
                return res.status(404).json({ error: 'Користувача не знайдено' });
            }

            db.prepare('DELETE FROM users WHERE id = ?').run(id);
            res.json({ message: 'Користувача видалено' });
        } catch (err) {
            console.error('Delete user error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    return router;
};
