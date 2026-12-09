const express = require('express');
const path = require('path');
const crypto = require('crypto');
const nodemailer = require('nodemailer');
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

async function sendTelegramMessage(settings, text, extraBody = {}) {
  const token = settings.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN;
  const chatId = settings.telegramChatId || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chatId) return { skipped: true };

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      ...extraBody,
    }),
  });
  const data = await res.json();
  if (!res.ok || !data.ok) {
    throw new Error(data.description || 'Không gửi được tin nhắn Telegram.');
  }
  return data;
}

async function telegramApi(token, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return res.json();
}

async function registerTelegramWebhook(settings, req) {
  const token = (settings.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || '').trim();
  if (!token) return;
  const proto = req.headers['x-forwarded-proto'] || req.protocol || 'http';
  const host = req.headers['x-forwarded-host'] || req.headers.host;
  if (proto !== 'https' || !host) return;
  const webhookUrl = `https://${host}/api/telegram/webhook`;
  await telegramApi(token, 'setWebhook', { url: webhookUrl }).catch((err) => {
    console.error('setWebhook error:', err.message);
  });
}

function hasSlotConflict(db, booking) {
  const buffer = Number(db.settings.bufferMinutes) || 0;
  const bStart = timeToMinutes(booking.startTime);
  const bEnd = timeToMinutes(booking.endTime);
  return db.bookings.some((other) => {
    if (other.id === booking.id) return false;
    if (other.date !== booking.date) return false;
    if (other.status !== 'confirmed' && other.status !== 'completed') return false;
    const oStart = timeToMinutes(other.startTime);
    const oEnd = timeToMinutes(other.endTime);
    return bStart < oEnd + buffer && bEnd + buffer > oStart;
  });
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

async function sendCustomerConfirmationEmail(settings, booking) {
  const user = (settings.gmailUser || process.env.GMAIL_USER || '').trim();
  const pass = (settings.gmailAppPassword || process.env.GMAIL_APP_PASSWORD || '').replace(/\s+/g, '');
  if (!user || !pass || !booking.customerEmail) return { skipped: true };

  const transporter = nodemailer.createTransport({
    service: 'gmail',
    auth: { user, pass },
  });

  const priceFormatted = Number(booking.priceVnd || 0).toLocaleString('vi-VN') + 'đ';
  const subject = `[${settings.brandName}] Xác nhận lịch hẹn ${booking.code} (${booking.date} • ${booking.startTime})`;
  const text = [
    `Chào ${booking.customerName},`,
    ``,
    `${settings.brandName} xin xác nhận lịch hẹn của bạn đã được duyệt:`,
    `- Mã lịch hẹn: ${booking.code}`,
    `- Gói dịch vụ: ${booking.serviceName} (${booking.durationMinutes} phút - ${priceFormatted})`,
    `- Thời gian: ${booking.date} từ ${booking.startTime} đến ${booking.endTime}`,
    `- Địa điểm: ${settings.location}`,
    `- Liên hệ / Zalo: ${settings.phone}`,
    ``,
    `Hẹn gặp bạn tại ${settings.brandName}!`,
  ].join('\n');

  await transporter.sendMail({
    from: `"${settings.brandName}" <${user}>`,
    to: booking.customerEmail,
    subject,
    text,
  });
  return { ok: true };
}

// --- Public API ---

app.get('/api/public/config', (req, res) => {
  const db = readDb();
  const { adminPin, ntfyTopic, telegramBotToken, telegramChatId, gmailUser, gmailAppPassword, ...publicSettings } = db.settings;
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
  const { serviceId, date, startTime, customerName, customerPhone, customerEmail, note } = req.body || {};

  if (!serviceId || !date || !startTime || !customerName || !customerPhone) {
    return res.status(400).json({ error: 'Vui lòng điền đầy đủ thông tin bắt buộc.' });
  }

  const cleanName = String(customerName).trim();
  const cleanPhone = String(customerPhone).trim();
  const cleanEmail = customerEmail ? String(customerEmail).trim() : '';
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    return res.status(400).json({ error: 'Email không hợp lệ.' });
  }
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
    customerEmail: cleanEmail,
    note: note ? String(note).trim().slice(0, 500) : '',
    status: 'pending',
    createdAt: new Date().toISOString(),
  };

  db.bookings.push(booking);
  writeDb(db);

  const priceFormatted = Number(booking.priceVnd || 0).toLocaleString('vi-VN') + 'đ';
  const msg = [
    `🔔 CÓ LỊCH ĐẶT MỚI (CHỜ XÁC NHẬN) — ${db.settings.brandName}`,
    `📌 Mã: ${booking.code}`,
    `👤 Khách: ${booking.customerName}`,
    `📞 SĐT: ${booking.customerPhone}`,
    `💆 Gói: ${booking.serviceName} (${priceFormatted})`,
    `📅 Thời gian: ${booking.date} • ${booking.startTime} - ${booking.endTime}`,
    booking.note ? `📝 Ghi chú: ${booking.note}` : null,
    ``,
    `👉 Bấm nút bên dưới hoặc trả lời "OK" để khoá giờ này:`,
  ]
    .filter((line) => line !== null)
    .join('\n');

  sendTelegramMessage(db.settings, msg, {
    reply_markup: {
      inline_keyboard: [
        [
          { text: '✅ OK - Khoá giờ', callback_data: `confirm:${booking.code}` },
          { text: '❌ Huỷ lịch', callback_data: `cancel:${booking.code}` },
        ],
      ],
    },
  }).catch((err) => {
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
  const prevStatus = booking.status;
  booking.status = status;
  writeDb(db);
  if (status === 'confirmed' && prevStatus !== 'confirmed') {
    sendCustomerConfirmationEmail(db.settings, booking).catch((err) => {
      console.error('Customer email error:', err.message);
    });
  }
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

app.put('/api/admin/settings', requireAdmin, async (req, res) => {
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
    'gmailUser',
    'gmailAppPassword',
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
  await registerTelegramWebhook(db.settings, req);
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

app.post('/api/admin/test-email', requireAdmin, async (req, res) => {
  try {
    const db = req.db;
    const gmailUser = (req.body?.gmailUser ?? db.settings.gmailUser ?? '').trim();
    const gmailAppPassword = (req.body?.gmailAppPassword ?? db.settings.gmailAppPassword ?? '').replace(/\s+/g, '');
    if (!gmailUser || !gmailAppPassword) {
      return res.status(400).json({ error: 'Vui lòng nhập đủ Gmail và Mật khẩu ứng dụng (16 ký tự).' });
    }
    await sendCustomerConfirmationEmail(
      { ...db.settings, gmailUser, gmailAppPassword },
      {
        code: 'GC-TEST',
        customerName: 'Khách hàng thử nghiệm',
        customerEmail: gmailUser,
        serviceName: '60 PHÚT — Trị liệu theo vùng',
        durationMinutes: 60,
        priceVnd: 250000,
        date: '2026-12-10',
        startTime: '18:00',
        endTime: '19:00',
      }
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
      `✅ Kết nối thông báo thành công cho ${db.settings.brandName}! Khi có khách đặt lịch mới, bạn chỉ cần bấm nút "✅ OK - Khoá giờ" hoặc nhắn "OK" để khoá giờ.`
    );
    await registerTelegramWebhook({ telegramBotToken: token }, req);
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// --- Telegram Webhook (Confirm / Cancel bookings from Telegram) ---

app.post('/api/telegram/webhook', async (req, res) => {
  res.json({ ok: true });

  try {
    const db = readDb();
    const token = (db.settings.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || '').trim();
    const allowedChatId = String(db.settings.telegramChatId || process.env.TELEGRAM_CHAT_ID || '').trim();
    if (!token || !allowedChatId) return;

    const update = req.body || {};

    // 1. Inline button tap: confirm:GC-XXXX or cancel:GC-XXXX
    if (update.callback_query) {
      const cq = update.callback_query;
      const fromChatId = String(cq.message?.chat?.id || cq.from?.id || '');
      if (fromChatId !== allowedChatId) return;

      const [action, code] = String(cq.data || '').split(':');
      const booking = db.bookings.find((b) => b.code === code);
      if (!booking) {
        await telegramApi(token, 'answerCallbackQuery', {
          callback_query_id: cq.id,
          text: 'Không tìm thấy lịch hẹn này.',
        });
        return;
      }

      if (action === 'confirm') {
        if (hasSlotConflict(db, booking)) {
          await telegramApi(token, 'answerCallbackQuery', {
            callback_query_id: cq.id,
            text: '⚠️ Khung giờ này đã có lịch khác được xác nhận trước đó!',
            show_alert: true,
          });
          return;
        }
        booking.status = 'confirmed';
        writeDb(db);
        sendCustomerConfirmationEmail(db.settings, booking).catch((err) => {
          console.error('Customer email error:', err.message);
        });
        const cleanTel = String(booking.customerPhone || '').replace(/[^0-9+]/g, '');
        await telegramApi(token, 'answerCallbackQuery', {
          callback_query_id: cq.id,
          text: `✅ Đã khoá giờ ${booking.date} ${booking.startTime}!`,
        });
        await telegramApi(token, 'editMessageText', {
          chat_id: fromChatId,
          message_id: cq.message.message_id,
          text: [
            `✅ ĐÃ XÁC NHẬN & KHOÁ GIỜ`,
            `📌 Mã: ${booking.code}`,
            `👤 Khách: ${booking.customerName}`,
            `📞 Bấm gọi: ${cleanTel || booking.customerPhone}`,
            `💆 Gói: ${booking.serviceName}`,
            `📅 Thời gian: ${booking.date} • ${booking.startTime} - ${booking.endTime}`,
            ``,
            `📋 Mẫu nhắn khách: "Chào ${booking.customerName}, Germany ReLab xác nhận lịch ${booking.serviceName} lúc ${booking.startTime} ngày ${booking.date} (Mã ${booking.code}) nhé!"`,
          ].join('\n'),
          reply_markup: cleanTel
            ? {
                inline_keyboard: [
                  [{ text: '💬 Nhắn Zalo cho khách', url: `https://zalo.me/${cleanTel}` }],
                ],
              }
            : undefined,
        });
      } else if (action === 'cancel') {
        booking.status = 'cancelled';
        writeDb(db);
        await telegramApi(token, 'answerCallbackQuery', {
          callback_query_id: cq.id,
          text: `❌ Đã huỷ lịch ${booking.code}.`,
        });
        await telegramApi(token, 'editMessageText', {
          chat_id: fromChatId,
          message_id: cq.message.message_id,
          text: `❌ ĐÃ HUỶ LỊCH\n📌 Mã: ${booking.code}\n👤 Khách: ${booking.customerName} (${booking.customerPhone})\n📅 Thời gian: ${booking.date} • ${booking.startTime} - ${booking.endTime}`,
        });
      }
      return;
    }

    // 2. Text reply: "ok", "ok GC-1234", "huy", "huy GC-1234"
    if (update.message && update.message.text) {
      const fromChatId = String(update.message.chat?.id || '');
      if (fromChatId !== allowedChatId) return;

      const text = String(update.message.text).trim();
      const lower = text.toLowerCase();
      const isConfirm = /^(ok|oke|okay|duyệt|duyet|xác nhận|xac nhan|đồng ý|dong y)\b/i.test(lower);
      const isCancel = /^(huy|huỷ|hủy|cancel|từ chối|tu choi)\b/i.test(lower);
      if (!isConfirm && !isCancel) return;

      let codeMatch = text.match(/GC-\d{4}/i);
      if (!codeMatch && update.message.reply_to_message?.text) {
        codeMatch = update.message.reply_to_message.text.match(/GC-\d{4}/i);
      }

      let booking = null;
      if (codeMatch) {
        booking = db.bookings.find((b) => b.code === codeMatch[0].toUpperCase());
      } else {
        const pendingList = db.bookings.filter((b) => b.status === 'pending');
        booking = pendingList[pendingList.length - 1] || null;
      }

      if (!booking) {
        await sendTelegramMessage(db.settings, 'ℹ️ Hiện không có lịch nào đang chờ xác nhận.');
        return;
      }

      if (isConfirm) {
        if (hasSlotConflict(db, booking)) {
          await sendTelegramMessage(
            db.settings,
            `⚠️ Không thể xác nhận ${booking.code} vì khung giờ ${booking.date} (${booking.startTime} - ${booking.endTime}) đã có lịch khác được khoá.`
          );
          return;
        }
        booking.status = 'confirmed';
        writeDb(db);
        sendCustomerConfirmationEmail(db.settings, booking).catch((err) => {
          console.error('Customer email error:', err.message);
        });
        const cleanTel = String(booking.customerPhone || '').replace(/[^0-9+]/g, '');
        await sendTelegramMessage(
          db.settings,
          [
            `✅ Đã xác nhận & KHOÁ GIỜ cho mã ${booking.code}:`,
            `👤 ${booking.customerName}`,
            `📞 Bấm gọi: ${cleanTel || booking.customerPhone}`,
            `📅 ${booking.date} • ${booking.startTime} - ${booking.endTime}`,
            ``,
            `📋 Mẫu nhắn khách: "Chào ${booking.customerName}, Germany ReLab xác nhận lịch ${booking.serviceName} lúc ${booking.startTime} ngày ${booking.date} (Mã ${booking.code}) nhé!"`,
          ].join('\n'),
          cleanTel
            ? {
                reply_markup: {
                  inline_keyboard: [
                    [{ text: '💬 Nhắn Zalo cho khách', url: `https://zalo.me/${cleanTel}` }],
                  ],
                },
              }
            : {}
        );
      } else if (isCancel) {
        booking.status = 'cancelled';
        writeDb(db);
        await sendTelegramMessage(
          db.settings,
          `❌ Đã huỷ lịch ${booking.code} (${booking.date} • ${booking.startTime}). Giờ này vẫn đang mở trống.`
        );
      }
    }
  } catch (err) {
    console.error('Telegram webhook error:', err.message);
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

  const db = readDb();
  const token = (db.settings.telegramBotToken || process.env.TELEGRAM_BOT_TOKEN || '').trim();
  const externalUrl = (process.env.RENDER_EXTERNAL_URL || '').replace(/\/+$/, '');
  if (token && externalUrl.startsWith('https://')) {
    telegramApi(token, 'setWebhook', { url: `${externalUrl}/api/telegram/webhook` }).catch((err) => {
      console.error('Boot setWebhook error:', err.message);
    });
  }
});
