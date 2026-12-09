const state = {
  settings: null,
  services: [],
  selectedServiceId: null,
  selectedDate: null,
  selectedSlot: null,
};

const DOW_LABELS = ['CN', 'T2', 'T3', 'T4', 'T5', 'T6', 'T7'];
const STATUS_LABELS = {
  confirmed: 'Đã xác nhận',
  pending: 'Chờ xác nhận',
  completed: 'Đã hoàn thành',
  cancelled: 'Đã huỷ',
};

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatVnd(amount) {
  return Number(amount || 0).toLocaleString('vi-VN') + 'đ';
}

function formatLocalDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatDisplayDate(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(y, m - 1, d);
  return `${DOW_LABELS[dt.getDay()]}, ${String(d).padStart(2, '0')}/${String(m).padStart(2, '0')}/${y}`;
}

async function init() {
  try {
    const res = await fetch('/api/public/config');
    const data = await res.json();
    state.settings = data.settings;
    state.services = data.services || [];

    document.title = `Đặt lịch - ${state.settings.brandName}`;
    document.getElementById('navBrandName').textContent = state.settings.brandName;
    document.getElementById('heroTitle').textContent = state.settings.brandName;
    document.getElementById('heroBio').textContent = state.settings.bio;
    document.getElementById('heroTrainer').textContent = `👤 ${state.settings.trainerName}`;
    document.getElementById('heroLocation').textContent = `📍 ${state.settings.location}`;

    const phoneEl = document.getElementById('heroPhone');
    if (state.settings.phone) {
      const cleanTel = String(state.settings.phone).replace(/[^0-9+]/g, '');
      phoneEl.href = `tel:${cleanTel}`;
      phoneEl.textContent = `📞 ${state.settings.phone}`;
      phoneEl.classList.remove('hidden');
    } else {
      phoneEl.classList.add('hidden');
    }

    const zaloEl = document.getElementById('heroZalo');
    if (state.settings.zaloLink) {
      zaloEl.href = state.settings.zaloLink;
      zaloEl.classList.remove('hidden');
    } else {
      zaloEl.classList.add('hidden');
    }

    if (state.services.length > 0) {
      state.selectedServiceId = state.services[0].id;
    }

    renderServices();
    renderDates();
    await loadSlots();
    updateSummary();
  } catch (err) {
    document.getElementById('serviceList').innerHTML =
      '<div class="empty-state">Không thể tải dữ liệu. Vui lòng thử lại sau.</div>';
  }
}

function renderServices() {
  const list = document.getElementById('serviceList');
  if (state.services.length === 0) {
    list.innerHTML = '<div class="empty-state">Hiện chưa có gói dịch vụ nào.</div>';
    return;
  }

  list.innerHTML = state.services
    .map((s) => {
      const selected = s.id === state.selectedServiceId ? 'selected' : '';
      return `
        <button type="button" class="service-item ${selected}" data-id="${escapeHtml(s.id)}">
          <div class="service-top">
            <span class="service-name">${escapeHtml(s.name)}</span>
            <span class="service-price">${formatVnd(s.priceVnd)}</span>
          </div>
          <div class="service-meta">
            <span>⏱ ${s.durationMinutes} phút</span>
            ${s.tag ? `<span class="tag">${escapeHtml(s.tag)}</span>` : ''}
          </div>
          ${s.description ? `<div class="service-desc">${escapeHtml(s.description)}</div>` : ''}
        </button>
      `;
    })
    .join('');

  list.querySelectorAll('.service-item').forEach((btn) => {
    btn.addEventListener('click', async () => {
      state.selectedServiceId = btn.dataset.id;
      state.selectedSlot = null;
      renderServices();
      await loadSlots();
      updateSummary();
    });
  });
}

function renderDates() {
  const strip = document.getElementById('dateStrip');
  const maxDays = Number(state.settings?.maxAdvanceDays) || 21;
  const today = new Date();
  const chips = [];

  for (let i = 0; i < maxDays; i++) {
    const dt = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const dateStr = formatLocalDate(dt);
    if (!state.selectedDate && i === 0) {
      state.selectedDate = dateStr;
    }
    const dowLabel = i === 0 ? 'Hôm nay' : i === 1 ? 'Ngày mai' : DOW_LABELS[dt.getDay()];
    const dayLabel = `${dt.getDate()}/${dt.getMonth() + 1}`;
    const selected = dateStr === state.selectedDate ? 'selected' : '';

    chips.push(`
      <button type="button" class="date-chip ${selected}" data-date="${dateStr}">
        <span class="dow">${dowLabel}</span>
        <span class="day">${dayLabel}</span>
      </button>
    `);
  }

  strip.innerHTML = chips.join('');
  strip.querySelectorAll('.date-chip').forEach((chip) => {
    chip.addEventListener('click', async () => {
      state.selectedDate = chip.dataset.date;
      state.selectedSlot = null;
      renderDates();
      await loadSlots();
      updateSummary();
    });
  });
}

