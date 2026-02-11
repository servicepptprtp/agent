const path = require('path');
const fs = require('fs');

const uploadsDir = path.join(__dirname, '..', 'uploads', 'files');

function cleanupOldBackups(db) {
    try {
        // Delete backups older than 3 days
        const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString();

        const oldBackups = db.prepare(
            'SELECT * FROM backups WHERE created_at < ?'
        ).all(threeDaysAgo);

        if (oldBackups.length === 0) {
            console.log('[Cleanup] No old backups to delete');
            return;
        }

        for (const backup of oldBackups) {
            // Delete file from disk
            const filePath = path.join(uploadsDir, backup.filename);
            if (fs.existsSync(filePath)) {
                fs.unlinkSync(filePath);
                console.log(`[Cleanup] Deleted file: ${backup.filename}`);
            }
        }

        // Delete records from DB
        const result = db.prepare('DELETE FROM backups WHERE created_at < ?').run(threeDaysAgo);
        console.log(`[Cleanup] Deleted ${result.changes} old backup records`);
    } catch (err) {
        console.error('[Cleanup] Error:', err);
    }
}

module.exports = { cleanupOldBackups };
