/* ============================================================
   Web 管理后台原型 · 共享脚本
   零外链 · 图标全内联 SVG · 纯原生 JS（本地双击即可打开）
   ============================================================ */
'use strict';

/* ---------- SVG 图标库（内联 path，禁用 emoji 图标） ---------- */
const ICONS = {
  home: '<path d="M3 9l9-7 9 7v11a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M9 22V12h6v10"/>',
  check: '<path d="M20 6L9 17l-5-5"/>',
  x: '<path d="M18 6L6 18M6 6l12 12"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="M21 21l-4.35-4.35"/>',
  grid: '<rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/>',
  list: '<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="3.5" cy="6" r=".5"/><circle cx="3.5" cy="12" r=".5"/><circle cx="3.5" cy="18" r=".5"/>',
  folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
  box: '<path d="M21 8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12"/>',
  edit: '<path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>',
  trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/>',
  move: '<path d="M5 9l-3 3 3 3M9 5l3-3 3 3M15 19l-3 3-3-3M19 9l3 3-3 3M2 12h20M12 2v20"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  upload: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M17 8l-5-5-5 5M12 3v12"/>',
  chart: '<path d="M18 20V10M12 20V4M6 20v-6"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
  users: '<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>',
  team: '<path d="M3 9l1-5h16l1 5M4 9v11a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1V9M3 9h18M9 21v-6h6v6"/>',
  alert: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  chevron: '<path d="M9 18l6-6-6-6"/>',
  camera: '<path d="M23 19a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h4l2-3h6l2 3h4a2 2 0 0 1 2 2z"/><circle cx="12" cy="13" r="4"/>',
  refresh: '<path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
  export: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>',
  history: '<path d="M3 3v5h5"/><path d="M3.05 13A9 9 0 1 0 6 5.3L3 8"/><path d="M12 7v5l4 2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3z"/>',
  package: '<path d="M16.5 9.4l-9-5.19M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"/><path d="M3.27 6.96L12 12.01l8.73-5.05M12 22.08V12"/>',
};

function icon(name, size) {
  const s = size || 18;
  return '<svg viewBox="0 0 24 24" width="' + s + '" height="' + s +
    '" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' +
    (ICONS[name] || ICONS.package) + '</svg>';
}

/* ---------- 页面识别与导航高亮 ---------- */
const PAGE = (document.body.dataset.page) || 'index';
document.addEventListener('DOMContentLoaded', function () {
  document.querySelectorAll('.side-link').forEach(function (a) {
    if (a.dataset.page === PAGE) a.classList.add('active');
  });
});

/* ---------- 通用弹窗 ---------- */
function confirmModal(title, msg, onOk) {
  const m = document.createElement('div');
  m.className = 'modal-mask show';
  m.innerHTML = '<div class="modal"><h4>' + title + '</h4><p>' + msg +
    '</p><div class="m-actions"><button class="btn" data-act="no">取消</button>' +
    '<button class="btn btn-danger" data-act="yes">确认</button></div></div>';
  document.body.appendChild(m);
  m.addEventListener('click', function (e) {
    const act = e.target.dataset && e.target.dataset.act;
    if (act === 'yes') { document.body.removeChild(m); onOk && onOk(); }
    if (act === 'no' || e.target === m) document.body.removeChild(m);
  });
}

/* ---------- 抽屉 ---------- */
function openDrawer(html) {
  let mask = document.querySelector('.mask');
  let drawer = document.querySelector('.drawer');
  if (!mask) { mask = document.createElement('div'); mask.className = 'mask'; document.body.appendChild(mask); }
  if (!drawer) {
    drawer = document.createElement('aside');
    drawer.className = 'drawer';
    drawer.innerHTML = '<div class="d-head"><b></b><button class="d-close">×</button></div><div class="d-body"></div><div class="d-foot"></div>';
    document.body.appendChild(drawer);
    drawer.querySelector('.d-close').addEventListener('click', closeDrawer);
    mask.addEventListener('click', closeDrawer);
  }
  drawer.querySelector('.d-body').innerHTML = html;
  drawer.classList.add('open');
  mask.classList.add('show');
}
function closeDrawer() {
  const d = document.querySelector('.drawer'), m = document.querySelector('.mask');
  if (d) d.classList.remove('open');
  if (m) m.classList.remove('show');
}