async function loadSlots() {
  const container = document.getElementById('slotsContainer');
  if (!state.selectedServiceId || !state.selectedDate) {
    container.innerHTML = '<div class="empty-state">Vui lòng chọn gói và ngày.</div>';
    return;
  }

  container.innerHTML = '<div class="empty-state">Đang kiểm tra giờ trống...</div>';
  try {
    const res = await fetch(
      `/api/public/slots?date=${encodeURIComponent(state.selectedDate)}&serviceId=${encodeURIComponent(
        state.selectedServiceId
      )}`
    );
    const data = await res.json();

    if (!data.slots || data.slots.length === 0) {
      const reason = data.reason ? ` (${escapeHtml(data.reason)})` : '';
      container.innerHTML = `<div class="empty-state">Không còn khung giờ trống vào ngày này${reason}. Bạn hãy chọn ngày khác nhé!</div>`;
      return;
    }

    container.innerHTML = `
      <div class="slots-grid">
        ${data.slots
          .map((slot) => {
            const selected =
              state.selectedSlot && state.selectedSlot.startTime === slot.startTime ? 'selected' : '';
            return `<button type="button" class="slot-btn ${selected}" data-start="${slot.startTime}" data-end="${slot.endTime}">${slot.startTime}</button>`;
          })
          .join('')}
      </div>
    `;

    container.querySelectorAll('.slot-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.selectedSlot = {
          startTime: btn.dataset.start,
          endTime: btn.dataset.end,
        };
        container.querySelectorAll('.slot-btn').forEach((b) => b.classList.remove('selected'));
        btn.classList.add('selected');
        updateSummary();
      });
    });
  } catch (err) {
    container.innerHTML = '<div class="empty-state">Lỗi tải khung giờ. Vui lòng thử lại.</div>';
  }
}

function updateSummary() {
  const service = state.services.find((s) => s.id === state.selectedServiceId);
  const bar = document.getElementById('summaryBar');
  const submitBtn = document.getElementById('submitBtn');

  if (service && state.selectedDate && state.selectedSlot) {
    document.getElementById('summaryService').textContent = `${service.name} (${service.durationMinutes} phút)`;
    document.getElementById('summaryDateTime').textContent = `${formatDisplayDate(
      state.selectedDate
    )} • ${state.selectedSlot.startTime} - ${state.selectedSlot.endTime}`;
    document.getElementById('summaryPrice').textContent = formatVnd(service.priceVnd);
    bar.classList.remove('hidden');
    submitBtn.disabled = false;
  } else {
    bar.classList.add('hidden');
    submitBtn.disabled = true;
  }
}

document.querySelectorAll('.chip-btn').forEach((chip) => {
  chip.addEventListener('click', () => {
    const textarea = document.getElementById('customerNote');
    const text = chip.dataset.note;
    if (!textarea.value.includes(text)) {
      textarea.value = textarea.value ? `${textarea.value}, ${text}` : text;
    }
  });
});

document.getElementById('bookingForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const errorBox = document.getElementById('formError');
  errorBox.classList.add('hidden');

  if (!state.selectedServiceId || !state.selectedDate || !state.selectedSlot) {
    errorBox.textContent = 'Vui lòng chọn gói dịch vụ, ngày và khung giờ.';
    errorBox.classList.remove('hidden');
    return;
  }

  const submitBtn = document.getElementById('submitBtn');
  submitBtn.disabled = true;
  submitBtn.textContent = 'Đang xử lý...';

  try {
    const res = await fetch('/api/public/bookings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        serviceId: state.selectedServiceId,
        date: state.selectedDate,
        startTime: state.selectedSlot.startTime,
        customerName: document.getElementById('customerName').value,
        customerPhone: document.getElementById('customerPhone').value,
        customerEmail: document.getElementById('customerEmail').value,
        note: document.getElementById('customerNote').value,
      }),
    });

    const data = await res.json();
    if (!res.ok) {
      errorBox.textContent = data.error || 'Đặt lịch thất bại.';
      errorBox.classList.remove('hidden');
      await loadSlots();
      return;
    }

    showConfirmation(data.booking);
  } catch (err) {
    errorBox.textContent = 'Lỗi kết nối. Vui lòng thử lại.';
    errorBox.classList.remove('hidden');
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'Xác nhận đặt lịch';
  }
});

