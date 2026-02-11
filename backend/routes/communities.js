const express = require('express');
const router = express.Router();
const { verifyToken, requireAdmin } = require('../middleware/auth');

module.exports = function (db) {
    // GET /api/communities — list all communities with their villages (tree)
    router.get('/', verifyToken, (req, res) => {
        try {
            const communities = db.prepare('SELECT * FROM communities ORDER BY name').all();
            const villages = db.prepare('SELECT * FROM villages ORDER BY name').all();

            const tree = communities.map(c => ({
                ...c,
                villages: villages.filter(v => v.community_id === c.id)
            }));

            res.json(tree);
        } catch (err) {
            console.error('List communities error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // POST /api/communities — create community (admin)
    router.post('/', verifyToken, requireAdmin, (req, res) => {
        try {
            const { name } = req.body;
            if (!name) {
                return res.status(400).json({ error: 'Введіть назву громади' });
            }

            const existing = db.prepare('SELECT id FROM communities WHERE name = ?').get(name);
            if (existing) {
                return res.status(409).json({ error: 'Громада вже існує' });
            }

            const result = db.prepare('INSERT INTO communities (name) VALUES (?)').run(name);
            res.status(201).json({ id: result.lastInsertRowid, name, villages: [] });
        } catch (err) {
            console.error('Create community error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // PUT /api/communities/:id — update community (admin)
    router.put('/:id', verifyToken, requireAdmin, (req, res) => {
        try {
            const { id } = req.params;
            const { name } = req.body;
            if (!name) {
                return res.status(400).json({ error: 'Введіть назву громади' });
            }

            const community = db.prepare('SELECT * FROM communities WHERE id = ?').get(id);
            if (!community) {
                return res.status(404).json({ error: 'Громаду не знайдено' });
            }

            db.prepare('UPDATE communities SET name = ? WHERE id = ?').run(name, id);
            res.json({ id: Number(id), name });
        } catch (err) {
            console.error('Update community error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // DELETE /api/communities/:id — delete community and its villages (admin)
    router.delete('/:id', verifyToken, requireAdmin, (req, res) => {
        try {
            const { id } = req.params;
            const community = db.prepare('SELECT * FROM communities WHERE id = ?').get(id);
            if (!community) {
                return res.status(404).json({ error: 'Громаду не знайдено' });
            }

            db.prepare('DELETE FROM communities WHERE id = ?').run(id);
            res.json({ message: 'Громаду та її села видалено' });
        } catch (err) {
            console.error('Delete community error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // --- Villages within a community ---

    // POST /api/communities/:communityId/villages — add village (admin)
    router.post('/:communityId/villages', verifyToken, requireAdmin, (req, res) => {
        try {
            const { communityId } = req.params;
            const { name } = req.body;
            if (!name) {
                return res.status(400).json({ error: 'Введіть назву села' });
            }

            const community = db.prepare('SELECT * FROM communities WHERE id = ?').get(communityId);
            if (!community) {
                return res.status(404).json({ error: 'Громаду не знайдено' });
            }

            const existing = db.prepare(
                'SELECT id FROM villages WHERE name = ? AND community_id = ?'
            ).get(name, communityId);
            if (existing) {
                return res.status(409).json({ error: 'Село вже існує в цій громаді' });
            }

            const result = db.prepare(
                'INSERT INTO villages (name, community_id) VALUES (?, ?)'
            ).run(name, communityId);

            res.status(201).json({
                id: result.lastInsertRowid,
                name,
                community_id: Number(communityId)
            });
        } catch (err) {
            console.error('Create village error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // PUT /api/communities/:communityId/villages/:id — update village (admin)
    router.put('/:communityId/villages/:id', verifyToken, requireAdmin, (req, res) => {
        try {
            const { id } = req.params;
            const { name } = req.body;
            if (!name) {
                return res.status(400).json({ error: 'Введіть назву села' });
            }

            const village = db.prepare('SELECT * FROM villages WHERE id = ?').get(id);
            if (!village) {
                return res.status(404).json({ error: 'Село не знайдено' });
            }

            db.prepare('UPDATE villages SET name = ? WHERE id = ?').run(name, id);
            res.json({ id: Number(id), name, community_id: village.community_id });
        } catch (err) {
            console.error('Update village error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    // DELETE /api/communities/:communityId/villages/:id — delete village (admin)
    router.delete('/:communityId/villages/:id', verifyToken, requireAdmin, (req, res) => {
        try {
            const { id } = req.params;
            const village = db.prepare('SELECT * FROM villages WHERE id = ?').get(id);
            if (!village) {
                return res.status(404).json({ error: 'Село не знайдено' });
            }

            db.prepare('DELETE FROM villages WHERE id = ?').run(id);
            res.json({ message: 'Село видалено' });
        } catch (err) {
            console.error('Delete village error:', err);
            res.status(500).json({ error: 'Помилка сервера' });
        }
    });

    return router;
};
