const express = require('express');
const path = require('path');
const crypto = require('crypto');
const {
  readDb,
  writeDb,
  getAvailableSlots,
  timeToMinutes,
  minutesToTime,
  generateBookingCode,
} = require('./data/store');

const app = express();
const PORT = process.env.PORT || 3456;

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

function requireAdmin(req, res, next) {
  const db = readDb();
  const pin = req.headers['x-admin-pin'];
  if (!pin || pin !== db.settings.adminPin) {
    return res.status(401).json({ error: 'Mã PIN quản trị không đúng.' });
  }
  req.db = db;
  next();
}

async function sendTelegramMessage(settings, text) {
  const token = settings.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN;
  const chatId = settings.telegramChatId || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { skipped: true };

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.description || 'Không gửi được tin nhắn Telegram.');
  }
  return data;
}

function normalizeNtfyTopic(raw) {
  let t = String(raw || '').trim();
  t = t.replace(/^https?:\/\/ntfy\.sh\//i, '').replace(/^ntfy\.sh\//i, '');
  t = t.replace(/^\/+|\/+$/g, '').trim();
  return t;
}

async function sendNtfyNotification(settings, titleAscii, body) {
  const topic = normalizeNtfyTopic(settings.ntfyTopic || process.env.NTFY_TOPIC || '');
  if (!topic) return { skipped: true };
  if (/[\s/]/.test(topic)) {
    throw new Error('Tên kênh ntfy chỉ gồm chữ, số, dấu gạch ngang (không chứa khoảng trắng hoặc dấu /).');
  }

  const res = await fetch(`https://ntfy.sh/${encodeURIComponent(topic)}`, {
    method: 'POST',
    headers: {
      Title: titleAscii,
      Priority: 'high',
      Tags: 'calendar',
    },
    body,
  });
  if (!res.ok) {
    throw new Error(`ntfy trả về lỗi HTTP ${res.status}`);
  }
  return { ok: true };
}

// --- Public API ---

app.get('/api/public/config', (req, res) => {
  const db = readDb();
  const { adminPin, ntfyTopic, telegramBotToken, telegramChatId, ...publicSettings } = db.settings;
  res.json({
    settings: publicSettings,
    services: db.services.filter((s) => s.active),
  });
});

app.get('/api/public/slots', (req, res) => {
  const { date, serviceId } = req.query;
  if (!date || !serviceId) {
    return res.status(400).json({ error: 'Thiếu ngày hoặc gói dịch vụ.' });
  }
  const db = readDb();
  const result = getAvailableSlots(db, String(date), String(serviceId));
  if (result.error) {
    return res.status(400).json(result);
  }
  res.json(result);
});

app.post('/api/public/bookings', (req, res) => {
  const { serviceId, date, startTime, customerName, customerPhone, note } = req.body || {};

  if (!serviceId || !date || !startTime || !customerName || !customerPhone) {
    return res.status(400).json({ error: 'Vui lòng điền đầy đủ thông tin bắt buộc.' });
  }

  const cleanName = String(customerName).trim();
  const cleanPhone = String(customerPhone).trim();
  if (cleanName.length < 2) {
    return res.status(400).json({ error: 'Vui lòng nhập họ tên hợp lệ.' });
  }
  if (!/^[0-9+\s().-]{8,16}$/.test(cleanPhone)) {
    return res.status(400).json({ error: 'Số điện thoại không hợp lệ.' });
  }

  const db = readDb();
  const service = db.services.find((s) => s.id === serviceId && s.active);
  if (!service) {
    return res.status(404).json({ error: 'Gói dịch vụ không tồn tại.' });
  }

  const availability = getAvailableSlots(db, date, serviceId);
  if (availability.error) {
    return res.status(400).json({ error: availability.error });
  }

  const matchedSlot = availability.slots.find((s) => s.startTime === startTime);
  if (!matchedSlot) {
    return res.status(409).json({
      error: 'Khung giờ này vừa có khách đặt hoặc không còn trống. Vui lòng chọn giờ khác.',
    });
  }

  let code = generateBookingCode();
  while (db.bookings.some((b) => b.code === code)) {
    code = generateBookingCode();
  }

  const booking = {
    id: crypto.randomUUID(),
    code,
    serviceId: service.id,
    serviceName: service.name,
    durationMinutes: service.durationMinutes,
    priceVnd: service.priceVnd,
    date,
    startTime: matchedSlot.startTime,
    endTime: matchedSlot.endTime,
    customerName: cleanName,
    customerPhone: cleanPhone,
    note: note ? String(note).trim().slice(0, 500) : '',
    status: 'confirmed',
    createdAt: new Date().toISOString(),
  };

  db.bookings.push(booking);
  writeDb(db);

  const priceFormatted = Number(booking.priceVnd || 0).toLocaleString('vi-VN') + 'đ';
  const msg = [
    `🔔 CÓ LỊCH ĐẶT MỚI — ${db.settings.brandName}`,
    `📌 Mã: ${booking.code}`,
    `👤 Khách: ${booking.customerName}`,
    `📞 SĐT: ${booking.customerPhone}`,
    `💆 Gói: ${booking.serviceName} (${priceFormatted})`,
    `📅 Thời gian: ${booking.date} • ${booking.startTime} - ${booking.endTime}`,
    booking.note ? `📝 Ghi chú: ${booking.note}` : null,
  ]
    .filter(Boolean)
    .join('\n');

  sendTelegramMessage(db.settings, msg).catch((err) => {
    console.error('Telegram notify error:', err.message);
  });
  sendNtfyNotification(db.settings, `${db.settings.brandName} - Lich dat moi`, msg).catch((err) => {
    console.error('ntfy notify error:', err.message);
  });

  res.status(201).json({ booking });
});

app.get('/api/public/bookings/:code', (req, res) => {
  const db = readDb();
  const code = String(req.params.code).trim().toUpperCase();
  const booking = db.bookings.find((b) => b.code === code);
  if (!booking) {
    return res.status(404).json({ error: 'Không tìm thấy mã đặt lịch.' });
  }
  res.json({ booking });
});

app.get('/api/public/bookings/:code/ics', (req, res) => {
  const db = readDb();
  const code = String(req.params.code).trim().toUpperCase();
  const booking = db.bookings.find((b) => b.code === code);
  if (!booking) {
    return res.status(404).send('Not found');
  }

  const [y, m, d] = booking.date.split('-');
  const startHHMM = booking.startTime.replace(':', '') + '00';
  const endHHMM = booking.endTime.replace(':', '') + '00';
  const dtStart = `${y}${m}${d}T${startHHMM}`;
  const dtEnd = `${y}${m}${d}T${endHHMM}`;

  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//StretchBooking//VN',
    'BEGIN:VEVENT',
    `UID:${booking.id}@stretchbooking`,
    `DTSTART;TZID=Asia/Ho_Chi_Minh:${dtStart}`,
    `DTEND;TZID=Asia/Ho_Chi_Minh:${dtEnd}`,
    `SUMMARY:${booking.serviceName} - ${db.settings.brandName}`,
    `DESCRIPTION:Mã lịch: ${booking.code}\\nKhách hàng: ${booking.customerName}\\nGhi chú: ${booking.note || 'Không có'}`,
    `LOCATION:${db.settings.location}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  res.setHeader('Content-Type', 'text/calendar; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="lich-gian-co-${booking.code}.ics"`);
  res.send(ics);
});