/* ---------- mock 数据（原型演示用，PRD §4） ---------- */
const MOCK = {
  locations: [
    { id: 'all', name: '全部物品', n: 128, open: true, children: [
      { id: 'living', name: '客厅', n: 42, open: true, children: [
        { id: 'living-tv', name: '电视柜', n: 18 },
        { id: 'living-sofa', name: '沙发区', n: 24 },
      ]},
      { id: 'bedroom', name: '卧室', n: 35, children: [
        { id: 'bedroom-wardrobe', name: '衣柜', n: 21 },
        { id: 'bedroom-nightstand', name: '床头柜', n: 14 },
      ]},
      { id: 'kitchen', name: '厨房', n: 51, children: [
        { id: 'kitchen-cabinet', name: '橱柜', n: 30 },
        { id: 'kitchen-fridge', name: '冰箱', n: 21 },
      ]},
    ]},
  ],
  items: [
    { id: 'itm1', name: '柠檬精面膜', qty: 3, unit: '盒', price: 59.9, loc: '客厅 > 电视柜', cat: '美妆护肤',
      exp: '2026-11-11', expDays: 92, status: 'ok', note: '收纳箱左边第2格', tags: ['面膜', '常用'], upd: '08-11 10:02 李店长' },
    { id: 'itm2', name: '白衬衫 M', qty: 12, unit: '件', price: 89.0, loc: '客厅 > 电视柜', cat: '服装',
      exp: null, expDays: null, status: 'ok', note: '抽屉第1格', tags: ['服装'], upd: '08-11 10:02 李店长' },
    { id: 'itm3', name: '进口牛奶', qty: 6, unit: '盒', price: 12.5, loc: '厨房 > 冰箱', cat: '食品',
      exp: '2026-08-14', expDays: 3, status: 'exp', note: '冷藏区', tags: ['食品', '临期'], upd: '08-10 18:20 王老板' },
    { id: 'itm4', name: '深海鱼油胶囊', qty: 2, unit: '瓶', price: 128.0, loc: '卧室 > 床头柜', cat: '保健',
      exp: '2026-08-31', expDays: 20, status: 'warn', note: '药品盒', tags: ['保健'], upd: '08-09 09:00 王老板' },
    { id: 'itm5', name: '牛仔裤 29码', qty: 5, unit: '条', price: 199.0, loc: '卧室 > 衣柜', cat: '服装',
      exp: null, expDays: null, status: 'ok', note: '中层', tags: ['服装'], upd: '08-11 13:20 老板审核' },
    { id: 'itm6', name: '挂烫机', qty: 1, unit: '台', price: 399.0, loc: '客厅 > 沙发区', cat: '家电',
      exp: null, expDays: null, status: 'ok', note: '茶几下方', tags: ['家电', '保修'], upd: '08-08 15:00 王老板' },
    { id: 'itm7', name: '全麦面包', qty: 2, unit: '袋', price: 15.9, loc: '厨房 > 橱柜', cat: '食品',
      exp: '2026-08-12', expDays: 1, status: 'exp', note: '第3格', tags: ['食品', '临期'], upd: '08-10 18:20 王老板' },
    { id: 'itm8', name: '落地灯', qty: 1, unit: '盏', price: 249.0, loc: '客厅 > 沙发区', cat: '家居',
      exp: null, expDays: null, status: 'ok', note: '角落', tags: ['家居'], upd: '08-07 12:00 王老板' },
  ],
  reviews: [
    { id: 'CR-1024', type: '报废', who: '小张', role: 'staff', team: '上海淮海店', time: '08-11 14:20',
      item: '女装连衣裙 L', qty: 2, reason: '袖口污损无法销售', status: 'pending' },
    { id: 'CR-1023', type: '丢失', who: '小李', role: 'staff', team: '上海淮海店', time: '08-11 11:35',
      item: '牛仔裤 29码', qty: 1, reason: '盘点发现少 1 条', status: 'pending' },
    { id: 'CR-1022', type: '报废', who: '小王', role: 'staff', team: '成都春熙路店', time: '08-11 09:12',
      item: '针织衫 M', qty: 3, reason: '库存积压超 180 天', status: 'pending' },
    { id: 'CR-1021', type: '借出', who: '小张', role: 'staff', team: '上海淮海店', time: '08-10 16:40',
      item: '挂烫机', qty: 1, reason: '借给隔壁商户展示', status: 'approved' },
    { id: 'CR-1020', type: '丢失', who: '小王', role: 'staff', team: '成都春熙路店', time: '08-10 15:05',
      item: '白色T恤 L', qty: 2, reason: '顾客试穿后未找回', status: 'rejected' },
  ],
  logs: [
    { time: '08-11 14:21', who: '王老板', role: 'admin', team: '上海淮海店', act: '审核通过', obj: 'CR-1024', result: '成功' },
    { time: '08-11 14:20', who: '小张', role: 'staff', team: '上海淮海店', act: '报废申请', obj: 'CR-1024', result: '待审' },
    { time: '08-11 13:20', who: '王老板', role: 'admin', team: '—', act: '审核通过', obj: 'CR-1023', result: '成功' },
    { time: '08-11 11:35', who: '小李', role: 'staff', team: '上海淮海店', act: '丢失申请', obj: 'CR-1023', result: '待审' },
    { time: '08-11 10:02', who: '李店长', role: 'manager', team: '上海淮海店', act: '入库', obj: '白衬衫 M', result: '成功' },
    { time: '08-11 09:12', who: '小王', role: 'staff', team: '成都春熙路店', act: '报废申请', obj: 'CR-1022', result: '待审' },
    { time: '08-10 18:20', who: '王老板', role: 'admin', team: '—', act: '修改', obj: '进口牛奶', result: '成功' },
    { time: '08-10 16:42', who: '王老板', role: 'admin', team: '上海淮海店', act: '审核通过', obj: 'CR-1021', result: '成功' },
    { time: '08-10 16:40', who: '小张', role: 'staff', team: '上海淮海店', act: '借出申请', obj: 'CR-1021', result: '待审' },
    { time: '08-10 15:06', who: '王老板', role: 'admin', team: '成都春熙路店', act: '驳回', obj: 'CR-1020', result: '已驳回' },
  ],
  teams: [
    { name: '上海淮海店', addr: '上海市黄浦区淮海中路 888 号', status: '营业中', items: 128 },
    { name: '成都春熙路店', addr: '成都市锦江区春熙路 10 号', status: '营业中', items: 96 },
    { name: '北京三里屯店', addr: '北京市朝阳区三里屯路 19 号', status: '筹备中', items: 0 },
  ],
  members: [
    { name: '王老板', role: 'admin', team: '全部', status: '在职' },
    { name: '李店长', role: 'manager', team: '上海淮海店', status: '在职' },
    { name: '小张', role: 'staff', team: '上海淮海店', status: '在职' },
    { name: '小李', role: 'staff', team: '上海淮海店', status: '在职' },
    { name: '小王', role: 'staff', team: '成都春熙路店', status: '在职' },
  ],
};

