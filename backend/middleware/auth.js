const jwt = require('jsonwebtoken');

const JWT_SECRET = process.env.JWT_SECRET || 'dist-assistant-secret-key-change-in-production';

function verifyToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    if (!authHeader) {
        return res.status(401).json({ error: 'Токен не надано' });
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
        return res.status(401).json({ error: 'Невірний формат токена' });
    }

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        req.user = decoded;
        next();
    } catch (err) {
        return res.status(401).json({ error: 'Токен недійсний або прострочений' });
    }
}

function requireAdmin(req, res, next) {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: 'Доступ заборонено. Потрібні права адміністратора' });
    }
    next();
}

function generateToken(user) {
    return jwt.sign(
        { id: user.id, username: user.username, role: user.role, full_name: user.full_name },
        JWT_SECRET,
        { expiresIn: '24h' }
    );
}

module.exports = { verifyToken, requireAdmin, generateToken, JWT_SECRET };