// --- Admin API ---

app.post('/api/admin/login', (req, res) => {
  const { pin } = req.body || {};
  const db = readDb();
  if (!pin || pin !== db.settings.adminPin) {
    return res.status(401).json({ error: 'Mã PIN không đúng.' });
  }
  res.json({ ok: true });
});

app.get('/api/admin/data', requireAdmin, (req, res) => {
  const db = req.db;
  const sortedBookings = [...db.bookings].sort((a, b) => {
    const keyA = `${a.date} ${a.startTime}`;
    const keyB = `${b.date} ${b.startTime}`;
    return keyB.localeCompare(keyA);
  });
  res.json({
    settings: db.settings,
    services: db.services,
    bookings: sortedBookings,
  });
});

app.patch('/api/admin/bookings/:id', requireAdmin, (req, res) => {
  const db = req.db;
  const booking = db.bookings.find((b) => b.id === req.params.id);
  if (!booking) {
    return res.status(404).json({ error: 'Không tìm thấy lịch hẹn.' });
  }
  const allowed = ['pending', 'confirmed', 'completed', 'cancelled'];
  const { status } = req.body || {};
  if (!allowed.includes(status)) {
    return res.status(400).json({ error: 'Trạng thái không hợp lệ.' });
  }
  booking.status = status;
  writeDb(db);
  res.json({ booking });
});

