const adminState = {
  pin: sessionStorage.getItem('stretch_admin_pin') || '',
  data: null,
  filter: 'upcoming',
  blockedDates: [],
};

const DOW_NAMES = {
  0: 'Chủ nhật',
  1: 'Thứ 2',
  2: 'Thứ 3',
  3: 'Thứ 4',
  4: 'Thứ 5',
  5: 'Thứ 6',
  6: 'Thứ 7',
};

const STATUS_MAP = {
  confirmed: { label: 'Đã xác nhận', cls: 'badge-confirmed' },
  completed: { label: 'Hoàn thành', cls: 'badge-completed' },
  cancelled: { label: 'Đã huỷ', cls: 'badge-cancelled' },
  pending: { label: 'Chờ duyệt', cls: 'badge-pending' },
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatVnd(n) {
  return Number(n || 0).toLocaleString('vi-VN') + 'đ';
}

function todayStr() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function apiFetch(url, options = {}) {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      'x-admin-pin': adminState.pin,
      ...(options.headers || {}),
    },
  });
  if (res.status === 401) {
    logout();
    throw new Error('Phiên đăng nhập hết hạn.');
  }
  const json = await res.json();
  if (!res.ok) throw new Error(json.error || 'Có lỗi xảy ra');
  return json;
}

function logout() {
  adminState.pin = '';
  sessionStorage.removeItem('stretch_admin_pin');
  document.getElementById('dashboard').classList.add('hidden');
  document.getElementById('logoutBtn').classList.add('hidden');
  document.getElementById('loginCard').classList.remove('hidden');
}

document.getElementById('logoutBtn').addEventListener('click', logout);

document.getElementById('loginForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errEl = document.getElementById('loginError');
  errEl.classList.add('hidden');
  const pin = document.getElementById('pinInput').value.trim();

  try {
    const res = await fetch('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin }),
    });
    const data = await res.json();
    if (!res.ok) {
      errEl.textContent = data.error || 'Mã PIN không đúng.';
      errEl.classList.remove('hidden');
      return;
    }
    adminState.pin = pin;
    sessionStorage.setItem('stretch_admin_pin', pin);
    document.getElementById('pinInput').value = '';
    await loadDashboard();
  } catch (err) {
    errEl.textContent = 'Không thể kết nối server.';
    errEl.classList.remove('hidden');
  }
});

async function loadDashboard() {
  const data = await apiFetch('/api/admin/data');
  adminState.data = data;
  adminState.blockedDates = [...(data.settings.blockedDates || [])];

  document.getElementById('loginCard').classList.add('hidden');
  document.getElementById('dashboard').classList.remove('hidden');
  document.getElementById('logoutBtn').classList.remove('hidden');

  const bookingUrl = window.location.origin + '/';
  document.getElementById('shareLinkText').textContent = bookingUrl;

  renderStats();
  renderBookings();
  renderServices();
  renderSettings();
}

document.getElementById('copyLinkBtn').addEventListener('click', async () => {
  const url = window.location.origin + '/';
  await navigator.clipboard.writeText(url);
  const btn = document.getElementById('copyLinkBtn');
  btn.textContent = '✓ Đã copy!';
  setTimeout(() => (btn.textContent = '📋 Copy Link'), 2000);
});

function renderStats() {
  const today = todayStr();
  const bookings = adminState.data.bookings;
  const todayCount = bookings.filter((b) => b.date === today && b.status !== 'cancelled').length;
  const upcomingCount = bookings.filter((b) => b.date >= today && b.status === 'confirmed').length;
  const completedCount = bookings.filter((b) => b.status === 'completed').length;
  const revenue = bookings
    .filter((b) => b.status === 'completed' || b.status === 'confirmed')
    .reduce((sum, b) => sum + Number(b.priceVnd || 0), 0);

  document.getElementById('statsGrid').innerHTML = `
    <div class="stat-card"><div class="stat-label">Lịch hôm nay</div><div class="stat-value">${todayCount}</div></div>
    <div class="stat-card"><div class="stat-label">Sắp tới</div><div class="stat-value">${upcomingCount}</div></div>
    <div class="stat-card"><div class="stat-label">Đã hoàn thành</div><div class="stat-value">${completedCount}</div></div>
    <div class="stat-card"><div class="stat-label">Doanh thu dự kiến</div><div class="stat-value">${formatVnd(revenue)}</div></div>
  `;
}

