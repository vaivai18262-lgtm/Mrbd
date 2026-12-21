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
