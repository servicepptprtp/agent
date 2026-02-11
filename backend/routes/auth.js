const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { generateToken } = require('../middleware/auth');

module.exports = function (db) {
    // POST /api/auth/login
    router.post('/login', (req, res) => {
        try {
            const { username, password } = req.body;
            if (!username || !password) {
                return res.status(400).json({ error: 'Введіть логін та пароль' });
            }

            const user = db.prepare('SELECT * FROM users WHERE username = ?').get(username);
            if (!user) {
                return res.status(401).json({ error: 'Невірний логін або пароль' });
            }

            const valid = bcrypt.compareSync(password, user.password_hash);
            if (!valid) {
                return res.status(401).json({ error: 'Невірний логін або пароль' });
            }

            const token = generateToken(user);
            res.json({
                token,
                user: {
                    id: user.id,
                    username: user.username,
                    full_name: user.full_name,
                    role: user.role
                }
            });
        } catch (err) {
            console.error('Login error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // POST /api/auth/register (admin only — handled by users route, but we keep a self-register for initial setup)
    router.post('/register', (req, res) => {
        try {
            const { username, password, full_name, role } = req.body;
            if (!username || !password || !full_name) {
                return res.status(400).json({ error: 'Заповніть всі поля' });
            }

            const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(username);
            if (existing) {
                return res.status(409).json({ error: 'Користувач з таким логіном вже існує' });
            }

            const hash = bcrypt.hashSync(password, 10);
            const result = db.prepare(
                'INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)'
            ).run(username, hash, full_name, role || 'user');

            res.status(201).json({ id: result.lastInsertRowid, username, full_name, role: role || 'user' });
        } catch (err) {
            console.error('Register error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    return router;
};
