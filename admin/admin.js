// ─── Config ──────────────────────────────────────────
const API_URL = window.location.origin + '/api';
let authToken = localStorage.getItem('admin_token');
let currentUser = JSON.parse(localStorage.getItem('admin_user') || 'null');

// ─── Init ────────────────────────────────────────────
document.addEventListener('DOMContentLoaded', () => {
    if (authToken && currentUser) {
        showDashboard();
    } else {
        showLogin();
    }

    // Login form
    document.getElementById('login-form').addEventListener('submit', handleLogin);
    document.getElementById('logout-btn').addEventListener('click', handleLogout);
    document.getElementById('modal-close').addEventListener('click', closeModal);
    document.getElementById('modal-overlay').addEventListener('click', (e) => {
        if (e.target === e.currentTarget) closeModal();
    });

    // Tab navigation
    document.querySelectorAll('.nav-item').forEach(item => {
        item.addEventListener('click', () => switchTab(item.dataset.tab));
    });

    // Action buttons
    document.getElementById('add-user-btn').addEventListener('click', showAddUserModal);
    document.getElementById('add-community-btn').addEventListener('click', showAddCommunityModal);
    document.getElementById('add-template-btn').addEventListener('click', showAddTemplateModal);
    document.getElementById('refresh-connections-btn').addEventListener('click', loadConnections);
});