function renderBookings() {
  const listEl = document.getElementById('bookingsList');
  const today = todayStr();
  let items = adminState.data.bookings;

  if (adminState.filter === 'today') {
    items = items.filter((b) => b.date === today && b.status !== 'cancelled');
  } else if (adminState.filter === 'upcoming') {
    items = items.filter((b) => b.date >= today && b.status !== 'cancelled');
  } else if (adminState.filter === 'cancelled') {
    items = items.filter((b) => b.status === 'cancelled');
  }

  if (items.length === 0) {
    listEl.innerHTML = '<div class="empty-state">Chưa có lịch hẹn nào trong mục này.</div>';
    return;
  }

  listEl.innerHTML = items
    .map((b) => {
      const st = STATUS_MAP[b.status] || { label: b.status, cls: '' };
      const cleanTel = String(b.customerPhone || '').replace(/[^0-9+]/g, '');
      return `
        <div class="booking-card">
          <div class="booking-head">
            <div>
              <strong>${escapeHtml(b.date)} • ${escapeHtml(b.startTime)} - ${escapeHtml(b.endTime)}</strong>
              <span style="color: var(--text-muted); font-size: 12px; margin-left: 8px;">#${escapeHtml(b.code)}</span>
            </div>
            <span class="badge ${st.cls}">${st.label}</span>
          </div>
          <div style="font-size: 14px;">
            <div><strong>${escapeHtml(b.customerName)}</strong> — <a href="tel:${escapeHtml(cleanTel)}">${escapeHtml(b.customerPhone)}</a>${b.customerEmail ? ` • <span style="color: var(--text-muted); font-size: 13px;">${escapeHtml(b.customerEmail)}</span>` : ''}</div>
            <div style="color: var(--text-muted); margin-top: 2px;">${escapeHtml(b.serviceName)} (${b.durationMinutes}p • ${formatVnd(b.priceVnd)})</div>
            ${b.note ? `<div style="margin-top: 4px; font-size: 13px; background: var(--bg); padding: 6px 10px; border-radius: 6px;">📝 ${escapeHtml(b.note)}</div>` : ''}
          </div>
          <div class="booking-actions">
            ${cleanTel ? `<a class="btn btn-outline btn-sm" href="tel:${escapeHtml(cleanTel)}">📞 Gọi khách</a>` : ''}
            ${cleanTel ? `<a class="btn btn-outline btn-sm" href="https://zalo.me/${escapeHtml(cleanTel)}" target="_blank" rel="noopener">💬 Zalo khách</a>` : ''}
            ${b.status === 'pending' ? `<button class="btn btn-primary btn-sm" onclick="updateStatus('${b.id}', 'confirmed')">✓ Xác nhận (Khoá giờ)</button>` : ''}
            ${b.status === 'confirmed' ? `<button class="btn btn-primary btn-sm" onclick="updateStatus('${b.id}', 'completed')">✓ Hoàn thành</button>` : ''}
            ${b.status !== 'cancelled' ? `<button class="btn btn-outline btn-sm" onclick="updateStatus('${b.id}', 'cancelled')">Huỷ lịch</button>` : ''}
            ${b.status === 'cancelled' ? `<button class="btn btn-outline btn-sm" onclick="updateStatus('${b.id}', 'confirmed')">Khôi phục</button>` : ''}
            <button class="btn btn-ghost btn-sm" style="color: var(--danger);" onclick="deleteBooking('${b.id}')">Xoá</button>
          </div>
        </div>
      `;
    })
    .join('');
}

window.updateStatus = async (id, status) => {
  await apiFetch(`/api/admin/bookings/${id}`, {
    method: 'PATCH',
    body: JSON.stringify({ status }),
  });
  await loadDashboard();
};

window.deleteBooking = async (id) => {
  if (!confirm('Bạn chắc chắn muốn xoá lịch hẹn này?')) return;
  await apiFetch(`/api/admin/bookings/${id}`, { method: 'DELETE' });
  await loadDashboard();
};

document.querySelectorAll('.filter-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.filter-btn').forEach((b) => b.classList.remove('active', 'btn-primary'));
    btn.classList.add('active');
    adminState.filter = btn.dataset.filter;
    renderBookings();
  });
});

// Tabs
document.querySelectorAll('.tab-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    ['bookings', 'services', 'settings'].forEach((t) => {
      document.getElementById(`tab-${t}`).classList.toggle('hidden', t !== btn.dataset.tab);
    });
  });
});