app.delete('/api/admin/bookings/:id', requireAdmin, (req, res) => {
  const db = req.db;
  const idx = db.bookings.findIndex((b) => b.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Không tìm thấy lịch hẹn.' });
  }
  db.bookings.splice(idx, 1);
  writeDb(db);
  res.json({ ok: true });
});

app.put('/api/admin/settings', requireAdmin, (req, res) => {
  const db = req.db;
  const incoming = req.body || {};
  const fields = [
    'brandName',
    'trainerName',
    'bio',
    'location',
    'phone',
    'zaloLink',
    'ntfyTopic',
    'telegramBotToken',
    'telegramChatId',
    'slotIntervalMinutes',
    'bufferMinutes',
    'maxAdvanceDays',
    'workingHours',
    'blockedDates',
  ];
  for (const key of fields) {
    if (incoming[key] !== undefined) {
      db.settings[key] = incoming[key];
    }
  }
  if (incoming.newAdminPin && String(incoming.newAdminPin).trim().length >= 4) {
    db.settings.adminPin = String(incoming.newAdminPin).trim();
  }
  writeDb(db);
  res.json({ settings: db.settings });
});

app.post('/api/admin/test-ntfy', requireAdmin, async (req, res) => {
  try {
    const db = req.db;
    const topic = (req.body?.ntfyTopic ?? db.settings.ntfyTopic ?? '').trim();
    if (!topic) {
      return res.status(400).json({ error: 'Vui lòng nhập tên kênh ntfy (Topic).' });
    }
    await sendNtfyNotification(
      { ntfyTopic: topic },
      `${db.settings.brandName} - Thu thong bao`,
      `Kết nối ntfy thành công cho ${db.settings.brandName}! Khi có khách đặt lịch mới, điện thoại sẽ báo ngay.`
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/test-telegram', requireAdmin, async (req, res) => {
  try {
    const db = req.db;
    const token = req.body?.telegramBotToken ?? db.settings.telegramBotToken;
    const chatId = req.body?.telegramChatId ?? db.settings.telegramChatId;
    if (!token || !chatId) {
      return res.status(400).json({ error: 'Vui lòng nhập đủ Bot Token và Chat ID.' });
    }
    await sendTelegramMessage(
      { telegramBotToken: token, telegramChatId: chatId },
      `✅ Kết nối thông báo thành công cho ${db.settings.brandName}! Khi có khách đặt lịch mới, hệ thống sẽ báo về đây ngay lập tức.`
    );
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

app.post('/api/admin/services', requireAdmin, (req, res) => {
  const db = req.db;
  const { name, durationMinutes, priceVnd, description, tag } = req.body || {};
  if (!name || !durationMinutes) {
    return res.status(400).json({ error: 'Tên gói và thời lượng là bắt buộc.' });
  }
  const service = {
    id: crypto.randomUUID().slice(0, 8),
    name: String(name).trim(),
    durationMinutes: Number(durationMinutes),
    priceVnd: Number(priceVnd) || 0,
    description: description ? String(description).trim() : '',
    tag: tag ? String(tag).trim() : '',
    active: true,
  };
  db.services.push(service);
  writeDb(db);
  res.status(201).json({ service });
});

app.put('/api/admin/services/:id', requireAdmin, (req, res) => {
  const db = req.db;
  const service = db.services.find((s) => s.id === req.params.id);
  if (!service) {
    return res.status(404).json({ error: 'Không tìm thấy gói dịch vụ.' });
  }
  const { name, durationMinutes, priceVnd, description, tag, active } = req.body || {};
  if (name !== undefined) service.name = String(name).trim();
  if (durationMinutes !== undefined) service.durationMinutes = Number(durationMinutes);
  if (priceVnd !== undefined) service.priceVnd = Number(priceVnd);
  if (description !== undefined) service.description = String(description).trim();
  if (tag !== undefined) service.tag = String(tag).trim();
  if (active !== undefined) service.active = Boolean(active);
  writeDb(db);
  res.json({ service });
});

app.delete('/api/admin/services/:id', requireAdmin, (req, res) => {
  const db = req.db;
  const idx = db.services.findIndex((s) => s.id === req.params.id);
  if (idx === -1) {
    return res.status(404).json({ error: 'Không tìm thấy gói dịch vụ.' });
  }
  db.services.splice(idx, 1);
  writeDb(db);
  res.json({ ok: true });
});

app.get('/admin', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'admin.html'));
});

app.listen(PORT, () => {
  console.log(`Stretch Booking server running at http://localhost:${PORT}`);
  console.log(`Admin dashboard at http://localhost:${PORT}/admin`);
});