/* ---------- 工具 ---------- */
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function fmtPrice(p) { return '¥' + Number(p).toFixed(2); }
function statusTag(s) {
  return {
    pending: '<span class="tag tag-orange">待审</span>',
    approved: '<span class="tag tag-green">已通过</span>',
    rejected: '<span class="tag tag-red">已驳回</span>',
    success: '<span class="tag tag-green">成功</span>',
  }[s] || '<span class="tag tag-gray">' + esc(s) + '</span>';
}
function roleTag(r) {
  return '<span class="role role-' + r + '">' +
    ({ admin: '老板', manager: '店长', staff: '店员', owner: '管理员', member: '成员' }[r] || r) + '</span>';
}
function expMark(item) {
  if (!item.exp) return '<span class="badge-dot b-green" title="正常"></span>';
  if (item.expDays !== null && item.expDays <= 7) return '<span class="tag tag-red">' + item.expDays + ' 天后</span>';
  if (item.expDays !== null && item.expDays <= 30) return '<span class="tag tag-orange">' + item.expDays + ' 天后</span>';
  return '<span class="badge-dot b-green" title="正常"></span>';
}
function expStatus(item) {
  if (item.expDays !== null && item.expDays <= 7) return 'exp';
  if (item.expDays !== null && item.expDays <= 30) return 'warn';
  return 'ok';
}