// Services
function renderServices() {
  const listEl = document.getElementById('adminServicesList');
  const services = adminState.data.services;
  listEl.innerHTML = services
    .map(
      (s) => `
      <div class="booking-card" style="display: flex; justify-content: space-between; align-items: center; gap: 12px; flex-wrap: wrap;">
        <div>
          <strong>${escapeHtml(s.name)}</strong> ${!s.active ? '<span class="badge badge-cancelled">Đang ẩn</span>' : ''}
          <div style="font-size: 13px; color: var(--text-muted);">${s.durationMinutes} phút • ${formatVnd(s.priceVnd)}</div>
          ${s.description ? `<div style="font-size: 12px; color: var(--text-muted);">${escapeHtml(s.description)}</div>` : ''}
        </div>
        <div style="display: flex; gap: 6px;">
          <button class="btn btn-outline btn-sm" onclick="toggleService('${s.id}', ${!s.active})">${s.active ? 'Ẩn' : 'Hiện'}</button>
          <button class="btn btn-ghost btn-sm" style="color: var(--danger);" onclick="deleteService('${s.id}')">Xoá</button>
        </div>
      </div>
    `
    )
    .join('');
}

window.toggleService = async (id, active) => {
  await apiFetch(`/api/admin/services/${id}`, {
    method: 'PUT',
    body: JSON.stringify({ active }),
  });
  await loadDashboard();
};

window.deleteService = async (id) => {
  if (!confirm('Xoá gói dịch vụ này?')) return;
  await apiFetch(`/api/admin/services/${id}`, { method: 'DELETE' });
  await loadDashboard();
};

document.getElementById('addServiceForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  await apiFetch('/api/admin/services', {
    method: 'POST',
    body: JSON.stringify({
      name: document.getElementById('newSvcName').value,
      durationMinutes: Number(document.getElementById('newSvcDuration').value),
      priceVnd: Number(document.getElementById('newSvcPrice').value),
      tag: document.getElementById('newSvcTag').value,
      description: document.getElementById('newSvcDesc').value,
    }),
  });
  e.target.reset();
  await loadDashboard();
});

// Settings
function renderSettings() {
  const s = adminState.data.settings;
  document.getElementById('setBrandName').value = s.brandName || '';
  document.getElementById('setTrainerName').value = s.trainerName || '';
  document.getElementById('setPhone').value = s.phone || '';
  document.getElementById('setBio').value = s.bio || '';
  document.getElementById('setLocation').value = s.location || '';
  document.getElementById('setZaloLink').value = s.zaloLink || '';
  document.getElementById('setNtfyTopic').value = s.ntfyTopic || '';
  document.getElementById('setTgToken').value = s.telegramBotToken || '';
  document.getElementById('setTgChatId').value = s.telegramChatId || '';
  document.getElementById('setGmailUser').value = s.gmailUser || '';
  document.getElementById('setGmailPass').value = s.gmailAppPassword || '';
  document.getElementById('setInterval').value = s.slotIntervalMinutes || 30;
  document.getElementById('setBuffer').value = s.bufferMinutes || 15;

  const order = [1, 2, 3, 4, 5, 6, 0];
  document.getElementById('workingHoursEditor').innerHTML = order
    .map((dow) => {
      const wh = s.workingHours[String(dow)] || { enabled: false, start: '08:00', end: '18:00', breakStart: '', breakEnd: '' };
      return `
        <div class="schedule-row" data-dow="${dow}">
          <label style="display: flex; align-items: center; gap: 6px; font-weight: 600;">
            <input type="checkbox" class="wh-enabled" ${wh.enabled ? 'checked' : ''} />
            ${DOW_NAMES[dow]}
          </label>
          <input type="time" class="form-control wh-start" value="${wh.start || '08:00'}" />
          <input type="time" class="form-control wh-end" value="${wh.end || '18:00'}" />
          <input type="time" class="form-control wh-bstart" value="${wh.breakStart || ''}" title="Nghỉ từ" />
          <input type="time" class="form-control wh-bend" value="${wh.breakEnd || ''}" title="Nghỉ đến" />
        </div>
      `;
    })
    .join('');

  renderBlockedDates();
}

function renderBlockedDates() {
  const el = document.getElementById('blockedDatesList');
  if (adminState.blockedDates.length === 0) {
    el.innerHTML = '<span style="font-size: 13px; color: var(--text-muted);">Chưa có ngày nghỉ nào.</span>';
    return;
  }
  el.innerHTML = adminState.blockedDates
    .map(
      (d) => `
      <span class="chip-btn" style="display: inline-flex; align-items: center; gap: 6px;">
        ${escapeHtml(d)}
        <button type="button" style="border:none; background:none; cursor:pointer; color:var(--danger); font-weight:700;" onclick="removeBlockedDate('${d}')">✕</button>
      </span>
    `
    )
    .join('');
}

window.removeBlockedDate = (d) => {
  adminState.blockedDates = adminState.blockedDates.filter((x) => x !== d);
  renderBlockedDates();
};

document.getElementById('addBlockedDateBtn').addEventListener('click', () => {
  const val = document.getElementById('blockDateInput').value;
  if (val && !adminState.blockedDates.includes(val)) {
    adminState.blockedDates.push(val);
    adminState.blockedDates.sort();
    renderBlockedDates();
  }
});