// ─── Auth ────────────────────────────────────────────
async function handleLogin(e) {
    e.preventDefault();
    const username = document.getElementById('login-username').value;
    const password = document.getElementById('login-password').value;
    const errorEl = document.getElementById('login-error');

    try {
        const res = await fetch(`${API_URL}/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username, password })
        });
        const data = await res.json();

        if (!res.ok) {
            errorEl.textContent = data.error || 'Помилка входу';
            errorEl.style.display = 'block';
            return;
        }

        if (data.user.role !== 'admin') {
            errorEl.textContent = 'Доступ лише для адміністраторів';
            errorEl.style.display = 'block';
            return;
        }

        authToken = data.token;
        currentUser = data.user;
        localStorage.setItem('admin_token', authToken);
        localStorage.setItem('admin_user', JSON.stringify(currentUser));
        errorEl.style.display = 'none';
        showDashboard();
    } catch (err) {
        errorEl.textContent = 'Помилка з\'єднання з сервером';
        errorEl.style.display = 'block';
    }
}

function handleLogout() {
    authToken = null;
    currentUser = null;
    localStorage.removeItem('admin_token');
    localStorage.removeItem('admin_user');
    showLogin();
}

function showLogin() {
    document.getElementById('login-screen').style.display = 'flex';
    document.getElementById('dashboard-screen').style.display = 'none';
}

function showDashboard() {
    document.getElementById('login-screen').style.display = 'none';
    document.getElementById('dashboard-screen').style.display = 'flex';

    const name = currentUser?.full_name || 'Адмін';
    document.getElementById('admin-name').textContent = name;
    document.getElementById('admin-avatar').textContent = name.charAt(0).toUpperCase();

    loadUsers();
    loadCommunities();
    loadTemplates();
    loadFiles();
    loadConnections();
    startConnectionsPolling();
}

// ─── API Helper ──────────────────────────────────────
async function api(endpoint, options = {}) {
    const headers = { ...options.headers };
    if (authToken) headers['Authorization'] = `Bearer ${authToken}`;
    if (!(options.body instanceof FormData)) {
        headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(`${API_URL}${endpoint}`, { ...options, headers });
    if (res.status === 401) {
        handleLogout();
        throw new Error('Сесія закінчилась');
    }
    return res;
}

// ─── Tab Switching ───────────────────────────────────
function switchTab(tab) {
    document.querySelectorAll('.nav-item').forEach(el => el.classList.remove('active'));
    document.querySelector(`[data-tab="${tab}"]`).classList.add('active');

    document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
    document.getElementById(`tab-${tab}`).classList.add('active');

    if (tab === 'connections') loadConnections();
}

// ─── Toast Notifications ─────────────────────────────
function showToast(message, type = 'success') {
    const container = document.getElementById('toast-container');
    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => {
        toast.style.opacity = '0';
        toast.style.transform = 'translateX(40px)';
        toast.style.transition = '0.3s ease';
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// ─── Modal ───────────────────────────────────────────
function openModal(title, bodyHTML, footerHTML) {
    document.getElementById('modal-title').textContent = title;
    document.getElementById('modal-body').innerHTML = bodyHTML;
    document.getElementById('modal-footer').innerHTML = footerHTML;
    document.getElementById('modal-overlay').style.display = 'flex';
}

function closeModal() {
    document.getElementById('modal-overlay').style.display = 'none';
}

// ─── Date Formatting ─────────────────────────────────
function formatDate(dateStr) {
    if (!dateStr) return '—';
    const d = new Date(dateStr);
    return d.toLocaleString('uk-UA', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// ═══════════════════════════════════════════════════════
// USERS
// ═══════════════════════════════════════════════════════

async function loadUsers() {
    try {
        const res = await api('/users');
        const users = await res.json();
        const tbody = document.querySelector('#users-table tbody');

        if (users.length === 0) {
            tbody.innerHTML = '<tr><td colspan="6"><div class="empty-state"><p>Користувачів немає</p></div></td></tr>';
            return;
        }

        tbody.innerHTML = users.map(u => `
            <tr>
                <td>${u.id}</td>
                <td><strong>${u.username}</strong></td>
                <td>${u.full_name}</td>
                <td><span class="badge badge-${u.role}">${u.role === 'admin' ? 'Адмін' : 'Користувач'}</span></td>
                <td>${formatDate(u.created_at)}</td>
                <td>
                    <div class="actions-cell">
                        <button class="btn btn-secondary btn-sm" onclick="showEditUserModal(${u.id}, '${u.username}', '${u.full_name}', '${u.role}')">Редагувати</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteUser(${u.id}, '${u.username}')">Видалити</button>
                    </div>
                </td>
            </tr>
        `).join('');
    } catch (err) {
        showToast('Помилка завантаження користувачів', 'error');
    }
}

function showAddUserModal() {
    openModal('Додати користувача', `
        <div class="form-group">
            <label>Логін</label>
            <input type="text" id="new-user-username" placeholder="Введіть логін">
        </div>
        <div class="form-group">
            <label>Пароль</label>
            <input type="password" id="new-user-password" placeholder="Введіть пароль">
        </div>
        <div class="form-group">
            <label>Прізвище Ім'я</label>
            <input type="text" id="new-user-fullname" placeholder="Іванов Іван">
        </div>
        <div class="form-group">
            <label>Роль</label>
            <select id="new-user-role">
                <option value="user">Користувач</option>
                <option value="admin">Адміністратор</option>
            </select>
        </div>
    `, `
        <button class="btn btn-secondary" onclick="closeModal()">Скасувати</button>
        <button class="btn btn-primary" onclick="createUser()">Створити</button>
    `);
}

async function createUser() {
    const username = document.getElementById('new-user-username').value;
    const password = document.getElementById('new-user-password').value;
    const full_name = document.getElementById('new-user-fullname').value;
    const role = document.getElementById('new-user-role').value;

    if (!username || !password || !full_name) {
        showToast('Заповніть всі поля', 'error');
        return;
    }

    try {
        const res = await api('/users', {
            method: 'POST',
            body: JSON.stringify({ username, password, full_name, role })
        });
        if (res.ok) {
            showToast('Користувача створено');
            closeModal();
            loadUsers();
        } else {
            const data = await res.json();
            showToast(data.error || 'Помилка', 'error');
        }
    } catch (err) {
        showToast('Помилка з\'єднання', 'error');
    }
}

function showEditUserModal(id, username, fullName, role) {
    openModal('Редагувати користувача', `
        <div class="form-group">
            <label>Логін</label>
            <input type="text" id="edit-user-username" value="${username}">
        </div>
        <div class="form-group">
            <label>Новий пароль (залиште порожнім, щоб не змінювати)</label>
            <input type="password" id="edit-user-password" placeholder="Новий пароль">
        </div>
        <div class="form-group">
            <label>Прізвище Ім'я</label>
            <input type="text" id="edit-user-fullname" value="${fullName}">
        </div>
        <div class="form-group">
            <label>Роль</label>
            <select id="edit-user-role">
                <option value="user" ${role === 'user' ? 'selected' : ''}>Користувач</option>
                <option value="admin" ${role === 'admin' ? 'selected' : ''}>Адміністратор</option>
            </select>
        </div>
    `, `
        <button class="btn btn-secondary" onclick="closeModal()">Скасувати</button>
        <button class="btn btn-primary" onclick="updateUser(${id})">Зберегти</button>
    `);
}

async function updateUser(id) {
    const body = {
        username: document.getElementById('edit-user-username').value,
        full_name: document.getElementById('edit-user-fullname').value,
        role: document.getElementById('edit-user-role').value
    };
    const password = document.getElementById('edit-user-password').value;
    if (password) body.password = password;

    try {
        const res = await api(`/users/${id}`, { method: 'PUT', body: JSON.stringify(body) });
        if (res.ok) {
            showToast('Користувача оновлено');
            closeModal();
            loadUsers();
        } else {
            const data = await res.json();
            showToast(data.error || 'Помилка', 'error');
        }
    } catch (err) {
        showToast('Помилка з\'єднання', 'error');
    }
}

async function deleteUser(id, username) {
    if (!confirm(`Видалити користувача "${username}"?`)) return;
    try {
        const res = await api(`/users/${id}`, { method: 'DELETE' });
        if (res.ok) {
            showToast('Користувача видалено');
            loadUsers();
        } else {
            const data = await res.json();
            showToast(data.error || 'Помилка', 'error');
        }
    } catch (err) {
        showToast('Помилка з\'єднання', 'error');
    }
}

// ═══════════════════════════════════════════════════════
// COMMUNITIES & VILLAGES
// ═══════════════════════════════════════════════════════

async function loadCommunities() {
    try {
        const res = await api('/communities');
        const communities = await res.json();
        const container = document.getElementById('communities-tree');

        if (communities.length === 0) {
            container.innerHTML = '<div class="empty-state"><p>Громад ще немає. Натисніть "Додати громаду".</p></div>';
            return;
        }

        container.innerHTML = communities.map(c => `
            <div class="community-card" id="community-${c.id}">
                <div class="community-header" onclick="toggleCommunity(${c.id})">
                    <div class="community-name">
                        <svg class="toggle-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="9 18 15 12 9 6"/></svg>
                        ${c.name}
                        <span class="village-count">${c.villages.length} сіл</span>
                    </div>
                    <div class="community-actions" onclick="event.stopPropagation()">
                        <button class="btn btn-secondary btn-sm" onclick="showEditCommunityModal(${c.id}, '${c.name}')">Редагувати</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteCommunity(${c.id}, '${c.name}')">Видалити</button>
                    </div>
                </div>
                <div class="community-villages">
                    ${c.villages.map(v => `
                        <div class="village-item">
                            <span class="village-name">🏘️ ${v.name}</span>
                            <div class="actions-cell">
                                <button class="btn btn-secondary btn-sm" onclick="showEditVillageModal(${c.id}, ${v.id}, '${v.name}')">Редагувати</button>
                                <button class="btn btn-danger btn-sm" onclick="deleteVillage(${c.id}, ${v.id}, '${v.name}')">Видалити</button>
                            </div>
                        </div>
                    `).join('')}
                    <div class="add-village-row">
                        <input type="text" id="new-village-${c.id}" placeholder="Назва нового села...">
                        <button class="btn btn-primary btn-sm" onclick="addVillage(${c.id})">Додати</button>
                    </div>
                </div>
            </div>
        `).join('');
    } catch (err) {
        showToast('Помилка завантаження громад', 'error');
    }
}

function toggleCommunity(id) {
    document.getElementById(`community-${id}`).classList.toggle('expanded');
}

function showAddCommunityModal() {
    openModal('Додати громаду', `
        <div class="form-group">
            <label>Назва громади</label>
            <input type="text" id="new-community-name" placeholder="Введіть назву громади">
        </div>
    `, `
        <button class="btn btn-secondary" onclick="closeModal()">Скасувати</button>
        <button class="btn btn-primary" onclick="createCommunity()">Створити</button>
    `);
}

async function createCommunity() {
    const name = document.getElementById('new-community-name').value;
    if (!name) { showToast('Введіть назву', 'error'); return; }

    try {
        const res = await api('/communities', { method: 'POST', body: JSON.stringify({ name }) });
        if (res.ok) {
            showToast('Громаду створено');
            closeModal();
            loadCommunities();
        } else {
            const data = await res.json();
            showToast(data.error || 'Помилка', 'error');
        }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

function showEditCommunityModal(id, name) {
    openModal('Редагувати громаду', `
        <div class="form-group">
            <label>Назва громади</label>
            <input type="text" id="edit-community-name" value="${name}">
        </div>
    `, `
        <button class="btn btn-secondary" onclick="closeModal()">Скасувати</button>
        <button class="btn btn-primary" onclick="updateCommunity(${id})">Зберегти</button>
    `);
}

async function updateCommunity(id) {
    const name = document.getElementById('edit-community-name').value;
    if (!name) { showToast('Введіть назву', 'error'); return; }

    try {
        const res = await api(`/communities/${id}`, { method: 'PUT', body: JSON.stringify({ name }) });
        if (res.ok) {
            showToast('Громаду оновлено');
            closeModal();
            loadCommunities();
        } else {
            const data = await res.json();
            showToast(data.error || 'Помилка', 'error');
        }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

async function deleteCommunity(id, name) {
    if (!confirm(`Видалити громаду "${name}" та всі її села?`)) return;
    try {
        const res = await api(`/communities/${id}`, { method: 'DELETE' });
        if (res.ok) { showToast('Громаду видалено'); loadCommunities(); }
        else { const data = await res.json(); showToast(data.error || 'Помилка', 'error'); }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

async function addVillage(communityId) {
    const input = document.getElementById(`new-village-${communityId}`);
    const name = input.value.trim();
    if (!name) { showToast('Введіть назву села', 'error'); return; }

    try {
        const res = await api(`/communities/${communityId}/villages`, {
            method: 'POST', body: JSON.stringify({ name })
        });
        if (res.ok) {
            showToast('Село додано');
            input.value = '';
            loadCommunities();
        } else {
            const data = await res.json();
            showToast(data.error || 'Помилка', 'error');
        }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

function showEditVillageModal(communityId, villageId, name) {
    openModal('Редагувати село', `
        <div class="form-group">
            <label>Назва села</label>
            <input type="text" id="edit-village-name" value="${name}">
        </div>
    `, `
        <button class="btn btn-secondary" onclick="closeModal()">Скасувати</button>
        <button class="btn btn-primary" onclick="updateVillage(${communityId}, ${villageId})">Зберегти</button>
    `);
}

async function updateVillage(communityId, villageId) {
    const name = document.getElementById('edit-village-name').value;
    if (!name) { showToast('Введіть назву', 'error'); return; }

    try {
        const res = await api(`/communities/${communityId}/villages/${villageId}`, {
            method: 'PUT', body: JSON.stringify({ name })
        });
        if (res.ok) { showToast('Село оновлено'); closeModal(); loadCommunities(); }
        else { const data = await res.json(); showToast(data.error || 'Помилка', 'error'); }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

async function deleteVillage(communityId, villageId, name) {
    if (!confirm(`Видалити село "${name}"?`)) return;
    try {
        const res = await api(`/communities/${communityId}/villages/${villageId}`, { method: 'DELETE' });
        if (res.ok) { showToast('Село видалено'); loadCommunities(); }
        else { const data = await res.json(); showToast(data.error || 'Помилка', 'error'); }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

// ═══════════════════════════════════════════════════════
// TEMPLATES
// ═══════════════════════════════════════════════════════

async function loadTemplates() {
    try {
        const res = await api('/templates');
        const templates = await res.json();
        const tbody = document.querySelector('#templates-table tbody');

        if (templates.length === 0) {
            tbody.innerHTML = '<tr><td colspan="5"><div class="empty-state"><p>Шаблонів немає. Завантажте перший шаблон.</p></div></td></tr>';
            return;
        }

        tbody.innerHTML = templates.map(t => `
            <tr>
                <td>${t.id}</td>
                <td><strong>${t.name}</strong></td>
                <td>${t.original_name || t.filename}</td>
                <td>${formatDate(t.uploaded_at)}</td>
                <td>
                    <div class="actions-cell">
                        <button class="btn btn-secondary btn-sm" onclick="downloadTemplate(${t.id})">Завантажити</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteTemplate(${t.id}, '${t.name}')">Видалити</button>
                    </div>
                </td>
            </tr>
        `).join('');
    } catch (err) {
        showToast('Помилка завантаження шаблонів', 'error');
    }
}

function showAddTemplateModal() {
    openModal('Завантажити шаблон', `
        <div class="form-group">
            <label>Назва шаблону</label>
            <input type="text" id="new-template-name" placeholder="Основний шаблон дистрибуції">
        </div>
        <div class="form-group">
            <label>Файл шаблону (.xlsb, .xlsx)</label>
            <div class="file-upload">
                <input type="file" id="new-template-file" accept=".xlsb,.xlsx,.xls">
                <div class="file-upload-text">
                    <strong>Натисніть</strong> або перетягніть файл сюди
                </div>
            </div>
        </div>
    `, `
        <button class="btn btn-secondary" onclick="closeModal()">Скасувати</button>
        <button class="btn btn-primary" onclick="uploadTemplate()">Завантажити</button>
    `);
}

async function uploadTemplate() {
    const name = document.getElementById('new-template-name').value;
    const fileInput = document.getElementById('new-template-file');

    if (!fileInput.files[0]) { showToast('Оберіть файл', 'error'); return; }

    const formData = new FormData();
    formData.append('name', name || fileInput.files[0].name);
    formData.append('file', fileInput.files[0]);

    try {
        const res = await api('/templates', { method: 'POST', body: formData });
        if (res.ok) {
            showToast('Шаблон завантажено');
            closeModal();
            loadTemplates();
        } else {
            const data = await res.json();
            showToast(data.error || 'Помилка', 'error');
        }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

function downloadTemplate(id) {
    const link = document.createElement('a');
    link.href = `${API_URL}/templates/${id}/download`;
    link.setAttribute('download', '');
    // Add auth header via fetch
    fetch(`${API_URL}/templates/${id}/download`, {
        headers: { 'Authorization': `Bearer ${authToken}` }
    }).then(res => res.blob()).then(blob => {
        const url = URL.createObjectURL(blob);
        link.href = url;
        link.click();
        URL.revokeObjectURL(url);
    }).catch(() => showToast('Помилка завантаження', 'error'));
}

async function deleteTemplate(id, name) {
    if (!confirm(`Видалити шаблон "${name}"?`)) return;
    try {
        const res = await api(`/templates/${id}`, { method: 'DELETE' });
        if (res.ok) { showToast('Шаблон видалено'); loadTemplates(); }
        else { const data = await res.json(); showToast(data.error || 'Помилка', 'error'); }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

// ═══════════════════════════════════════════════════════
// FILES
// ═══════════════════════════════════════════════════════

async function loadFiles() {
    try {
        const res = await api('/files');
        const files = await res.json();
        const tbody = document.querySelector('#files-table tbody');

        if (files.length === 0) {
            tbody.innerHTML = '<tr><td colspan="7"><div class="empty-state"><p>Файлів ще немає</p></div></td></tr>';
            return;
        }

        tbody.innerHTML = files.map(f => `
            <tr>
                <td>${f.id}</td>
                <td><strong>${f.display_name}</strong></td>
                <td>${f.user_name || '—'}</td>
                <td>${f.village_name ? `${f.village_name} (${f.community_name || ''})` : '—'}</td>
                <td><span class="badge badge-${f.status}">${f.status === 'active' ? 'Активний' : 'Закритий'}</span></td>
                <td>${formatDate(f.created_at)}</td>
                <td>
                    <div class="actions-cell">
                        <button class="btn btn-secondary btn-sm" onclick="showFileBackups(${f.id}, '${f.display_name}')">Бекапи</button>
                        <button class="btn btn-danger btn-sm" onclick="deleteFile(${f.id}, '${f.display_name}')">Видалити</button>
                    </div>
                </td>
            </tr>
        `).join('');
    } catch (err) {
        showToast('Помилка завантаження файлів', 'error');
    }
}

async function showFileBackups(fileId, displayName) {
    try {
        const res = await api(`/backups/${fileId}`);
        const backups = await res.json();

        let backupHTML = '';
        if (backups.length === 0) {
            backupHTML = '<div class="empty-state"><p>Бекапів немає</p></div>';
        } else {
            backupHTML = '<div style="max-height: 300px; overflow-y: auto;">' + backups.map(b => `
                <div class="village-item">
                    <span class="village-name">
                        ${formatDate(b.created_at)} — ${(b.size / 1024).toFixed(1)} KB
                        <span class="badge badge-${b.source === 'auto' ? 'user' : 'admin'}">${b.source}</span>
                    </span>
                    <button class="btn btn-secondary btn-sm" onclick="downloadBackup(${fileId}, ${b.id})">Завантажити</button>
                </div>
            `).join('') + '</div>';
        }

        openModal(`Бекапи: ${displayName}`, backupHTML, `
            <button class="btn btn-secondary" onclick="closeModal()">Закрити</button>
        `);
    } catch (err) {
        showToast('Помилка завантаження бекапів', 'error');
    }
}

function downloadBackup(fileId, backupId) {
    fetch(`${API_URL}/backups/${fileId}/${backupId}/download`, {
        headers: { 'Authorization': `Bearer ${authToken}` }
    }).then(res => {
        if (!res.ok) throw new Error('Download failed');
        const disposition = res.headers.get('Content-Disposition');
        let filename = `backup_${backupId}.xlsb`;
        if (disposition) {
            const match = disposition.match(/filename="?(.+)"?/);
            if (match) filename = match[1];
        }
        return res.blob().then(blob => ({ blob, filename }));
    }).then(({ blob, filename }) => {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        a.click();
        URL.revokeObjectURL(url);
    }).catch(() => showToast('Помилка завантаження', 'error'));
}

async function deleteFile(id, name) {
    if (!confirm(`Видалити файл "${name}" та всі його бекапи?`)) return;
    try {
        const res = await api(`/files/${id}`, { method: 'DELETE' });
        if (res.ok) { showToast('Файл видалено'); loadFiles(); }
        else { const data = await res.json(); showToast(data.error || 'Помилка', 'error'); }
    } catch (err) { showToast('Помилка з\'єднання', 'error'); }
}

// ═══════════════════════════════════════════════════════
// ACTIVE CONNECTIONS
// ═══════════════════════════════════════════════════════

let connectionsInterval = null;

function startConnectionsPolling() {
    if (connectionsInterval) clearInterval(connectionsInterval);
    connectionsInterval = setInterval(loadConnections, 10000); // every 10 seconds
}

async function loadConnections() {
    try {
        const res = await api('/connections');
        const connections = await res.json();
        const grid = document.getElementById('connections-grid');
        const badge = document.getElementById('connections-count');

        badge.textContent = connections.length;

        if (connections.length === 0) {
            grid.innerHTML = `
                <div class="empty-state">
                    <svg width="48" height="48" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5">
                        <path d="M22 12h-4l-3 9L9 3l-3 9H2"/>
                    </svg>
                    <p>Немає активних підключень</p>
                </div>`;
            return;
        }

        grid.innerHTML = connections.map(c => {
            const ago = timeAgo(c.lastSeen);
            const initials = (c.fullName || c.username).charAt(0).toUpperCase();

            // Active distributions
            let distHTML = '';
            if (c.activeDistributions && c.activeDistributions.length > 0) {
                const distItems = c.activeDistributions.map(d =>
                    `<span class="conn-tag">\ud83d\udcca ${d.displayName} <small>(${timeAgo(d.startedAt)})</small></span>`
                ).join('');
                distHTML = `<div class="connection-distributions">${distItems}</div>`;
            }

            // Last backup
            let backupHTML = '';
            if (c.lastBackupAt) {
                backupHTML = `<div class="connection-backup">\ud83d\udcbe \u041e\u0441\u0442\u0430\u043d\u043d\u0456\u0439 \u0431\u0435\u043a\u0430\u043f: ${timeAgo(c.lastBackupAt)}</div>`;
            } else {
                backupHTML = `<div class="connection-backup connection-backup-none">\ud83d\udcbe \u0411\u0435\u043a\u0430\u043f\u0456\u0432 \u0449\u0435 \u043d\u0435 \u0431\u0443\u043b\u043e</div>`;
            }

            return `
                <div class="connection-card">
                    <div class="connection-card-top">
                        <div class="connection-avatar">${initials}</div>
                        <div class="connection-info">
                            <div class="connection-name">${c.fullName || c.username}</div>
                            <div class="connection-meta">
                                <span class="connection-user">@${c.username}</span>
                                <span class="connection-dot">&bull;</span>
                                <span class="connection-ip">${c.ip}</span>
                            </div>
                            <div class="connection-time">
                                <span class="connection-pulse"></span>
                                ${ago}
                            </div>
                        </div>
                    </div>
                    ${distHTML}
                    ${backupHTML}
                </div>`;
        }).join('');
    } catch (err) {
        // Silently fail — we don't want toast spam from polling
    }
}

function timeAgo(isoString) {
    const diff = Date.now() - new Date(isoString).getTime();
    const seconds = Math.floor(diff / 1000);
    if (seconds < 10) return 'щойно';
    if (seconds < 60) return `${seconds} сек тому`;
    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) return `${minutes} хв тому`;
    return 'давно';
}