function buildGoogleCalendarUrl(booking) {
  const [y, m, d] = booking.date.split('-');
  const start = `${y}${m}${d}T${booking.startTime.replace(':', '')}00`;
  const end = `${y}${m}${d}T${booking.endTime.replace(':', '')}00`;
  const params = new URLSearchParams({
    action: 'TEMPLATE',
    text: `${booking.serviceName} - ${state.settings.brandName}`,
    dates: `${start}/${end}`,
    ctz: 'Asia/Ho_Chi_Minh',
    details: `Mã lịch: ${booking.code}\nKhách hàng: ${booking.customerName}\nGhi chú: ${booking.note || 'Không có'}`,
    location: state.settings.location || '',
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

function showConfirmation(booking) {
  document.getElementById('bookingFlow').classList.add('hidden');
  document.getElementById('confirmView').classList.remove('hidden');
  document.getElementById('confirmCode').textContent = booking.code;

  document.getElementById('confirmDetails').innerHTML = `
    <div class="confirm-row"><span>Trạng thái</span><strong>${escapeHtml(STATUS_LABELS[booking.status] || booking.status)}</strong></div>
    <div class="confirm-row"><span>Dịch vụ</span><strong>${escapeHtml(booking.serviceName)}</strong></div>
    <div class="confirm-row"><span>Thời gian</span><strong>${formatDisplayDate(booking.date)} (${booking.startTime} - ${booking.endTime})</strong></div>
    <div class="confirm-row"><span>Khách hàng</span><strong>${escapeHtml(booking.customerName)}</strong></div>
    <div class="confirm-row"><span>Số điện thoại</span><strong>${escapeHtml(booking.customerPhone)}</strong></div>
    <div class="confirm-row"><span>Chi phí dự kiến</span><strong>${formatVnd(booking.priceVnd)}</strong></div>
    <div class="confirm-row"><span>Địa điểm</span><strong>${escapeHtml(state.settings.location)}</strong></div>
  `;

  document.getElementById('googleCalLink').href = buildGoogleCalendarUrl(booking);
  document.getElementById('icsDownloadLink').href = `/api/public/bookings/${encodeURIComponent(booking.code)}/ics`;

  const zaloBtn = document.getElementById('confirmZaloLink');
  if (state.settings.zaloLink) {
    zaloBtn.href = state.settings.zaloLink;
    zaloBtn.classList.remove('hidden');
  } else {
    zaloBtn.classList.add('hidden');
  }

  window.scrollTo({ top: 0, behavior: 'smooth' });
}

document.getElementById('bookAnotherBtn').addEventListener('click', async () => {
  state.selectedSlot = null;
  document.getElementById('bookingForm').reset();
  document.getElementById('confirmView').classList.add('hidden');
  document.getElementById('bookingFlow').classList.remove('hidden');
  await loadSlots();
  updateSummary();
});

// Lookup modal
const lookupModal = document.getElementById('lookupModal');
document.getElementById('openLookupBtn').addEventListener('click', () => {
  lookupModal.classList.remove('hidden');
  document.getElementById('lookupCodeInput').focus();
});
document.getElementById('closeLookupBtn').addEventListener('click', () => {
  lookupModal.classList.add('hidden');
});
lookupModal.addEventListener('click', (e) => {
  if (e.target === lookupModal) lookupModal.classList.add('hidden');
});

document.getElementById('lookupSubmitBtn').addEventListener('click', async () => {
  const code = document.getElementById('lookupCodeInput').value.trim();
  const resultEl = document.getElementById('lookupResult');
  if (!code) return;

  resultEl.innerHTML = '<div class="empty-state">Đang tìm...</div>';
  try {
    const res = await fetch(`/api/public/bookings/${encodeURIComponent(code)}`);
    const data = await res.json();
    if (!res.ok) {
      resultEl.innerHTML = `<div class="alert-error">${escapeHtml(data.error || 'Không tìm thấy.')}</div>`;
      return;
    }
    const b = data.booking;
    resultEl.innerHTML = `
      <div class="confirm-details" style="margin-top: 10px; margin-bottom: 0;">
        <div class="confirm-row"><span>Mã lịch</span><strong>${escapeHtml(b.code)}</strong></div>
        <div class="confirm-row"><span>Trạng thái</span><strong>${escapeHtml(STATUS_LABELS[b.status] || b.status)}</strong></div>
        <div class="confirm-row"><span>Dịch vụ</span><strong>${escapeHtml(b.serviceName)}</strong></div>
        <div class="confirm-row"><span>Thời gian</span><strong>${formatDisplayDate(b.date)} (${b.startTime} - ${b.endTime})</strong></div>
        <div class="confirm-row"><span>Khách hàng</span><strong>${escapeHtml(b.customerName)}</strong></div>
      </div>
    `;
  } catch (err) {
    resultEl.innerHTML = '<div class="alert-error">Lỗi kết nối.</div>';
  }
});

init();