document.getElementById('settingsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const workingHours = {};
  document.querySelectorAll('.schedule-row').forEach((row) => {
    const dow = row.dataset.dow;
    workingHours[dow] = {
      enabled: row.querySelector('.wh-enabled').checked,
      start: row.querySelector('.wh-start').value,
      end: row.querySelector('.wh-end').value,
      breakStart: row.querySelector('.wh-bstart').value,
      breakEnd: row.querySelector('.wh-bend').value,
    };
  });

  const payload = {
    brandName: document.getElementById('setBrandName').value,
    trainerName: document.getElementById('setTrainerName').value,
    phone: document.getElementById('setPhone').value,
    bio: document.getElementById('setBio').value,
    location: document.getElementById('setLocation').value,
    zaloLink: document.getElementById('setZaloLink').value,
    ntfyTopic: document.getElementById('setNtfyTopic').value.trim(),
    telegramBotToken: document.getElementById('setTgToken').value.trim(),
    telegramChatId: document.getElementById('setTgChatId').value.trim(),
    gmailUser: document.getElementById('setGmailUser').value.trim(),
    gmailAppPassword: document.getElementById('setGmailPass').value.trim(),
    slotIntervalMinutes: Number(document.getElementById('setInterval').value),
    bufferMinutes: Number(document.getElementById('setBuffer').value),
    workingHours,
    blockedDates: adminState.blockedDates,
  };

  const newPin = document.getElementById('setNewPin').value.trim();
  if (newPin.length >= 4) {
    payload.newAdminPin = newPin;
  }

  await apiFetch('/api/admin/settings', {
    method: 'PUT',
    body: JSON.stringify(payload),
  });

  if (newPin.length >= 4) {
    adminState.pin = newPin;
    sessionStorage.setItem('stretch_admin_pin', newPin);
    document.getElementById('setNewPin').value = '';
  }

  const msg = document.getElementById('settingsSavedMsg');
  msg.textContent = '✓ Đã lưu cài đặt!';
  setTimeout(() => (msg.textContent = ''), 2500);
  await loadDashboard();
});

document.getElementById('testNtfyBtn').addEventListener('click', async () => {
  const msgEl = document.getElementById('testNtfyMsg');
  msgEl.textContent = 'Đang gửi...';
  msgEl.style.color = 'var(--text-muted)';
  try {
    await apiFetch('/api/admin/test-ntfy', {
      method: 'POST',
      body: JSON.stringify({
        ntfyTopic: document.getElementById('setNtfyTopic').value.trim(),
      }),
    });
    msgEl.textContent = '✓ Đã gửi! Hãy kiểm tra app ntfy trên điện thoại.';
    msgEl.style.color = 'var(--primary)';
  } catch (err) {
    msgEl.textContent = '✕ ' + err.message;
    msgEl.style.color = 'var(--danger)';
  }
});

document.getElementById('testEmailBtn').addEventListener('click', async () => {
  const msgEl = document.getElementById('testEmailMsg');
  msgEl.textContent = 'Đang gửi...';
  msgEl.style.color = 'var(--text-muted)';
  try {
    await apiFetch('/api/admin/test-email', {
      method: 'POST',
      body: JSON.stringify({
        gmailUser: document.getElementById('setGmailUser').value.trim(),
        gmailAppPassword: document.getElementById('setGmailPass').value.trim(),
      }),
    });
    msgEl.textContent = '✓ Đã gửi email thử vào Gmail của bạn!';
    msgEl.style.color = 'var(--primary)';
  } catch (err) {
    msgEl.textContent = '✕ ' + err.message;
    msgEl.style.color = 'var(--danger)';
  }
});

document.getElementById('testTgBtn').addEventListener('click', async () => {
  const msgEl = document.getElementById('testTgMsg');
  msgEl.textContent = 'Đang gửi...';
  msgEl.style.color = 'var(--text-muted)';
  try {
    await apiFetch('/api/admin/test-telegram', {
      method: 'POST',
      body: JSON.stringify({
        telegramBotToken: document.getElementById('setTgToken').value.trim(),
        telegramChatId: document.getElementById('setTgChatId').value.trim(),
      }),
    });
    msgEl.textContent = '✓ Đã gửi! Hãy kiểm tra Telegram trên điện thoại.';
    msgEl.style.color = 'var(--primary)';
  } catch (err) {
    msgEl.textContent = '✕ ' + err.message;
    msgEl.style.color = 'var(--danger)';
  }
});

if (adminState.pin) {
  loadDashboard().catch(() => logout());
}
