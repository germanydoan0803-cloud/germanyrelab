const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DATA_DIR = path.join(__dirname);
const DB_PATH = path.join(DATA_DIR, 'db.json');

const DEFAULT_DB = {
  settings: {
    brandName: 'Germany ReLab',
    trainerName: 'Germany ReLab Team',
    bio: 'MASSAGE • PHỤC HỒI • TÁI TẠO',
    location: 'Liên hệ Zalo 0909.05.4510 để xác nhận địa điểm',
    phone: '0909.05.4510',
    zaloLink: 'https://zalo.me/0909054510',
    ntfyTopic: process.env.NTFY_TOPIC || '',
    telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: process.env.TELEGRAM_CHAT_ID || '',
    gmailUser: process.env.GMAIL_USER || '',
    gmailAppPassword: process.env.GMAIL_APP_PASSWORD || '',
    adminPin: process.env.ADMIN_PIN || '1234',
    slotIntervalMinutes: 30,
    bufferMinutes: 15,
    maxAdvanceDays: 30,
    workingHours: {
      0: { enabled: true, start: '10:00', end: '21:00', breakStart: '', breakEnd: '' },
      1: { enabled: true, start: '18:00', end: '21:00', breakStart: '', breakEnd: '' },
      2: { enabled: true, start: '18:00', end: '21:00', breakStart: '', breakEnd: '' },
      3: { enabled: true, start: '18:00', end: '21:00', breakStart: '', breakEnd: '' },
      4: { enabled: true, start: '18:00', end: '21:00', breakStart: '', breakEnd: '' },
      5: { enabled: true, start: '18:00', end: '21:00', breakStart: '', breakEnd: '' },
      6: { enabled: true, start: '15:00', end: '21:00', breakStart: '', breakEnd: '' },
    },
    blockedDates: [],
  },
  services: [
    {
      id: 'tri-lieu-60',
      name: '60 PHÚT — Trị liệu theo vùng',
      durationMinutes: 60,
      priceVnd: 250000,
      description: 'Cổ vai gáy - Lưng / Lưng và chi dưới',
      tag: '250K',
      active: true,
    },
    {
      id: 'tri-lieu-90',
      name: '90 PHÚT — Trị liệu chuyên sâu',
      durationMinutes: 90,
      priceVnd: 375000,
      description: 'Cổ vai gáy - Lưng - Chân',
      tag: '375K',
      active: true,
    },
    {
      id: 'tri-lieu-120',
      name: '120 PHÚT — Full body',
      durationMinutes: 120,
      priceVnd: 500000,
      description: 'Full body — Phục hồi & tái tạo toàn thân',
      tag: '500K',
      active: true,
    },
  ],
  bookings: [],
};

function readDb() {
  if (!fs.existsSync(DB_PATH)) {
    fs.writeFileSync(DB_PATH, JSON.stringify(DEFAULT_DB, null, 2), 'utf8');
    return structuredClone(DEFAULT_DB);
  }
  const raw = fs.readFileSync(DB_PATH, 'utf8');
  return JSON.parse(raw);
}

function writeDb(db) {
  const tmpPath = `${DB_PATH}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(db, null, 2), 'utf8');
  fs.renameSync(tmpPath, DB_PATH);
}

function timeToMinutes(hhmm) {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function minutesToTime(mins) {
  const h = String(Math.floor(mins / 60)).padStart(2, '0');
  const m = String(mins % 60).padStart(2, '0');
  return `${h}:${m}`;
}

function formatLocalDate(dateObj) {
  const y = dateObj.getFullYear();
  const m = String(dateObj.getMonth() + 1).padStart(2, '0');
  const d = String(dateObj.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getAvailableSlots(db, dateStr, serviceId) {
  const service = db.services.find((s) => s.id === serviceId && s.active);
  if (!service) {
    return { error: 'Không tìm thấy gói dịch vụ.' };
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) {
    return { error: 'Ngày không hợp lệ.' };
  }

  const now = new Date();
  const todayStr = formatLocalDate(now);
  if (dateStr < todayStr) {
    return { slots: [], reason: 'Ngày đã qua' };
  }

  if (db.settings.blockedDates.includes(dateStr)) {
    return { slots: [], reason: 'Ngày nghỉ' };
  }

  const [y, m, d] = dateStr.split('-').map(Number);
  const dateObj = new Date(y, m - 1, d);
  const dow = String(dateObj.getDay());
  const schedule = db.settings.workingHours[dow];

  if (!schedule || !schedule.enabled) {
    return { slots: [], reason: 'Không làm việc vào ngày này' };
  }

  const workStart = timeToMinutes(schedule.start);
  const workEnd = timeToMinutes(schedule.end);
  const hasBreak = schedule.breakStart && schedule.breakEnd;
  const breakStart = hasBreak ? timeToMinutes(schedule.breakStart) : -1;
  const breakEnd = hasBreak ? timeToMinutes(schedule.breakEnd) : -1;

  const interval = Number(db.settings.slotIntervalMinutes) || 30;
  const buffer = Number(db.settings.bufferMinutes) || 0;
  const duration = Number(service.durationMinutes);

  const activeBookings = db.bookings.filter(
    (b) => b.date === dateStr && (b.status === 'confirmed' || b.status === 'completed')
  );

  const currentMins = now.getHours() * 60 + now.getMinutes();
  const minStartToday = currentMins + 30;

  const slots = [];
  for (let start = workStart; start + duration <= workEnd; start += interval) {
    if (dateStr === todayStr && start < minStartToday) {
      continue;
    }
    const end = start + duration;

    if (hasBreak && start < breakEnd && end > breakStart) {
      continue;
    }

    const overlapsBooking = activeBookings.some((b) => {
      const bStart = timeToMinutes(b.startTime);
      const bEnd = timeToMinutes(b.endTime);
      return start < bEnd + buffer && end + buffer > bStart;
    });

    if (!overlapsBooking) {
      slots.push({
        startTime: minutesToTime(start),
        endTime: minutesToTime(end),
      });
    }
  }

  return { slots };
}

function generateBookingCode() {
  const num = crypto.randomInt(1000, 9999);
  return `GC-${num}`;
}

module.exports = {
  readDb,
  writeDb,
  getAvailableSlots,
  timeToMinutes,
  minutesToTime,
  generateBookingCode,
};
