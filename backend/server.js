const express = require('express');
const cors = require('cors');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');
const cron = require('node-cron');
const { cleanupOldBackups } = require('./jobs/cleanup');

// ─── Config ──────────────────────────────────────────────
const PORT = process.env.PORT || 3000;
const DB_PATH = process.env.DB_PATH || path.join(__dirname, 'db', 'database.sqlite');

// ─── Ensure directories exist ────────────────────────────
const dirs = [
    path.join(__dirname, 'db'),
    path.join(__dirname, 'uploads', 'templates'),
    path.join(__dirname, 'uploads', 'files'),
];
dirs.forEach(dir => fs.mkdirSync(dir, { recursive: true }));

// ─── Database init ───────────────────────────────────────
const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Run schema
const schema = fs.readFileSync(path.join(__dirname, 'db', 'schema.sql'), 'utf-8');
db.exec(schema);

// Migration: add sent_to_drive columns if missing
try {
    db.prepare('SELECT sent_to_drive FROM distribution_files LIMIT 1').get();
} catch (e) {
    db.exec('ALTER TABLE distribution_files ADD COLUMN sent_to_drive INTEGER DEFAULT 0');
    db.exec('ALTER TABLE distribution_files ADD COLUMN sent_at DATETIME');
    console.log('✅ Migration: added sent_to_drive columns');
}

// ─── Seed admin user ─────────────────────────────────────
const adminExists = db.prepare('SELECT id FROM users WHERE role = ?').get('admin');
if (!adminExists) {
    const hash = bcrypt.hashSync('admin123', 10);
    db.prepare(
        'INSERT INTO users (username, password_hash, full_name, role) VALUES (?, ?, ?, ?)'
    ).run('admin', hash, 'Адміністратор', 'admin');
    console.log('✅ Admin user created: admin / admin123');
}

// ─── Express app ─────────────────────────────────────────
const app = express();

app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ─── Active connections tracking ─────────────────────────
// Map: userId -> { username, fullName, lastSeen, ip }
const activeConnections = new Map();
const HEARTBEAT_TIMEOUT = 60 * 1000; // 60 seconds

// Cleanup stale connections every 30 seconds
setInterval(() => {
    const now = Date.now();
    for (const [key, conn] of activeConnections) {
        if (now - conn.lastSeen > HEARTBEAT_TIMEOUT) {
            activeConnections.delete(key);
        }
    }
}, 30 * 1000);

app.locals.activeConnections = activeConnections;

// ─── Serve admin panel ───────────────────────────────────
const adminPath = path.join(__dirname, '..', 'admin');
if (fs.existsSync(adminPath)) {
    app.use('/admin', express.static(adminPath));
}

// ─── API Routes ──────────────────────────────────────────
app.use('/api/auth', require('./routes/auth')(db));
app.use('/api/users', require('./routes/users')(db));
app.use('/api/communities', require('./routes/communities')(db));
app.use('/api/templates', require('./routes/templates')(db));
app.use('/api/files', require('./routes/files')(db));
app.use('/api/backups', require('./routes/backups')(db));
app.use('/api/gdrive', require('./routes/gdrive')(db));

// ─── Heartbeat endpoint (called by desktop clients) ─────
const { verifyToken } = require('./middleware/auth');

app.post('/api/heartbeat', verifyToken, (req, res) => {
    const { activeDistributions, lastBackupAt, lastBackupFileId } = req.body || {};
    const conn = {
        userId: req.user.id,
        username: req.user.username,
        fullName: req.user.full_name,
        lastSeen: Date.now(),
        ip: req.ip || req.connection.remoteAddress,
        activeDistributions: activeDistributions || [],
        lastBackupAt: lastBackupAt || null,
        lastBackupFileId: lastBackupFileId || null
    };
    activeConnections.set(req.user.id, conn);
    res.json({ status: 'ok' });
});

// ─── Active connections list (admin only) ────────────────
const { requireAdmin } = require('./middleware/auth');

app.get('/api/connections', verifyToken, requireAdmin, (req, res) => {
    const list = [];
    for (const [id, conn] of activeConnections) {
        list.push({
            userId: conn.userId,
            username: conn.username,
            fullName: conn.fullName,
            lastSeen: new Date(conn.lastSeen).toISOString(),
            ip: conn.ip,
            activeDistributions: conn.activeDistributions || [],
            lastBackupAt: conn.lastBackupAt,
            lastBackupFileId: conn.lastBackupFileId
        });
    }
    res.json(list);
});

// ─── Health check ────────────────────────────────────────
app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString(), activeConnections: activeConnections.size });
});

// ─── Error handling ──────────────────────────────────────
app.use((err, req, res, next) => {
    console.error('Unhandled error:', err);
    if (err.message && err.message.includes('Дозволені лише файли')) {
        return res.status(400).json({ error: err.message });
    }
    res.status(500).json({ error: 'Внутрішня помилка сервера' });
});

// ─── Cleanup cron job: every hour ────────────────────────
cron.schedule('0 * * * *', () => {
    console.log('[Cron] Running backup cleanup...');
    cleanupOldBackups(db);
});

// ─── Start server ────────────────────────────────────────
app.listen(PORT, () => {
    console.log(`🚀 Distribution Assistant API running on http://localhost:${PORT}`);
    console.log(`📋 Admin panel: http://localhost:${PORT}/admin`);
});

module.exports = app;
