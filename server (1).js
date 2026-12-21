require('dotenv').config();
const express = require('express');
const session = require('express-session');
const bcrypt = require('bcryptjs');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const Database = require('better-sqlite3');

const app = express();
const PORT = process.env.PORT || 3000;
const WORKER_SHARE = 0.6; // worker পাবে 60%, platform রাখবে 40%
const MIN_WITHDRAW = 200;

// ================= DATABASE =================
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });
const db = new Database(path.join(dataDir, 'app.db'));
db.pragma('journal_mode = WAL');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  password TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('worker','client','admin')),
  balance INTEGER NOT NULL DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  client_id INTEGER NOT NULL,
  platform TEXT NOT NULL,
  task_type TEXT NOT NULL,
  link TEXT NOT NULL,
  instructions TEXT,
  quantity_needed INTEGER NOT NULL,
  quantity_filled INTEGER NOT NULL DEFAULT 0,
  total_payment INTEGER NOT NULL,
  worker_payout_each INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','completed','paused')),
  created_at TEXT DEFAULT (datetime('now')),
  FOREIGN KEY(client_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS proofs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL,
  worker_id INTEGER NOT NULL,
  screenshot_path TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
  created_at TEXT DEFAULT (datetime('now')),
  decided_at TEXT,
  UNIQUE(task_id, worker_id),
  FOREIGN KEY(task_id) REFERENCES tasks(id),
  FOREIGN KEY(worker_id) REFERENCES users(id)
);
CREATE TABLE IF NOT EXISTS withdrawals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  worker_id INTEGER NOT NULL,
  amount INTEGER NOT NULL,
  method TEXT NOT NULL,
  number TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','rejected')),
  created_at TEXT DEFAULT (datetime('now')),
  decided_at TEXT,
  FOREIGN KEY(worker_id) REFERENCES users(id)
);
`);

const ADMIN_PHONE = process.env.ADMIN_PHONE || '01700000000';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';
if (!db.prepare('SELECT id FROM users WHERE role = ?').get('admin')) {
  db.prepare('INSERT INTO users (name, phone, password, role, balance) VALUES (?, ?, ?, ?, 0)')
    .run('Admin', ADMIN_PHONE, bcrypt.hashSync(ADMIN_PASSWORD, 10), 'admin');
  console.log(`Seeded admin -> phone: ${ADMIN_PHONE} password: ${ADMIN_PASSWORD}`);
}

// ================= APP SETUP =================
app.use(express.urlencoded({ extended: true }));
app.use(session({
  secret: process.env.SESSION_SECRET || 'change-this-secret-in-production',
  resave: false,
  saveUninitialized: false,
  cookie: { maxAge: 1000 * 60 * 60 * 24 * 7 }
}));

const uploadDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
app.use('/uploads', express.static(uploadDir));

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, uploadDir),
  filename: (req, file, cb) => cb(null, Date.now() + '-' + Math.round(Math.random() * 1e9) + path.extname(file.originalname))
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const ok = ['.png', '.jpg', '.jpeg', '.webp'].includes(path.extname(file.originalname).toLowerCase());
    cb(ok ? null : new Error('শুধু ছবি (png/jpg/webp) আপলোড করা যাবে'), ok);
  }
});

function requireLogin(req, res, next) {
  if (!req.session.user) return res.redirect('/login');
  next();
}
function requireRole(role) {
  return (req, res, next) => {
    if (!req.session.user || req.session.user.role !== role) return res.status(403).send('অনুমতি নেই');
    next();
  };
}

// ================= HTML HELPERS =================
const LOGO_DATA_URI = 'data:image/png;base64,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';

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STYLE = `
* { box-sizing: border-box; }
body { font-family: 'Hind Siliguri','Noto Sans Bengali',system-ui,sans-serif; background:#0f1115; color:#e8e8ec; margin:0; max-width:480px; margin-inline:auto; min-height:100vh; }
a { color:#4da3ff; text-decoration:none; }
.topbar { display:flex; justify-content:space-between; align-items:center; padding:14px 16px; background:#171a21; position:sticky; top:0; z-index:5; border-bottom:1px solid #262b35; }
.topbar h1 { font-size:17px; margin:0; }
.container { padding:16px; padding-bottom:60px; }
.card { background:#171a21; border:1px solid #262b35; border-radius:12px; padding:14px; margin-bottom:12px; }
.card h3 { margin:0 0 6px; font-size:15px; }
.muted { color:#9aa0ac; font-size:13px; }
.badge { display:inline-block; font-size:11px; padding:2px 8px; border-radius:999px; background:#2a2f3a; color:#cfd3da; }
.badge.ok { background:#1e3a2a; color:#6ee7a0; }
.badge.bad { background:#3a1e1e; color:#ff8585; }
.badge.wait { background:#3a311e; color:#ffcf6e; }
input, select, textarea { width:100%; padding:10px; margin:6px 0 12px; border-radius:8px; border:1px solid #2d3340; background:#0f1115; color:#fff; font-size:14px; }
label { font-size:13px; color:#c2c6cf; }
button, .btn { display:inline-block; width:100%; padding:12px; border:none; border-radius:8px; background:#4da3ff; color:#06101f; font-weight:600; font-size:14px; cursor:pointer; text-align:center; }
button.secondary { background:#2a2f3a; color:#e8e8ec; }
button.danger { background:#e05555; color:#fff; }
.row { display:flex; gap:8px; }
.row > * { flex:1; }
.error { background:#3a1e1e; color:#ff8585; padding:10px; border-radius:8px; margin-bottom:12px; font-size:13px; }
.empty { text-align:center; color:#70757f; padding:30px 10px; }
img.proof-thumb { width:100%; border-radius:8px; margin-top:8px; max-height:220px; object-fit:cover; }
.balance-box { background:linear-gradient(135deg,#1e3a2a,#16251b); border-radius:12px; padding:18px; text-align:center; margin-bottom:16px; }
.balance-box .amount { font-size:28px; font-weight:700; color:#6ee7a0; }
.section-title { font-size:14px; color:#9aa0ac; margin:20px 0 8px; text-transform:uppercase; letter-spacing:.5px; }
`;

function page(title, body) {
  return `<!DOCTYPE html><html lang="bn"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title><style>${STYLE}</style></head><body>${body}</body></html>`;
}

function topbar(heading, showLogout) {
  return `<div class="topbar"><h1>${heading}</h1>${showLogout ? '<form method="POST" action="/logout"><button class="secondary" style="width:auto;padding:8px 14px;font-size:13px;" type="submit">লগআউট</button></form>' : ''}</div>`;
}

// ================= AUTH ROUTES =================
app.get('/', (req, res) => res.redirect(req.session.user ? '/dashboard' : '/login'));

app.get('/register', (req, res) => {
  res.send(page('MRBD.com - রেজিস্ট্রেশন', `
    ${topbar('MRBD.com', false)}
    <div class="container">
      <div style="text-align:center;margin-bottom:10px;"><img src="${LOGO_DATA_URI}" alt="MRBD.com" style="max-width:160px;"></div>
      <h2>নতুন অ্যাকাউন্ট</h2>
      <form method="POST" action="/register">
        <label>নাম</label><input type="text" name="name" required>
        <label>মোবাইল নম্বর</label><input type="text" name="phone" required placeholder="01xxxxxxxxx">
        <label>পাসওয়ার্ড</label><input type="password" name="password" required minlength="4">
        <label>আপনি কী হিসেবে যুক্ত হতে চান?</label>
        <select name="role" required>
          <option value="worker">ওয়ার্কার (কাজ করে আয় করব)</option>
          <option value="client">ক্লায়েন্ট (টাস্ক দিয়ে কাজ করাবো)</option>
        </select>
        <button type="submit">রেজিস্ট্রেশন করুন</button>
      </form>
      <p class="muted" style="text-align:center;margin-top:16px;">অ্যাকাউন্ট আছে? <a href="/login">লগইন করুন</a></p>
    </div>`));
});

app.post('/register', (req, res) => {
  const { name, phone, password, role } = req.body;
  if (!name || !phone || !password || !['worker', 'client'].includes(role)) {
    return res.send(page('MRBD.com - রেজিস্ট্রেশন', `${topbar('MRBD.com', false)}<div class="container"><div class="error">সব ঘর সঠিকভাবে পূরণ করুন</div><a href="/register">আবার চেষ্টা করুন</a></div>`));
  }
  if (db.prepare('SELECT id FROM users WHERE phone = ?').get(phone)) {
    return res.send(page('MRBD.com - রেজিস্ট্রেশন', `${topbar('MRBD.com', false)}<div class="container"><div class="error">এই নম্বর দিয়ে আগেই অ্যাকাউন্ট আছে</div><a href="/login">লগইন করুন</a></div>`));
  }
  const hash = bcrypt.hashSync(password, 10);
  const info = db.prepare('INSERT INTO users (name, phone, password, role) VALUES (?, ?, ?, ?)').run(name, phone, hash, role);
  req.session.user = { id: info.lastInsertRowid, name, role };
  res.redirect('/dashboard');
});

app.get('/login', (req, res) => {
  res.send(page('MRBD.com - লগইন', `
    ${topbar('MRBD.com', false)}
    <div class="container">
      <div style="text-align:center;margin-bottom:10px;"><img src="${LOGO_DATA_URI}" alt="MRBD.com" style="max-width:160px;"></div>
      <h2>লগইন করুন</h2>
      <form method="POST" action="/login">
        <label>মোবাইল নম্বর</label><input type="text" name="phone" required placeholder="01xxxxxxxxx">
        <label>পাসওয়ার্ড</label><input type="password" name="password" required>
        <button type="submit">লগইন</button>
      </form>
      <p class="muted" style="text-align:center;margin-top:16px;">অ্যাকাউন্ট নেই? <a href="/register">রেজিস্ট্রেশন করুন</a></p>
    </div>`));
});

app.post('/login', (req, res) => {
  const { phone, password } = req.body;
  const user = db.prepare('SELECT * FROM users WHERE phone = ?').get(phone);
  if (!user || !bcrypt.compareSync(password, user.password)) {
    return res.send(page('MRBD.com - লগইন', `${topbar('MRBD.com', false)}<div class="container"><div class="error">নম্বর বা পাসওয়ার্ড ভুল</div><a href="/login">আবার চেষ্টা করুন</a></div>`));
  }
  req.session.user = { id: user.id, name: user.name, role: user.role };
  res.redirect('/dashboard');
});

app.post('/logout', (req, res) => req.session.destroy(() => res.redirect('/login')));

app.get('/dashboard', requireLogin, (req, res) => {
  if (req.session.user.role === 'admin') return res.redirect('/admin');
  if (req.session.user.role === 'client') return res.redirect('/client');
  return res.redirect('/worker');
});

// ================= WORKER =================
app.get('/worker', requireLogin, requireRole('worker'), (req, res) => {
  const uid = req.session.user.id;
  const tasks = db.prepare(`
    SELECT t.*, (t.quantity_needed - t.quantity_filled) AS slots_left FROM tasks t
    WHERE t.status = 'approved' AND t.quantity_filled < t.quantity_needed
    AND t.id NOT IN (SELECT task_id FROM proofs WHERE worker_id = ?) ORDER BY t.created_at DESC
  `).all(uid);
  const myProofs = db.prepare(`
    SELECT p.*, t.platform, t.task_type, t.worker_payout_each FROM proofs p
    JOIN tasks t ON p.task_id = t.id WHERE p.worker_id = ? ORDER BY p.created_at DESC
  `).all(uid);
  const me = db.prepare('SELECT balance FROM users WHERE id = ?').get(uid);
  const myWithdrawals = db.prepare('SELECT * FROM withdrawals WHERE worker_id = ? ORDER BY created_at DESC').all(uid);

  const taskCards = tasks.length === 0 ? '<div class="empty">এখন কোনো টাস্ক নেই। পরে আবার দেখুন।</div>' : tasks.map(t => `
    <div class="card">
      <h3>${esc(t.platform)} — ${esc(t.task_type)}</h3>
      <p class="muted">লিংক: <a href="${esc(t.link)}" target="_blank" rel="noopener">${esc(t.link)}</a></p>
      ${t.instructions ? `<p class="muted">নির্দেশনা: ${esc(t.instructions)}</p>` : ''}
      <p>প্রতি কাজে পাবেন: <strong>৳${t.worker_payout_each}</strong> &nbsp;|&nbsp; বাকি স্লট: ${t.slots_left}</p>
      <form method="POST" action="/worker/submit-proof/${t.id}" enctype="multipart/form-data">
        <label>কাজ শেষ করার স্ক্রিনশট দিন</label>
        <input type="file" name="screenshot" accept="image/*" required>
        <button type="submit">প্রমাণ জমা দিন</button>
      </form>
    </div>`).join('');

  const proofCards = myProofs.length === 0 ? '<div class="empty">এখনো কোনো প্রমাণ জমা দেননি।</div>' : myProofs.map(p => `
    <div class="card">
      <h3>${esc(p.platform)} — ${esc(p.task_type)}</h3>
      ${p.status === 'pending' ? '<span class="badge wait">যাচাই চলছে</span>' : ''}
      ${p.status === 'approved' ? `<span class="badge ok">অনুমোদিত · ৳${p.worker_payout_each} পেয়েছেন</span>` : ''}
      ${p.status === 'rejected' ? '<span class="badge bad">বাতিল হয়েছে</span>' : ''}
      <img class="proof-thumb" src="${esc(p.screenshot_path)}" alt="proof">
    </div>`).join('');

  const withdrawCards = myWithdrawals.map(w => `
    <div class="card">
      <h3>৳${w.amount} — ${esc(w.method)} (${esc(w.number)})</h3>
      ${w.status === 'pending' ? '<span class="badge wait">প্রসেসিং চলছে</span>' : ''}
      ${w.status === 'paid' ? '<span class="badge ok">পরিশোধ হয়েছে</span>' : ''}
      ${w.status === 'rejected' ? '<span class="badge bad">বাতিল (ব্যালেন্স ফেরত দেওয়া হয়েছে)</span>' : ''}
    </div>`).join('');

  res.send(page('MRBD.com - ওয়ার্কার', `
    ${topbar(`MRBD.com <span class="muted" style="font-size:12px;">হাই, ${esc(req.session.user.name)}</span>`, true)}
    <div class="container">
      <div class="balance-box"><div class="muted">আপনার ব্যালেন্স</div><div class="amount">৳${me.balance}</div></div>
      <h2>খোলা টাস্ক</h2>${taskCards}
      <h2 class="section-title">আমার জমা দেওয়া কাজ</h2>${proofCards}
      <h2 class="section-title">টাকা উইথড্র</h2>
      <div class="card">
        <p class="muted">সর্বনিম্ন ৳${MIN_WITHDRAW} হলে উইথড্র করা যাবে</p>
        <form method="POST" action="/worker/withdraw">
          <label>পরিমাণ (টাকা)</label><input type="number" name="amount" min="${MIN_WITHDRAW}" required>
          <label>পেমেন্ট পদ্ধতি</label>
          <select name="method" required><option value="bkash">বিকাশ</option><option value="nagad">নগদ</option></select>
          <label>নম্বর</label><input type="text" name="number" required placeholder="01xxxxxxxxx">
          <button type="submit">উইথড্র রিকোয়েস্ট পাঠান</button>
        </form>
      </div>
      ${withdrawCards}
    </div>`));
});

app.post('/worker/submit-proof/:taskId', requireLogin, requireRole('worker'), upload.single('screenshot'), (req, res) => {
  const task = db.prepare("SELECT * FROM tasks WHERE id = ? AND status = 'approved'").get(req.params.taskId);
  if (!task) return res.status(400).send('টাস্ক পাওয়া যায়নি');
  if (task.quantity_filled >= task.quantity_needed) return res.status(400).send('এই টাস্কের স্লট পূর্ণ হয়ে গেছে');
  if (!req.file) return res.status(400).send('স্ক্রিনশট আপলোড করুন');
  try {
    db.prepare('INSERT INTO proofs (task_id, worker_id, screenshot_path) VALUES (?, ?, ?)')
      .run(req.params.taskId, req.session.user.id, '/uploads/' + req.file.filename);
  } catch (e) {
    return res.status(400).send('আপনি এই টাস্কে ইতিমধ্যে প্রমাণ জমা দিয়েছেন');
  }
  res.redirect('/worker');
});

app.post('/worker/withdraw', requireLogin, requireRole('worker'), (req, res) => {
  const { amount, method, number } = req.body;
  const amt = parseInt(amount, 10);
  const me = db.prepare('SELECT balance FROM users WHERE id = ?').get(req.session.user.id);
  if (!amt || amt < MIN_WITHDRAW) return res.status(400).send(`সর্বনিম্ন ${MIN_WITHDRAW} টাকা হলে উইথড্র করা যাবে`);
  if (amt > me.balance) return res.status(400).send('ব্যালেন্স পর্যাপ্ত নয়');
  if (!['bkash', 'nagad'].includes(method) || !number) return res.status(400).send('পেমেন্ট পদ্ধতি ও নম্বর দিন');
  db.transaction(() => {
    db.prepare('UPDATE users SET balance = balance - ? WHERE id = ?').run(amt, req.session.user.id);
    db.prepare('INSERT INTO withdrawals (worker_id, amount, method, number) VALUES (?, ?, ?, ?)').run(req.session.user.id, amt, method, number);
  })();
  res.redirect('/worker');
});

// ================= CLIENT =================
app.get('/client', requireLogin, requireRole('client'), (req, res) => {
  const tasks = db.prepare('SELECT * FROM tasks WHERE client_id = ? ORDER BY created_at DESC').all(req.session.user.id);
  const taskCards = tasks.length === 0 ? '<div class="empty">এখনো কোনো টাস্ক দেননি।</div>' : tasks.map(t => `
    <div class="card">
      <h3>${esc(t.platform)} — ${esc(t.task_type)}</h3>
      <p class="muted">${esc(t.link)}</p>
      <p>বাজেট: ৳${t.total_payment} &nbsp;|&nbsp; দরকার: ${t.quantity_needed} জন &nbsp;|&nbsp; সম্পন্ন: ${t.quantity_filled}</p>
      ${t.status === 'pending' ? '<span class="badge wait">অ্যাডমিন রিভিউ করছে</span>' : ''}
      ${t.status === 'approved' ? '<span class="badge ok">চলমান</span>' : ''}
      ${t.status === 'completed' ? '<span class="badge ok">সম্পন্ন</span>' : ''}
      ${t.status === 'rejected' ? '<span class="badge bad">বাতিল হয়েছে</span>' : ''}
    </div>`).join('');

  res.send(page('MRBD.com - ক্লায়েন্ট', `
    ${topbar(`MRBD.com <span class="muted" style="font-size:12px;">হাই, ${esc(req.session.user.name)}</span>`, true)}
    <div class="container">
      <div class="card">
        <h3>নতুন টাস্ক পোস্ট করুন</h3>
        <p class="muted">জমা দেওয়ার পর অ্যাডমিন অ্যাপ্রুভ করলে তা ওয়ার্কারদের কাছে দেখা যাবে।</p>
        <form method="POST" action="/client/create-task">
          <label>প্ল্যাটফর্ম</label>
          <select name="platform" required>
            <option value="YouTube">YouTube</option><option value="Facebook">Facebook</option>
            <option value="TikTok">TikTok</option><option value="Instagram">Instagram</option>
            <option value="অন্যান্য">অন্যান্য</option>
          </select>
          <label>কাজের ধরন</label>
          <select name="task_type" required>
            <option value="লাইক">লাইক</option><option value="ভিউ">ভিউ</option>
            <option value="সাবস্ক্রাইব">সাবস্ক্রাইব</option><option value="শেয়ার">শেয়ার</option>
            <option value="কমেন্ট">কমেন্ট</option><option value="অ্যাপ রেফার">অ্যাপ রেফার</option>
          </select>
          <label>লিংক</label><input type="url" name="link" required placeholder="https://...">
          <label>বিস্তারিত নির্দেশনা (ঐচ্ছিক)</label><textarea name="instructions" rows="2"></textarea>
          <label>কতজন লাগবে</label><input type="number" name="quantity_needed" min="1" required>
          <label>মোট বাজেট (টাকা)</label><input type="number" name="total_payment" min="1" required>
          <p class="muted">প্রতি ওয়ার্কার আনুমানিক ৬০% পাবে, বাকি ৪০% প্ল্যাটফর্ম ফি।</p>
          <button type="submit">টাস্ক জমা দিন</button>
        </form>
      </div>
      <h2 class="section-title">আপনার টাস্কসমূহ</h2>${taskCards}
    </div>`));
});

app.post('/client/create-task', requireLogin, requireRole('client'), (req, res) => {
  const { platform, task_type, link, instructions, quantity_needed, total_payment } = req.body;
  const qty = parseInt(quantity_needed, 10);
  const pay = parseInt(total_payment, 10);
  if (!platform || !task_type || !link || !qty || qty < 1 || !pay || pay < 1) return res.status(400).send('সব তথ্য সঠিকভাবে দিন');
  const workerPayoutEach = Math.floor((pay * WORKER_SHARE) / qty);
  db.prepare(`INSERT INTO tasks (client_id, platform, task_type, link, instructions, quantity_needed, total_payment, worker_payout_each, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending')`)
    .run(req.session.user.id, platform, task_type, link, instructions || '', qty, pay, workerPayoutEach);
  res.redirect('/client');
});

// ================= ADMIN =================
app.get('/admin', requireLogin, requireRole('admin'), (req, res) => {
  const pendingTasks = db.prepare(`SELECT t.*, u.name AS client_name, u.phone AS client_phone FROM tasks t JOIN users u ON t.client_id = u.id WHERE t.status = 'pending' ORDER BY t.created_at ASC`).all();
  const pendingProofs = db.prepare(`SELECT p.*, u.name AS worker_name, u.phone AS worker_phone, t.platform, t.task_type, t.link, t.worker_payout_each FROM proofs p JOIN users u ON p.worker_id = u.id JOIN tasks t ON p.task_id = t.id WHERE p.status = 'pending' ORDER BY p.created_at ASC`).all();
  const pendingWithdrawals = db.prepare(`SELECT w.*, u.name AS worker_name FROM withdrawals w JOIN users u ON w.worker_id = u.id WHERE w.status = 'pending' ORDER BY w.created_at ASC`).all();
  const allTasks = db.prepare(`SELECT t.*, u.name AS client_name FROM tasks t JOIN users u ON t.client_id = u.id ORDER BY t.created_at DESC LIMIT 50`).all();

  const taskSection = pendingTasks.length === 0 ? '<div class="empty">কিছু নেই</div>' : pendingTasks.map(t => `
    <div class="card">
      <h3>${esc(t.platform)} — ${esc(t.task_type)}</h3>
      <p class="muted">ক্লায়েন্ট: ${esc(t.client_name)} (${esc(t.client_phone)})</p>
      <p class="muted">লিংক: <a href="${esc(t.link)}" target="_blank">${esc(t.link)}</a></p>
      ${t.instructions ? `<p class="muted">নির্দেশনা: ${esc(t.instructions)}</p>` : ''}
      <p>বাজেট: ৳${t.total_payment} | দরকার: ${t.quantity_needed} জন | প্রতি ওয়ার্কার: ৳${t.worker_payout_each}</p>
      <div class="row">
        <form method="POST" action="/admin/task/${t.id}/approved"><button type="submit">অ্যাপ্রুভ</button></form>
        <form method="POST" action="/admin/task/${t.id}/rejected"><button class="danger" type="submit">বাতিল</button></form>
      </div>
    </div>`).join('');

  const proofSection = pendingProofs.length === 0 ? '<div class="empty">কিছু নেই</div>' : pendingProofs.map(p => `
    <div class="card">
      <h3>${esc(p.platform)} — ${esc(p.task_type)}</h3>
      <p class="muted">ওয়ার্কার: ${esc(p.worker_name)} (${esc(p.worker_phone)})</p>
      <p class="muted">লিংক: <a href="${esc(p.link)}" target="_blank">${esc(p.link)}</a></p>
      <p>পরিশোধ হবে: ৳${p.worker_payout_each}</p>
      <img class="proof-thumb" src="${esc(p.screenshot_path)}" alt="proof">
      <div class="row" style="margin-top:10px;">
        <form method="POST" action="/admin/proof/${p.id}/approved"><button type="submit">অ্যাপ্রুভ</button></form>
        <form method="POST" action="/admin/proof/${p.id}/rejected"><button class="danger" type="submit">বাতিল</button></form>
      </div>
    </div>`).join('');

  const withdrawSection = pendingWithdrawals.length === 0 ? '<div class="empty">কিছু নেই</div>' : pendingWithdrawals.map(w => `
    <div class="card">
      <h3>৳${w.amount} — ${esc(w.worker_name)}</h3>
      <p class="muted">${esc(w.method)}: ${esc(w.number)}</p>
      <div class="row">
        <form method="POST" action="/admin/withdrawal/${w.id}/paid"><button type="submit">পরিশোধ করা হয়েছে</button></form>
        <form method="POST" action="/admin/withdrawal/${w.id}/rejected"><button class="danger" type="submit">বাতিল</button></form>
      </div>
    </div>`).join('');

  const allTasksSection = allTasks.map(t => {
    const cls = (t.status === 'approved' || t.status === 'completed') ? 'ok' : (t.status === 'rejected' ? 'bad' : 'wait');
    return `<div class="card"><h3>${esc(t.platform)} — ${esc(t.task_type)} <span class="badge ${cls}">${esc(t.status)}</span></h3>
      <p class="muted">ক্লায়েন্ট: ${esc(t.client_name)} | ${t.quantity_filled}/${t.quantity_needed} সম্পন্ন</p></div>`;
  }).join('');

  res.send(page('MRBD.com - অ্যাডমিন', `
    ${topbar('MRBD.com — অ্যাডমিন', true)}
    <div class="container">
      <h2 class="section-title">নতুন টাস্ক (অনুমোদনের অপেক্ষায়) — ${pendingTasks.length}</h2>${taskSection}
      <h2 class="section-title">প্রমাণ যাচাই (অপেক্ষমান) — ${pendingProofs.length}</h2>${proofSection}
      <h2 class="section-title">উইথড্র রিকোয়েস্ট (অপেক্ষমান) — ${pendingWithdrawals.length}</h2>${withdrawSection}
      <h2 class="section-title">সাম্প্রতিক সব টাস্ক</h2>${allTasksSection}
    </div>`));
});

app.post('/admin/task/:id/:action', requireLogin, requireRole('admin'), (req, res) => {
  const { id, action } = req.params;
  if (!['approved', 'rejected'].includes(action)) return res.status(400).send('ভুল অ্যাকশন');
  db.prepare('UPDATE tasks SET status = ? WHERE id = ?').run(action, id);
  res.redirect('/admin');
});

app.post('/admin/proof/:id/:action', requireLogin, requireRole('admin'), (req, res) => {
  const { id, action } = req.params;
  const proof = db.prepare('SELECT * FROM proofs WHERE id = ?').get(id);
  if (!proof || proof.status !== 'pending') return res.redirect('/admin');
  if (action === 'approved') {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(proof.task_id);
    db.transaction(() => {
      db.prepare("UPDATE proofs SET status = 'approved', decided_at = datetime('now') WHERE id = ?").run(id);
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(task.worker_payout_each, proof.worker_id);
      const newFilled = task.quantity_filled + 1;
      const newStatus = newFilled >= task.quantity_needed ? 'completed' : task.status;
      db.prepare('UPDATE tasks SET quantity_filled = ?, status = ? WHERE id = ?').run(newFilled, newStatus, task.id);
    })();
  } else if (action === 'rejected') {
    db.prepare("UPDATE proofs SET status = 'rejected', decided_at = datetime('now') WHERE id = ?").run(id);
  }
  res.redirect('/admin');
});

app.post('/admin/withdrawal/:id/:action', requireLogin, requireRole('admin'), (req, res) => {
  const { id, action } = req.params;
  const w = db.prepare('SELECT * FROM withdrawals WHERE id = ?').get(id);
  if (!w || w.status !== 'pending') return res.redirect('/admin');
  if (action === 'paid') {
    db.prepare("UPDATE withdrawals SET status = 'paid', decided_at = datetime('now') WHERE id = ?").run(id);
  } else if (action === 'rejected') {
    db.transaction(() => {
      db.prepare("UPDATE withdrawals SET status = 'rejected', decided_at = datetime('now') WHERE id = ?").run(id);
      db.prepare('UPDATE users SET balance = balance + ? WHERE id = ?').run(w.amount, w.worker_id);
    })();
  }
  res.redirect('/admin');
});

app.listen(PORT, () => console.log(`সার্ভার চলছে: http://localhost:${PORT}`));
