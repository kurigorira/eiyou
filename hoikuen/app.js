'use strict';

var APP_VERSION = '2026-12-04a';

var API_URL = '../api.php';
var WEEKDAYS = ['日','月','火','水','木','金','土'];
var MEAL_KEYS = ['b','s1','l','s2','d'];
var MEAL_NAMES = {b:'朝食',s1:'10時おやつ',l:'昼食',s2:'15時おやつ',d:'夕食'};
var TYPE_LABELS = {'':'−', normal:'普', kizami:'き'};
var TYPE_CYCLE = ['', 'normal', 'kizami'];

var staffList = [];
var children = [];
var holidays = [];
var orders = {};
var opHistory = [];
var config = {};
var hoikuConfirmed = {};
var prices = {};
var shifts = {};
var shiftDefs = [];      // 勤務区分マスタ [{name, meals:{b,s1,l,s2,d}}]
var hoikuConfig = {};    // 保育園専用の設定（管理者パスワード等）
var hoikuStaff = [];     // 保育園で働く職員（保育士）[{id, name, role}]
var hoikuShifts = {};    // 保育士の勤務 {年月: {保育士ID: {日: '早番'}}}
var shiftDepts = {};     // 勤務管理DBから取り込んだ部署CD {年月: {職員ID: '014'}}
var hoikuMembers = [];   // 保育園の職員として選んだ職員ID（部署で区別できない場合に使う）
var hoikuShiftKinds = []; // 保育園職員の勤務種マスタ（例: 早番/日勤/遅番）
var hAdminMode = false;
var toastTimer = null;
var orderLocked = true;
var orderDirty = false;

function apiSave(key, data) {
  fetch(API_URL + '?key=' + key, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(data)
  }).catch(function(e) { console.error('Save failed:', key, e); });
}

function loadData() {
  return fetch(API_URL + '?key=all').then(function(r) { return r.json(); }).then(function(d) {
    staffList = d.staff || [];
    children = d.children || [];
    holidays = d.holidays || [];
    orders = d.hoiku_orders || {};
    opHistory = d.hoiku_history || [];
    config = d.config || {};
    hoikuConfirmed = d.hoiku_confirmed || {};
    prices = d.prices || {};
    shifts = d.shifts || {};
    shiftDefs = d.shiftdefs || [];
    hoikuConfig = d.hoiku_config || {};
    hoikuStaff = d.hoiku_staff || [];
    hoikuShifts = d.hoiku_shifts || {};
    shiftDepts = d.shift_depts || {};
    hoikuMembers = d.hoiku_members || [];
    hoikuShiftKinds = d.hoiku_shiftkinds || [];
  });
}

function saveOrders() { apiSave('hoiku_orders', orders); }
function saveOrdersForChild(childId, y, m) {
  var key = y + '-' + pad(m);
  var partial = {};
  partial[key] = {};
  partial[key][childId] = (orders[key] && orders[key][childId]) ? orders[key][childId] : null;
  apiMerge('hoiku_orders', partial, 2);
}
// 保存要求を key ごとに直列化する（並行送信で古い内容が新しい内容を上書きするのを防ぐ）
var mergeQueue = {};

function mergePartialInto(target, src, depth) {
  for (var k in src) {
    if (depth >= 2 && src[k] && typeof src[k] === 'object' && !Array.isArray(src[k])) {
      if (!target[k] || typeof target[k] !== 'object' || Array.isArray(target[k])) target[k] = {};
      mergePartialInto(target[k], src[k], depth - 1);
    } else {
      target[k] = src[k];
    }
  }
}

function apiMerge(key, data, depth) {
  var q = mergeQueue[key];
  if (!q) q = mergeQueue[key] = {inFlight: false, pending: null, pendingDepth: depth};
  if (q.inFlight) {
    if (!q.pending) { q.pending = {}; q.pendingDepth = depth; }
    mergePartialInto(q.pending, data, depth || 1);
    return;
  }
  q.inFlight = true;
  var url = API_URL + '?key=' + key + '&action=merge';
  if (depth) url += '&depth=' + depth;
  fetch(url, {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(data)
  }).catch(function(e) {
    console.error('Merge failed:', key, e);
  }).then(function() {
    q.inFlight = false;
    if (q.pending) {
      var next = q.pending, nextDepth = q.pendingDepth;
      q.pending = null;
      apiMerge(key, next, nextDepth);
    }
  });
}
function saveHistory() { apiSave('hoiku_history', opHistory); }
function saveConfirmed() { apiSave('hoiku_confirmed', hoikuConfirmed); }

function addHistory(staffId, childId, yearMonth, action, detail) {
  var s = getStaffById(staffId);
  var c = getChildById(childId);
  opHistory.unshift({
    timestamp: new Date().toLocaleString('ja-JP'),
    staffId: staffId,
    staffName: s ? s.name : staffId,
    childId: childId,
    childName: c ? c.name : childId,
    yearMonth: yearMonth,
    action: action,
    detail: detail || ''
  });
  if (opHistory.length > 2000) opHistory = opHistory.slice(0, 2000);
  saveHistory();
}

function showToast(msg) {
  var el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(function() { el.classList.remove('show'); }, 2000);
}

function pad(n) { return n < 10 ? '0' + n : '' + n; }
function fmtDate(d) { return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate()); }
function daysInMonth(y, m) { return new Date(y, m, 0).getDate(); }
function dayOfWeek(y, m, d) { return new Date(y, m-1, d).getDay(); }
function isWeekend(y, m, d) { var dow = dayOfWeek(y,m,d); return dow===0||dow===6; }
function getHolidayName(dateStr) {
  for (var i=0; i<holidays.length; i++) { if(holidays[i].date===dateStr) return holidays[i].name; }
  return null;
}
function isHoliday(dateStr) { return getHolidayName(dateStr) !== null; }
function isWorkday(y, m, d) {
  return !isWeekend(y,m,d) && !isHoliday(y+'-'+pad(m)+'-'+pad(d));
}

function getStaffById(id) {
  for (var i=0; i<staffList.length; i++) { if(staffList[i].id===id) return staffList[i]; }
  return null;
}
function getChildById(id) {
  for (var i=0; i<children.length; i++) { if(children[i].id===id) return children[i]; }
  return null;
}
function getChildrenByStaff(staffId) {
  return sortChildrenByAgeNow(children.filter(function(c) { return c.staffId === staffId; }));
}
function getStaffWithChildren() {
  var ids = {};
  for (var i=0; i<children.length; i++) ids[children[i].staffId] = true;
  return staffList.filter(function(s) { return ids[s.id]; }).sort(function(a,b) {
    if (a.dept < b.dept) return -1; if (a.dept > b.dept) return 1;
    if (a.id < b.id) return -1; if (a.id > b.id) return 1; return 0;
  });
}

function emptyMeal() { return {b:'',s1:'',l:'',s2:'',d:''}; }

// ==================== 区分・料金・勤務区分 ====================
var CHILD_CATEGORIES = [
  {key:'zaien',  label:'在園児'},
  {key:'ichiji', label:'一時預かり'},
  {key:'gakudo', label:'学童'}
];
function categoryLabel(key) {
  for (var i=0; i<CHILD_CATEGORIES.length; i++) {
    if (CHILD_CATEGORIES[i].key === key) return CHILD_CATEGORIES[i].label;
  }
  return CHILD_CATEGORIES[0].label; // 未設定は在園児として扱う
}
function childCategory(c) { return (c && c.category) ? c.category : 'zaien'; }

// ==================== 子供の年齢 ====================
// 基準日は「その月の1日」。月の途中で誕生日が来ても帳票内で表示が揺れないようにする。
// 戻り値: {years, months, totalMonths} ／ 生年月日が無い場合は null
function childAge(c, y, m) {
  if (!c || !c.birth) return null;
  var p = String(c.birth).split('-');
  if (p.length < 3) return null;
  var by = parseInt(p[0],10), bm = parseInt(p[1],10), bd = parseInt(p[2],10);
  if (!by || !bm || !bd) return null;
  var total = (y - by) * 12 + (m - bm);
  if (bd > 1) total -= 1;          // その月の1日時点でまだ誕生日が来ていない
  if (total < 0) total = 0;
  return {years: Math.floor(total/12), months: total%12, totalMonths: total};
}
// 「2歳3か月」の形で返す。生年月日が無ければ空文字
function childAgeText(c, y, m) {
  var a = childAge(c, y, m);
  if (!a) return '';
  return a.years + '歳' + a.months + 'か月';
}
// その月の注文から、子供の食種を判定する。
// 元の帳票の氏名の下にある［ ］欄にあたる。
//   すべてきざみ食 → 「きざみ」
//   一部がきざみ食 → 「一部きざみ」
//   きざみ食なし   → 空欄（普通食）
function childMealType(c, y, m) {
  var days = daysInMonth(y, m);
  var n = 0, k = 0;
  for (var d=1; d<=days; d++) {
    var o = getCountedOrder(c.id, y, m, d);
    for (var i=0; i<MEAL_KEYS.length; i++) {
      var v = o[MEAL_KEYS[i]];
      if (v === 'kizami') k++;
      else if (v) n++;
    }
  }
  if (k === 0) return '';
  return n === 0 ? 'きざみ' : '一部きざみ';
}

// 月齢の大きい順（年長が上）に並べる。生年月日が無い子は最後にまわす。
// 画面・Excelとも、子供を並べるところはすべてこれを使う。
function sortChildrenByAge(list, y, m) {
  return list.slice().sort(function(a, b) {
    var aa = childAge(a, y, m), ab = childAge(b, y, m);
    if (aa && ab) {
      if (aa.totalMonths !== ab.totalMonths) return ab.totalMonths - aa.totalMonths;
    } else if (aa) { return -1; }
    else if (ab) { return 1; }
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
  });
}
// 今月を基準に並べる（年月の指定がない画面用）
function sortChildrenByAgeNow(list) {
  var n = new Date();
  return sortChildrenByAge(list, n.getFullYear(), n.getMonth()+1);
}

// 職員IDを数値として比較する（"98885" < "122182" のように桁数が違っても正しく並ぶ）
function compareStaffId(a, b) {
  var na = parseInt(String(a).replace(/[^0-9]/g, ''), 10);
  var nb = parseInt(String(b).replace(/[^0-9]/g, ''), 10);
  var va = isNaN(na), vb = isNaN(nb);
  if (!va && !vb && na !== nb) return na - nb;
  if (va !== vb) return va ? 1 : -1;   // 数字でないIDは後ろへ
  return String(a) < String(b) ? -1 : (String(a) > String(b) ? 1 : 0);
}

function getMealPrice(category, mealKey) {
  var row = prices[category || 'zaien'];
  var v = row ? row[mealKey] : 0;
  v = parseInt(v, 10);
  return isNaN(v) ? 0 : v;
}
// 保育料（1日あたり）。一時預かり・学童は1日いくらで、在園児は月額保育料に
// 含まれるため通常0円。食事料金と同じ「食事料金マスタ」に並べて設定する。
var CARE_KEY = 'care';
function getCarePrice(category) {
  var row = prices[category || 'zaien'];
  var v = row ? row[CARE_KEY] : 0;
  v = parseInt(v, 10);
  return isNaN(v) ? 0 : v;
}
function yen(n) { return Number(n || 0).toLocaleString('ja-JP') + '円'; }

function getShift(staffId, y, m, d) {
  var ym = y + '-' + pad(m);
  if (!shifts[ym] || !shifts[ym][staffId]) return '';
  return shifts[ym][staffId][d] || '';
}

// 勤務区分を手入力で書き換える（メモリ上のみ。保存は saveShiftDay / saveShiftStaffMonth）
function setShift(staffId, y, m, d, value) {
  var ym = y + '-' + pad(m);
  // PHPの json_encode は空の配列を [] として書き出すため、
  // 読み込んだ値が配列だったらオブジェクトに作り直してから代入する
  if (!shifts[ym] || Object.prototype.toString.call(shifts[ym]) === '[object Array]') shifts[ym] = {};
  if (!shifts[ym][staffId] || Object.prototype.toString.call(shifts[ym][staffId]) === '[object Array]') {
    shifts[ym][staffId] = {};
  }
  var v = (value == null) ? '' : String(value).trim();
  if (v === '') delete shifts[ym][staffId][d];
  else shifts[ym][staffId][String(d)] = v;
}

// 1日分の勤務区分をサーバーに保存する
function saveShiftDay(staffId, y, m, d, value) {
  var ym = y + '-' + pad(m);
  var partial = {};
  partial[ym] = {};
  partial[ym][staffId] = {};
  partial[ym][staffId][String(d)] = (value === '') ? null : value;
  apiMerge('shifts', partial, 3);
}

// 1人分の1か月をまとめてサーバーに保存する
function saveShiftStaffMonth(staffId, y, m) {
  var ym = y + '-' + pad(m);
  var cur = (shifts[ym] && shifts[ym][staffId]) ? shifts[ym][staffId] : {};
  var hasAny = false;
  for (var k in cur) { hasAny = true; break; }
  if (!hasAny && shifts[ym]) delete shifts[ym][staffId];
  var partial = {};
  partial[ym] = {};
  // 消した日も反映させるため、この職員の1か月分は丸ごと置き換える。
  // 空になったときは null を送る（PHPが {} を [] として書き出すのを防ぐ）
  partial[ym][staffId] = hasAny ? cur : null;
  apiMerge('shifts', partial, 2);
}

// 勤務区分の選択肢。マスタに無い値（DB取込の勤務CD等）も選択肢に残す
function shiftOptionsHtml(current) {
  var cur = current || '';
  var html = '<option value="">−</option>';
  var found = (cur === '');
  for (var i = 0; i < shiftDefs.length; i++) {
    var n = shiftDefs[i].name;
    if (n === cur) found = true;
    html += '<option value="' + esc(n) + '"' + (n === cur ? ' selected' : '') + '>' + esc(n) + '</option>';
  }
  if (!found) {
    html += '<option value="' + esc(cur) + '" selected>' + esc(cur) + '（マスタ未登録）</option>';
  }
  return html;
}

// 子供1人の月間の食数と金額を集計する
function childMonthCost(child, y, m) {
  var days = daysInMonth(y, m);
  var cat = childCategory(child);
  var counts = {b:0,s1:0,l:0,s2:0,d:0};
  var amount = 0;
  var useDays = 0;   // 利用日数。1食でも注文がある日を1日と数える（出欠確認表と同じ基準）
  for (var d=1; d<=days; d++) {
    var o = getCountedOrder(child.id, y, m, d);
    var any = false;
    for (var k=0; k<MEAL_KEYS.length; k++) {
      var mk = MEAL_KEYS[k];
      if (o[mk]) { counts[mk]++; amount += getMealPrice(cat, mk); any = true; }
    }
    if (any) useDays++;
  }
  var total = 0;
  for (var k=0; k<MEAL_KEYS.length; k++) total += counts[MEAL_KEYS[k]];
  var care = useDays * getCarePrice(cat);
  return {counts: counts, total: total, amount: amount,
          useDays: useDays, care: care, sum: amount + care, category: cat};
}

// 職員別（保護者別）の月間食事代
function staffMonthCostRows(y, m) {
  var byStaff = {};
  // 職員の中での子供の並びも月齢の大きい順に揃える
  var kidsSorted = sortChildrenByAge(children, y, m);
  for (var i=0; i<kidsSorted.length; i++) {
    var c = kidsSorted[i];
    var r = childMonthCost(c, y, m);
    if (r.total === 0) continue;
    if (!byStaff[c.staffId]) {
      byStaff[c.staffId] = {staffId: c.staffId, kids: [], amount: 0, total: 0,
                            useDays: 0, care: 0, sum: 0};
    }
    byStaff[c.staffId].kids.push({child: c, r: r});
    byStaff[c.staffId].amount  += r.amount;
    byStaff[c.staffId].total   += r.total;
    byStaff[c.staffId].useDays += r.useDays;
    byStaff[c.staffId].care    += r.care;
    byStaff[c.staffId].sum     += r.sum;
  }
  var ids = Object.keys(byStaff).sort();
  var out = [];
  for (var j=0; j<ids.length; j++) {
    var s = getStaffById(ids[j]);
    var e = byStaff[ids[j]];
    e.staffName = s ? s.name : ids[j];
    e.dept = s ? s.dept : '';
    out.push(e);
  }
  return out;
}

// 集計用: 「確定」済みの注文だけを対象にする（未確定は0扱い）
function getCountedOrder(childId, y, m, d) {
  if (!getOrderStatus(childId, y, m)) return emptyMeal();
  return getOrder(childId, y, m, d);
}
function getOrder(childId, y, m, d) {
  var key = y+'-'+pad(m);
  if (!orders[key] || !orders[key][childId] || !orders[key][childId][d]) return emptyMeal();
  var o = orders[key][childId][d];
  return {b:o.b||'', s1:o.s1||'', l:o.l||'', s2:o.s2||'', d:o.d||''};
}
function setOrder(childId, y, m, d, meal, val) {
  var key = y+'-'+pad(m);
  if (!orders[key]) orders[key] = {};
  if (!orders[key][childId]) orders[key][childId] = {};
  if (!orders[key][childId][d]) orders[key][childId][d] = emptyMeal();
  orders[key][childId][d][meal] = val;
}

function getOrderStatus(childId, y, m) {
  var sKey = y+'-'+pad(m)+'_'+childId;
  return hoikuConfirmed[sKey] === true;
}
function setOrderConfirmed(childId, y, m, val) {
  var sKey = y+'-'+pad(m)+'_'+childId;
  if (val) hoikuConfirmed[sKey] = true; else delete hoikuConfirmed[sKey];
  var partial = {};
  partial[sKey] = val ? true : null;
  apiMerge('hoiku_confirmed', partial);
}

function getEditPassword() { return config.password || ''; }
function esc(s) { var d=document.createElement('div'); d.textContent=s; return d.innerHTML; }
function typeLabel(v) { return v==='normal'?'普通食':v==='kizami'?'きざみ食':''; }


// ==================== 勤務区分マスタ ====================
// 標準の勤務区分と、その勤務のときに子供に必要な食事
var DEFAULT_SHIFT_DEFS = [
  {name:'Ａ',     code:'', meals:{b:false, s1:true,  l:true,  s2:true,  d:false}},
  {name:'ＡＭ',   code:'', meals:{b:false, s1:true,  l:true,  s2:false, d:false}},
  {name:'ＰＭ',   code:'', meals:{b:false, s1:false, l:false, s2:true,  d:false}},
  {name:'夕診',   code:'', meals:{b:false, s1:false, l:false, s2:true,  d:true }},
  {name:'日夕診', code:'', meals:{b:false, s1:true,  l:true,  s2:true,  d:true }},
  {name:'入',     code:'', meals:{b:false, s1:false, l:false, s2:false, d:true }},
  {name:'明',     code:'', meals:{b:true,  s1:false, l:false, s2:false, d:false}}
];

// 勤務区分は「名称」でも「勤務CD」でも引けるようにする。
// 勤務管理DBから勤務CDのまま取り込まれた場合に対応するため。
function getShiftDef(value) {
  if (!value) return null;
  var v = String(value).trim();
  for (var i=0; i<shiftDefs.length; i++) {
    if (shiftDefs[i].name === v) return shiftDefs[i];
  }
  for (var i=0; i<shiftDefs.length; i++) {
    if (shiftDefs[i].code && String(shiftDefs[i].code).trim() === v) return shiftDefs[i];
  }
  return null;
}

// ==================== 保育園の職員（部署＝保育園） ====================
// 保育園で働く職員は職員マスタに部署「保育園」で登録されており、
// 勤務区分も勤務管理DBから取り込まれる。その職員を部署名で拾う。
var DEFAULT_HOIKU_DEPT = '保育園';

function getHoikuDeptName() {
  var v = hoikuConfig && hoikuConfig.staffDept ? String(hoikuConfig.staffDept).trim() : '';
  return v === '' ? DEFAULT_HOIKU_DEPT : v;
}
// 部署名の一致判定。完全一致を優先し、無ければ部分一致でも拾う
// （「保育園」「院内保育園」「保育所」などの表記ゆれに対応する）
function isHoikuDeptName(dept) {
  var target = getHoikuDeptName();
  var d = String(dept || '').trim();
  if (d === '') return false;
  if (d === target) return true;
  return d.indexOf(target) >= 0 || target.indexOf(d) >= 0;
}
// 保育園の職員を氏名順で返す。
// ① 「保育園職員」タブで個別に選んだ職員があればそれを使う
//    （保育園が総務課などに含まれていて、部署では区別できない場合）
// ② 選んでいなければ、部署が保育園の職員を自動で拾う
function getHoikuDeptStaff() {
  var target = getHoikuDeptName();
  var byId = {};
  for (var i=0; i<staffList.length; i++) byId[staffList[i].id] = staffList[i];

  var picked = {};
  if (hoikuMembers.length > 0) {
    for (var i=0; i<hoikuMembers.length; i++) picked[hoikuMembers[i]] = true;
  } else {
    // 取り込んだ部署CDが保育園の職員
    var ym = currentReportYm();
    var map = (ym && shiftDepts[ym]) ? shiftDepts[ym] : null;
    if (map) {
      for (var sid in map) {
        if (deptNameByCode(map[sid]) === target) picked[sid] = true;
      }
    }
    // 職員マスタの部署名が保育園の職員
    for (var i=0; i<staffList.length; i++) {
      if (isHoikuDeptName(staffList[i].dept)) picked[staffList[i].id] = true;
    }
  }

  var list = [];
  for (var sid in picked) {
    list.push(byId[sid] || {id: sid, name: '', dept: ''});
  }
  // 職員IDの若い順に並べる
  list.sort(function(a, b) { return compareStaffId(a.id, b.id); });
  return list;
}

// ==================== 保育園の職員を個別に選ぶ ====================
function isHoikuMember(id) {
  for (var i=0; i<hoikuMembers.length; i++) if (hoikuMembers[i] === id) return true;
  return false;
}
function saveHoikuMembers() { apiSave('hoiku_members', hoikuMembers); }

function toggleHoikuMember(id, on) {
  if (on && !isHoikuMember(id)) hoikuMembers.push(id);
  if (!on) {
    var next = [];
    for (var i=0; i<hoikuMembers.length; i++) if (hoikuMembers[i] !== id) next.push(hoikuMembers[i]);
    hoikuMembers = next;
  }
  saveHoikuMembers();
  renderHoikuMemberUI();
}

function initHoikuMemberTab() {
  var sel = document.getElementById('hm-dept');
  if (!sel) return;
  var get = function(k) { return fetch(API_URL + '?key=' + k + '&t=' + Date.now()).then(function(r){return r.json();}); };
  Promise.all([get('staff'), get('hoiku_members'), get('shift_depts')]).then(function(res) {
    staffList    = res[0] || [];
    hoikuMembers = res[1] || [];
    shiftDepts   = res[2] || {};
  }).catch(function(){}).then(function() {
    populateHoikuMemberDept();
    renderHoikuMemberUI();
  });
}

// 職員の部署名（年月に依存しない。取り込んだ部署CDのうち最も新しい月を使う）
function staffDeptAny(staffId) {
  var months = [];
  for (var ym in shiftDepts) months.push(ym);
  months.sort();
  for (var i=months.length-1; i>=0; i--) {
    var c = shiftDepts[months[i]][staffId];
    if (c) {
      var n = deptNameByCode(c);
      if (n !== '') return n;
    }
  }
  var st = getStaffById(staffId);
  var d = st && st.dept ? String(st.dept).trim() : '';
  return d === '' ? DEPT_NONE : d;
}

function populateHoikuMemberDept() {
  var sel = document.getElementById('hm-dept');
  if (!sel) return;
  var cur = sel.value;
  var counts = {};
  for (var i=0; i<staffList.length; i++) {
    var d = staffDeptAny(staffList[i].id);
    counts[d] = (counts[d] || 0) + 1;
  }
  var names = Object.keys(counts).sort(function(a, b) {
    if (a === DEPT_NONE) return 1;
    if (b === DEPT_NONE) return -1;
    var ka = deptSortKey(a), kb = deptSortKey(b);
    return ka < kb ? -1 : (ka > kb ? 1 : 0);
  });
  var html = '<option value="">全部署（' + staffList.length + '名）</option>';
  for (var i=0; i<names.length; i++) {
    html += '<option value="' + esc(names[i]) + '">'
         +  esc(deptLabel(names[i]) + '（' + counts[names[i]] + '名）') + '</option>';
  }
  sel.innerHTML = html;
  sel.value = cur;
  if (sel.selectedIndex < 0) sel.value = '';
}

// 絞り込み条件に合う職員
function filteredHoikuCandidates() {
  var dept = document.getElementById('hm-dept').value;
  var q = (document.getElementById('hm-search').value || '').toLowerCase();
  var out = [];
  for (var i=0; i<staffList.length; i++) {
    var st = staffList[i];
    if (dept && staffDeptAny(st.id) !== dept) continue;
    if (q && st.id.toLowerCase().indexOf(q) === -1 &&
        (st.name || '').toLowerCase().indexOf(q) === -1) continue;
    out.push(st);
  }
  out.sort(function(a, b) {
    var na = a.name || a.id, nb = b.name || b.id;
    return na < nb ? -1 : (na > nb ? 1 : 0);
  });
  return out;
}

function renderHoikuMemberUI() {
  var listEl = document.getElementById('hm-list');
  var selEl  = document.getElementById('hm-selected');
  var cntEl  = document.getElementById('hm-count');
  if (!listEl) return;

  var cands = filteredHoikuCandidates();
  var html = '';
  if (cands.length === 0) {
    html = '<p class="placeholder-msg" style="padding:14px">該当する職員がいません</p>';
  } else {
    for (var i=0; i<cands.length; i++) {
      var st = cands[i];
      html += '<label style="display:block;padding:3px 4px;font-size:0.85rem;cursor:pointer">'
           +  '<input type="checkbox" class="hm-cb" data-id="' + esc(st.id) + '"'
           +  (isHoikuMember(st.id) ? ' checked' : '') + '> '
           +  esc(st.name || '(氏名なし)')
           +  ' <span style="color:#888;font-size:0.78rem">' + esc(st.id)
           +  '／' + esc(staffDeptAny(st.id)) + '</span></label>';
    }
  }
  listEl.innerHTML = html;
  var cbs = listEl.querySelectorAll('input.hm-cb');
  for (var i=0; i<cbs.length; i++) {
    cbs[i].addEventListener('change', function() {
      toggleHoikuMember(this.getAttribute('data-id'), this.checked);
    });
  }

  // 選択中の一覧
  var chosen = getHoikuDeptStaff();
  if (cntEl) cntEl.textContent = hoikuMembers.length;
  var html2 = '';
  if (hoikuMembers.length === 0) {
    html2 = '<p class="placeholder-msg" style="padding:14px;font-size:0.85rem">'
          + '選んでいません。<br>この場合は部署「' + esc(getHoikuDeptName()) + '」の職員が自動で対象になります。</p>';
  } else {
    for (var i=0; i<chosen.length; i++) {
      var c = chosen[i];
      html2 += '<div style="padding:3px 4px;font-size:0.85rem;display:flex;justify-content:space-between;gap:6px">'
            +  '<span>' + esc(c.name || '(氏名なし)')
            +  ' <span style="color:#888;font-size:0.78rem">' + esc(c.id) + '</span></span>'
            +  '<button class="btn-sm hm-del" data-id="' + esc(c.id) + '">外す</button></div>';
    }
  }
  selEl.innerHTML = html2;
  var dels = selEl.querySelectorAll('button.hm-del');
  for (var i=0; i<dels.length; i++) {
    dels[i].addEventListener('click', function() { toggleHoikuMember(this.getAttribute('data-id'), false); });
  }
}

function addVisibleHoikuMembers() {
  var cands = filteredHoikuCandidates();
  if (cands.length === 0) { setHoikuMemberStatus('追加できる職員がいません', true); return; }
  if (!confirm('表示中の ' + cands.length + '名を保育園の職員に追加します。よろしいですか？')) return;
  var n = 0;
  for (var i=0; i<cands.length; i++) {
    if (!isHoikuMember(cands[i].id)) { hoikuMembers.push(cands[i].id); n++; }
  }
  saveHoikuMembers();
  renderHoikuMemberUI();
  setHoikuMemberStatus(n + '名を追加しました（合計 ' + hoikuMembers.length + '名）');
  showToast(n + '名を追加しました');
}

function clearHoikuMembers() {
  if (hoikuMembers.length === 0) return;
  if (!confirm('選択をすべて解除しますか？\n\n解除すると、部署「' + getHoikuDeptName()
             + '」の職員が自動で対象になります。')) return;
  hoikuMembers = [];
  saveHoikuMembers();
  renderHoikuMemberUI();
  setHoikuMemberStatus('選択を解除しました');
  showToast('選択を解除しました');
}

function setHoikuMemberStatus(msg, isError) {
  var el = document.getElementById('hm-status');
  if (!el) return;
  el.style.color = isError ? '#dc3545' : '';
  el.textContent = msg;
}

// ==================== 保育士の個別登録（職員マスタに無い方の補助） ====================

// 設定タブ: 保育園の部署名
function renderHoikuDeptSetting() {
  var inp = document.getElementById('hdept-input');
  var pv  = document.getElementById('hdept-preview');
  if (!inp) return;
  inp.value = getHoikuDeptName();
  if (!pv) return;
  var list = getHoikuDeptStaff();
  if (list.length === 0) {
    pv.style.color = '#dc3545';
    pv.textContent = '該当する職員がいません。職員マスタの部署名をご確認ください。';
  } else {
    pv.style.color = '';
    var names = [];
    for (var i=0; i<list.length && i<8; i++) names.push(list[i].name || list[i].id);
    pv.textContent = '該当する職員: ' + list.length + '名（' + names.join('、')
                   + (list.length > 8 ? ' ほか' : '') + '）';
  }
}

function saveHoikuDeptSetting() {
  var v = (document.getElementById('hdept-input').value || '').trim();
  var next = {}; for (var k in hoikuConfig) next[k] = hoikuConfig[k];
  if (v === '') delete next.staffDept; else next.staffDept = v;
  saveHoikuConfig(next, function(err) {
    var el = document.getElementById('hdept-status');
    if (err) { if (el) { el.style.color = '#dc3545'; el.textContent = '保存に失敗しました: ' + err; } return; }
    if (el) { el.style.color = ''; el.textContent = '保存しました'; }
    renderHoikuDeptSetting();
    showToast('保育園の部署名を「' + getHoikuDeptName() + '」にしました');
  });
}

// ==================== 保育士の個別登録（職員マスタに無い方の補助） ====================
// 勤務種の初期値。「保育園職員」タブの「勤務種の設定」で自由に追加・変更できる。
var DEFAULT_HOIKU_SHIFT_VALUES = [
  '×', '有', 'リフ休',
  '●E', '●G',
  '・A', '・B', '・C', '・D',
  '△=', '○-',
  '●EX', '●EY', '●GX', '●GY',
  'X▲G', 'X▲H', 'Y▲G', 'Y▲H'
];
// 勤務種の補足。入力時の選択肢と設定画面の凡例に出す（保存される値は勤務種そのもの）
var HOIKU_SHIFT_NOTES = {
  '×':    '週休',
  '有':   '有休',
  'リフ休': 'リフレッシュ休暇',
  '△=':  '夜勤 入り',
  '○-':  '夜勤 明け',
  'X▲G': '13:30−17:30',
  'X▲H': '14:00−18:00'
};

// 勤務表に入力する職員の一覧。
// ① 職員マスタから「保育園職員」タブで選んだ職員
// ② 職員マスタに無い方として個別登録した保育士
// の両方をまとめ、職員IDの若い順（個別登録は最後）に並べる。
function getHoikuShiftTargets() {
  var out = [];
  var byId = {};
  for (var i=0; i<staffList.length; i++) byId[staffList[i].id] = staffList[i];
  for (var i=0; i<hoikuMembers.length; i++) {
    var sid = hoikuMembers[i], st = byId[sid];
    out.push({id: sid, name: st ? st.name : sid, role: '', fromMaster: true});
  }
  out.sort(function(a, b) { return compareStaffId(a.id, b.id); });
  var extra = getHoikuStaffSorted();
  for (var i=0; i<extra.length; i++) {
    out.push({id: extra[i].id, name: extra[i].name, role: extra[i].role || '', fromMaster: false});
  }
  return out;
}

// 勤務種の一覧（マスタ＋すでに使われている値）
function getHoikuShiftKinds() {
  var seen = {}, vals = [];
  var src = (hoikuShiftKinds && hoikuShiftKinds.length) ? hoikuShiftKinds : DEFAULT_HOIKU_SHIFT_VALUES;
  for (var i=0; i<src.length; i++) {
    var v = String(src[i]).trim();
    if (v && !seen[v]) { seen[v] = true; vals.push(v); }
  }
  // 過去に入力した値も候補に残す（マスタから消しても入力済みの分は選べる）
  for (var ym in hoikuShifts) {
    for (var sid in hoikuShifts[ym]) {
      for (var d in hoikuShifts[ym][sid]) {
        var v2 = String(hoikuShifts[ym][sid][d]).trim();
        if (v2 && !seen[v2]) { seen[v2] = true; vals.push(v2); }
      }
    }
  }
  return vals;
}
function saveHoikuShiftKinds() { apiSave('hoiku_shiftkinds', hoikuShiftKinds); }

function getHoikuStaffById(id) {
  for (var i=0; i<hoikuStaff.length; i++) if (hoikuStaff[i].id === id) return hoikuStaff[i];
  return null;
}
// 並び順 → 氏名の順に整列した保育士の一覧
function getHoikuStaffSorted() {
  return hoikuStaff.slice().sort(function(a, b) {
    var oa = (a.order == null) ? 9999 : Number(a.order);
    var ob = (b.order == null) ? 9999 : Number(b.order);
    if (oa !== ob) return oa - ob;
    return a.name < b.name ? -1 : (a.name > b.name ? 1 : 0);
  });
}
function saveHoikuStaff() { apiSave('hoiku_staff', hoikuStaff); }

function getHoikuShift(staffId, y, m, d) {
  var ym = y + '-' + pad(m);
  if (!hoikuShifts[ym] || !hoikuShifts[ym][staffId]) return '';
  return hoikuShifts[ym][staffId][d] || '';
}
function setHoikuShift(staffId, y, m, d, value) {
  var ym = y + '-' + pad(m);
  // PHPが空のオブジェクトを [] として書き出すため、配列なら作り直す
  if (!hoikuShifts[ym] || Object.prototype.toString.call(hoikuShifts[ym]) === '[object Array]') hoikuShifts[ym] = {};
  if (!hoikuShifts[ym][staffId] ||
      Object.prototype.toString.call(hoikuShifts[ym][staffId]) === '[object Array]') {
    hoikuShifts[ym][staffId] = {};
  }
  var v = (value == null) ? '' : String(value).trim();
  if (v === '') delete hoikuShifts[ym][staffId][d];
  else hoikuShifts[ym][staffId][String(d)] = v;
}
function saveHoikuShiftDay(staffId, y, m, d, value) {
  var ym = y + '-' + pad(m);
  var partial = {};
  partial[ym] = {};
  partial[ym][staffId] = {};
  partial[ym][staffId][String(d)] = (value === '') ? null : value;
  apiMerge('hoiku_shifts', partial, 3);
}
function saveHoikuShiftMonth(staffId, y, m) {
  var ym = y + '-' + pad(m);
  var cur = (hoikuShifts[ym] && hoikuShifts[ym][staffId]) ? hoikuShifts[ym][staffId] : {};
  var hasAny = false;
  for (var k in cur) { hasAny = true; break; }
  if (!hasAny && hoikuShifts[ym]) delete hoikuShifts[ym][staffId];
  var partial = {};
  partial[ym] = {};
  partial[ym][staffId] = hasAny ? cur : null;
  apiMerge('hoiku_shifts', partial, 2);
}

// ==================== 保育士管理タブ ====================
function initHoikuStaffTab() {
  var ySel = document.getElementById('hss-year');
  var mSel = document.getElementById('hss-month');
  if (ySel && ySel.options.length === 0) {
    var now = new Date();
    for (var y=now.getFullYear()-1; y<=now.getFullYear()+2; y++) {
      var o = document.createElement('option'); o.value=y; o.textContent=y; ySel.appendChild(o);
    }
    for (var m=1; m<=12; m++) {
      var o2 = document.createElement('option'); o2.value=m; o2.textContent=m; mSel.appendChild(o2);
    }
    ySel.value = now.getFullYear(); mSel.value = now.getMonth()+1;
  }
  var get = function(k) { return fetch(API_URL + '?key=' + k + '&t=' + Date.now()).then(function(r){return r.json();}); };
  Promise.all([get('hoiku_staff'), get('hoiku_shifts'), get('hoiku_shiftkinds'),
               get('hoiku_members'), get('staff')]).then(function(res) {
    hoikuStaff      = res[0] || [];
    hoikuShifts     = res[1] || {};
    hoikuShiftKinds = res[2] || [];
    hoikuMembers    = res[3] || [];
    staffList       = res[4] || staffList;
  }).catch(function(){}).then(function() {
    renderHoikuStaffList();
    renderHoikuShiftKinds();
    renderHoikuShiftValues();
    renderHoikuShiftGrid();
  });
}

function renderHoikuStaffList() {
  var tb = document.getElementById('hstaff-list');
  if (!tb) return;
  var list = getHoikuStaffSorted();
  if (list.length === 0) {
    tb.innerHTML = '<tr><td colspan="4" class="placeholder-msg">保育士が登録されていません</td></tr>';
    return;
  }
  var html = '';
  for (var i=0; i<list.length; i++) {
    var s = list[i];
    html += '<tr><td style="text-align:left">'+esc(s.name)+'</td>'
         +  '<td style="text-align:left">'+esc(s.role||'')+'</td>'
         +  '<td><input type="number" class="hs-order" data-id="'+esc(s.id)+'" value="'+(s.order==null?'':s.order)+'"'
         +  ' style="width:60px" title="小さい順に並びます"></td>'
         +  '<td><button class="btn-sm hs-del" data-id="'+esc(s.id)+'">削除</button></td></tr>';
  }
  tb.innerHTML = html;
  var dels = tb.querySelectorAll('button.hs-del');
  for (var i=0; i<dels.length; i++) {
    dels[i].addEventListener('click', function() { deleteHoikuStaff(this.getAttribute('data-id')); });
  }
  var ords = tb.querySelectorAll('input.hs-order');
  for (var i=0; i<ords.length; i++) {
    ords[i].addEventListener('change', function() {
      var st = getHoikuStaffById(this.getAttribute('data-id'));
      if (!st) return;
      var v = this.value === '' ? null : parseInt(this.value, 10);
      st.order = (v === null || isNaN(v)) ? null : v;
      saveHoikuStaff();
      renderHoikuStaffList();
      renderHoikuShiftGrid();
      showToast('並び順を変更しました');
    });
  }
}

function submitHoikuStaff(e) {
  e.preventDefault();
  var nameEl = document.getElementById('hs-name');
  var roleEl = document.getElementById('hs-role');
  var name = (nameEl.value || '').trim();
  if (!name) { showToast('氏名を入力してください'); return; }
  for (var i=0; i<hoikuStaff.length; i++) {
    if (hoikuStaff[i].name === name) {
      if (!confirm('同じ氏名の保育士がすでに登録されています。追加しますか？')) return;
      break;
    }
  }
  hoikuStaff.push({
    id: 'hs' + Date.now() + Math.floor(Math.random()*1000),
    name: name,
    role: (roleEl.value || '').trim(),
    order: hoikuStaff.length + 1
  });
  saveHoikuStaff();
  nameEl.value = ''; roleEl.value = '';
  renderHoikuStaffList();
  renderHoikuShiftGrid();
  showToast(name + ' を追加しました');
}

function deleteHoikuStaff(id) {
  var st = getHoikuStaffById(id);
  if (!st) return;
  if (!confirm(st.name + ' を削除しますか？\n\nこの保育士の勤務もすべて消えます。')) return;
  var next = [];
  for (var i=0; i<hoikuStaff.length; i++) if (hoikuStaff[i].id !== id) next.push(hoikuStaff[i]);
  hoikuStaff = next;
  saveHoikuStaff();
  // 勤務も消す
  for (var ym in hoikuShifts) {
    if (hoikuShifts[ym] && hoikuShifts[ym][id]) {
      delete hoikuShifts[ym][id];
      var partial = {}; partial[ym] = {}; partial[ym][id] = null;
      apiMerge('hoiku_shifts', partial, 2);
    }
  }
  renderHoikuStaffList();
  renderHoikuShiftGrid();
  showToast(st.name + ' を削除しました');
}

// 勤務種の設定欄を描く
function renderHoikuShiftKinds() {
  var ta = document.getElementById('hsk-text');
  if (ta) {
    var src = (hoikuShiftKinds && hoikuShiftKinds.length) ? hoikuShiftKinds : DEFAULT_HOIKU_SHIFT_VALUES;
    ta.value = src.join('\n');
  }
  // 補足のある勤務種の凡例
  var lg = document.getElementById('hsk-legend');
  if (lg) {
    var rows = '';
    for (var k in HOIKU_SHIFT_NOTES) {
      rows += '<tr><td style="padding:2px 10px 2px 0;white-space:nowrap"><strong>'+esc(k)+'</strong></td>'
           +  '<td style="padding:2px 0">'+esc(HOIKU_SHIFT_NOTES[k])+'</td></tr>';
    }
    // 保存済みの勤務種に新しい休みの区分が無いときは、入れ直しを促す
    var saved = getHoikuShiftKinds(), has = {}, miss = [];
    for (var si=0; si<saved.length; si++) has[saved[si]] = true;
    for (var di=0; di<DEFAULT_HOIKU_SHIFT_VALUES.length; di++) {
      if (!has[DEFAULT_HOIKU_SHIFT_VALUES[di]]) miss.push(DEFAULT_HOIKU_SHIFT_VALUES[di]);
    }
    lg.innerHTML = '<strong>補足のある勤務種</strong><table style="margin-top:4px">'+rows+'</table>'
                 + '<p class="help-text" style="margin-top:6px;max-width:260px">'
                 + '休みは <strong>×</strong>（週休）・<strong>有</strong>（有休）・'
                 + '<strong>リフ休</strong>（リフレッシュ休暇）の3つに分けて入力します。</p>'
                 + (miss.length
                    ? '<p class="notice notice-warning" style="margin-top:6px;max-width:260px">'
                      + '標準の勤務種のうち <strong>'+esc(miss.join('、'))+'</strong> が入っていません。'
                      + '「標準の勤務種を入れる」→「勤務種を保存」で追加できます。</p>'
                    : '');
  }
  // 一括入力の選択肢も合わせる
  var bulk = document.getElementById('hss-bulk-value');
  if (bulk) {
    var cur = bulk.value;
    bulk.innerHTML = hoikuKindOptionsHtml(getHoikuShiftKinds(), '');
    bulk.value = cur;
    if (bulk.selectedIndex < 0) bulk.value = '';
  }
}

function saveHoikuShiftKindsFromText() {
  var ta = document.getElementById('hsk-text');
  var lines = (ta.value || '').split('\n');
  var seen = {}, out = [];
  for (var i=0; i<lines.length; i++) {
    var v = lines[i].trim();
    if (v && !seen[v]) { seen[v] = true; out.push(v); }
  }
  hoikuShiftKinds = out;
  saveHoikuShiftKinds();
  renderHoikuShiftKinds();
  renderHoikuShiftGrid();
  var el = document.getElementById('hsk-status');
  if (el) el.textContent = out.length + '種を保存しました（' + out.join('、') + '）';
  showToast('勤務種を保存しました');
}

function fillDefaultHoikuShiftKinds() {
  document.getElementById('hsk-text').value = DEFAULT_HOIKU_SHIFT_VALUES.join('\n');
  var el = document.getElementById('hsk-status');
  if (el) el.textContent = '標準の' + DEFAULT_HOIKU_SHIFT_VALUES.length
                         + '種を入れました。「勤務種を保存」を押してください';
}

// 入力候補（既定の候補＋すでに使われている値）
function renderHoikuShiftValues() {
  var dl = document.getElementById('hss-values');
  if (!dl) return;
  var seen = {}, vals = [];
  for (var i=0; i<DEFAULT_HOIKU_SHIFT_VALUES.length; i++) {
    var v = DEFAULT_HOIKU_SHIFT_VALUES[i];
    if (!seen[v]) { seen[v] = true; vals.push(v); }
  }
  for (var ym in hoikuShifts) {
    for (var sid in hoikuShifts[ym]) {
      for (var d in hoikuShifts[ym][sid]) {
        var v2 = hoikuShifts[ym][sid][d];
        if (v2 && !seen[v2]) { seen[v2] = true; vals.push(v2); }
      }
    }
  }
  var html = '';
  for (var i=0; i<vals.length; i++) html += '<option value="' + esc(vals[i]) + '">';
  dl.innerHTML = html;
}

function renderHoikuShiftGrid() {
  var wrap = document.getElementById('hss-grid');
  if (!wrap) return;
  var list = getHoikuShiftTargets();
  if (list.length === 0) {
    wrap.innerHTML = '<p class="placeholder-msg">保育園の職員がいません。'
                   + '上の「保育園の職員を選ぶ」で選ぶか、「保育士の登録」で追加してください。</p>';
    return;
  }
  var y = parseInt(document.getElementById('hss-year').value);
  var m = parseInt(document.getElementById('hss-month').value);
  var days = daysInMonth(y, m);
  var kinds = getHoikuShiftKinds();
  var html = '<table class="rpt-table" style="min-width:900px"><thead><tr>'
           + '<th style="min-width:70px">職員ID</th><th style="min-width:110px">氏名</th>';
  for (var d=1; d<=days; d++) {
    var dow = dayOfWeek(y, m, d);
    var bg = getHolidayName(y+'-'+pad(m)+'-'+pad(d)) ? 'background:#fff8e1;'
           : (dow===0 ? 'background:#fce4ec;' : (dow===6 ? 'background:#e8eaf6;' : ''));
    html += '<th style="'+bg+'">'+d+'<br><span style="font-size:0.7rem">'+WEEKDAYS[dow]+'</span></th>';
  }
  html += '</tr></thead><tbody>';
  for (var i=0; i<list.length; i++) {
    var s = list[i];
    html += '<tr><td style="font-size:0.78rem">'
         +  (s.fromMaster ? esc(s.id) : '<span style="color:#999">個別</span>') + '</td>'
         +  '<td style="text-align:left;white-space:nowrap">'+esc(s.name)
         +  (s.role ? '<br><span style="font-size:0.7rem;color:#888">'+esc(s.role)+'</span>' : '')
         +  '</td>';
    for (var d=1; d<=days; d++) {
      var v = getHoikuShift(s.id, y, m, d);
      html += '<td style="padding:1px"><select class="hss-cell" data-id="'+esc(s.id)+'" data-d="'+d+'">'
           +  hoikuKindOptionsHtml(kinds, v) + '</select></td>';
    }
    html += '</tr>';
  }
  html += '</tbody></table>';
  wrap.innerHTML = html;
  var cells = wrap.querySelectorAll('select.hss-cell');
  for (var i=0; i<cells.length; i++) {
    cells[i].addEventListener('change', onHoikuShiftCellChange);
  }
}

// 勤務種の選択肢。マスタに無い値（過去の入力）も選択肢に残す。
// 補足のある勤務種は「△=（夜勤 入り）」のように出すが、保存される値は勤務種そのもの。
function hoikuKindLabel(v) {
  return HOIKU_SHIFT_NOTES[v] ? (v + '（' + HOIKU_SHIFT_NOTES[v] + '）') : v;
}
function hoikuKindOptionsHtml(kinds, current) {
  var cur = current || '';
  var html = '<option value="">−</option>';
  var found = (cur === '');
  for (var i=0; i<kinds.length; i++) {
    if (kinds[i] === cur) found = true;
    html += '<option value="'+esc(kinds[i])+'"'+(kinds[i]===cur?' selected':'')+'>'
         +  esc(hoikuKindLabel(kinds[i]))+'</option>';
  }
  if (!found) html += '<option value="'+esc(cur)+'" selected>'+esc(cur)+'</option>';
  return html;
}

function onHoikuShiftCellChange() {
  var y = parseInt(document.getElementById('hss-year').value);
  var m = parseInt(document.getElementById('hss-month').value);
  var sid = this.getAttribute('data-id');
  var d = parseInt(this.getAttribute('data-d'), 10);
  var v = (this.value || '').trim();
  this.value = v;
  setHoikuShift(sid, y, m, d, v);
  saveHoikuShiftDay(sid, y, m, d, v);
  renderHoikuShiftValues();
  var st = getHoikuStaffById(sid);
  setHoikuShiftStatus((st ? st.name + ' の ' : '') + d + '日を「' + (v || '未設定') + '」にしました');
}

function setHoikuShiftStatus(msg, isError) {
  var el = document.getElementById('hss-status');
  if (!el) return;
  el.style.color = isError ? '#dc3545' : '';
  el.textContent = msg;
}

function hoikuShiftBulkWeekday() {
  var list = getHoikuShiftTargets();
  if (list.length === 0) { setHoikuShiftStatus('保育園の職員がいません', true); return; }
  var v = (document.getElementById('hss-bulk-value').value || '').trim();
  var y = parseInt(document.getElementById('hss-year').value);
  var m = parseInt(document.getElementById('hss-month').value);
  if (!confirm('全員の平日（土日祝を除く）を「' + (v || '未設定') + '」にします。よろしいですか？')) return;
  var days = daysInMonth(y, m), n = 0;
  for (var i=0; i<list.length; i++) {
    for (var d=1; d<=days; d++) {
      if (!isWorkday(y, m, d)) continue;
      setHoikuShift(list[i].id, y, m, d, v);
      if (i === 0) n++;
    }
    saveHoikuShiftMonth(list[i].id, y, m);
  }
  renderHoikuShiftValues();
  renderHoikuShiftGrid();
  setHoikuShiftStatus(list.length + '名の平日 ' + n + '日を「' + (v || '未設定') + '」にしました');
  showToast('平日に反映しました');
}

function hoikuShiftCopyPrev() {
  var list = getHoikuShiftTargets();
  if (list.length === 0) { setHoikuShiftStatus('保育園の職員がいません', true); return; }
  var y = parseInt(document.getElementById('hss-year').value);
  var m = parseInt(document.getElementById('hss-month').value);
  var py = m === 1 ? y - 1 : y, pm = m === 1 ? 12 : m - 1;
  var pym = py + '-' + pad(pm);
  if (!hoikuShifts[pym]) { setHoikuShiftStatus(py + '年' + pm + '月の勤務がありません', true); return; }
  if (!confirm(py + '年' + pm + '月の勤務を ' + y + '年' + m + '月にコピーします。\n現在の内容は上書きされます。')) return;
  var days = daysInMonth(y, m), n = 0;
  for (var i=0; i<list.length; i++) {
    var src = hoikuShifts[pym][list[i].id] || {};
    for (var d=1; d<=days; d++) {
      var v = src[String(d)] || '';
      setHoikuShift(list[i].id, y, m, d, v);
      if (v) n++;
    }
    saveHoikuShiftMonth(list[i].id, y, m);
  }
  renderHoikuShiftGrid();
  setHoikuShiftStatus(py + '年' + pm + '月から ' + n + '件コピーしました');
  showToast('前月からコピーしました');
}

function hoikuShiftClear() {
  var list = getHoikuShiftTargets();
  if (list.length === 0) return;
  var y = parseInt(document.getElementById('hss-year').value);
  var m = parseInt(document.getElementById('hss-month').value);
  if (!confirm(y + '年' + m + '月の勤務を全員分すべて消します。よろしいですか？')) return;
  var days = daysInMonth(y, m);
  for (var i=0; i<list.length; i++) {
    for (var d=1; d<=days; d++) setHoikuShift(list[i].id, y, m, d, '');
    saveHoikuShiftMonth(list[i].id, y, m);
  }
  renderHoikuShiftGrid();
  setHoikuShiftStatus(y + '年' + m + '月の勤務を消しました');
  showToast('当月の勤務を消しました');
}

// ==================== 保育園 管理者モード ====================
function getHoikuPassword() { return hoikuConfig.password || ''; }

function applyHoikuAdmin() {
  var els = document.querySelectorAll('.admin-only');
  for (var i=0; i<els.length; i++) els[i].style.display = hAdminMode ? '' : 'none';
  var btn = document.getElementById('hadmin-toggle');
  if (hAdminMode) { btn.textContent = '管理者モード解除'; btn.classList.add('active-admin'); }
  else { btn.textContent = '管理者'; btn.classList.remove('active-admin'); }
  // 管理者の編集権限を注文入力画面にすぐ反映する
  if (document.getElementById('order-child') && document.getElementById('order-child').value) {
    renderOrderGrid();
  } else {
    renderOrderLockNotice();
    setOrderControlsDisabled(isOrderInputBlocked());
  }
}

function toggleHoikuAdmin() {
  if (hAdminMode) {
    hAdminMode = false;
    applyHoikuAdmin();
    showTab('today');
    showToast('管理者モードを解除しました');
    return;
  }
  fetch(API_URL + '?key=hoiku_config&t=' + Date.now()).then(function(r) { return r.json(); })
    .then(function(hc) {
      hoikuConfig = hc || {};
      var pw = getHoikuPassword();
      if (pw) {
        var input = prompt('保育園 管理者パスワードを入力してください');
        if (input === null) return;
        if (input !== pw) { showToast('パスワードが正しくありません'); return; }
      }
      hAdminMode = true;
      applyHoikuAdmin();
      showToast('管理者モードに入りました');
    }).catch(function() { showToast('サーバーとの通信に失敗しました'); });
}

function renderHoikuPwStatus() {
  var el = document.getElementById('hpw-status');
  if (!el) return;
  if (getHoikuPassword()) {
    el.textContent = '※ 保育園専用のパスワードが設定されています。';
    el.style.color = '#28a745';
  } else {
    el.textContent = '※ パスワード未設定。誰でも管理者モードに入れます。';
    el.style.color = '#dc3545';
  }
}

function saveHoikuConfig(next, onDone) {
  fetch(API_URL + '?key=hoiku_config', {
    method: 'POST', headers: {'Content-Type': 'application/json'},
    body: JSON.stringify(next)
  }).then(function(r) { return r.json(); }).then(function(res) {
    if (!res || !res.ok) { onDone((res && res.error) || '不明なエラー'); return; }
    hoikuConfig = next; onDone(null);
  }).catch(function(e) { onDone('通信エラー: ' + e.message); });
}

// ==================== TAB NAVIGATION ====================
function showTab(name) {
  var tabs = document.querySelectorAll('.tab-content');
  var btns = document.querySelectorAll('.tab-btn');
  for (var i=0; i<tabs.length; i++) tabs[i].classList.remove('active');
  for (var i=0; i<btns.length; i++) btns[i].classList.remove('active');
  document.getElementById('tab-'+name).classList.add('active');
  var btn = document.querySelector('[data-tab="'+name+'"]');
  if (btn) btn.classList.add('active');
  if (name==='today') renderToday();
  if (name==='order') initOrderTab();
  if (name==='report') initReportTab();
  if (name==='history') renderHistory();
  if (name==='children') initChildrenTab();
  if (name==='master') initMasterTab();
  if (name==='hstaff') { initHoikuMemberTab(); initHoikuStaffTab(); }
  if (name==='hsettings') { renderHoikuPwStatus(); renderHoikuDeptSetting(); }
}

// ==================== TODAY TAB ====================
function fetchAggregateData(fn) {
  var get = function(key) {
    return fetch(API_URL + '?key=' + key + '&t=' + Date.now()).then(function(r) { return r.json(); });
  };
  Promise.all([get('hoiku_orders'), get('hoiku_confirmed'), get('prices'), get('shifts'),
               get('children'), get('shiftdefs'), get('hoiku_staff'), get('hoiku_shifts'),
               get('shift_depts'), get('hoiku_members'), get('staff'), get('hoiku_shiftkinds')])
    .then(function(res) {
      orders = res[0] || {};
      hoikuConfirmed = res[1] || {};
      prices = res[2] || {};
      shifts = res[3] || {};
      children = res[4] || [];
      shiftDefs = res[5] || [];
      hoikuStaff = res[6] || [];
      hoikuShifts = res[7] || {};
      shiftDepts = res[8] || {};
      hoikuMembers = res[9] || [];
      staffList = res[10] || staffList;
      hoikuShiftKinds = res[11] || [];
      fn();
    }).catch(function() { fn(); });
}
function renderToday() {
  fetchAggregateData(renderTodayInner);
}

function renderTodayInner() {
  var dateInput = document.getElementById('today-date');
  var ds = dateInput.value;
  if (!ds) { ds = fmtDate(new Date()); dateInput.value = ds; }
  var parts = ds.split('-');
  var y = parseInt(parts[0]), m = parseInt(parts[1]), d = parseInt(parts[2]);
  var notice = document.getElementById('today-holiday-notice');
  var hName = getHolidayName(ds);
  var dow = dayOfWeek(y,m,d);
  if (hName) { notice.textContent = ds+' は祝日（'+hName+'）です'; notice.style.display='block'; }
  else if (dow===0||dow===6) { notice.textContent = ds+' は'+WEEKDAYS[dow]+'曜日です'; notice.style.display='block'; }
  else { notice.style.display='none'; }

  var lists = {b:[],s1:[],l:[],s2:[],d:[]};
  var todayKids = sortChildrenByAge(children, y, m);
  for (var i=0; i<todayKids.length; i++) {
    var c = todayKids[i];
    var o = getCountedOrder(c.id, y, m, d);
    var s = getStaffById(c.staffId);
    var pName = s ? s.name : c.staffId;
    for (var k=0; k<MEAL_KEYS.length; k++) {
      var mk = MEAL_KEYS[k];
      if (o[mk]) lists[mk].push({childName:c.name, parentName:pName, type:o[mk]});
    }
  }
  for (var k=0; k<MEAL_KEYS.length; k++) {
    var mk = MEAL_KEYS[k];
    document.getElementById('mc-'+mk).textContent = lists[mk].length;
    var tb = document.getElementById('ml-'+mk);
    if (lists[mk].length === 0) {
      tb.innerHTML = '<tr><td colspan="3" style="text-align:center;color:#999">なし</td></tr>';
    } else {
      var html = '';
      for (var j=0; j<lists[mk].length; j++) {
        var item = lists[mk][j];
        html += '<tr><td>'+esc(item.childName)+'</td><td>'+esc(item.parentName)+'</td><td>'+typeLabel(item.type)+'</td></tr>';
      }
      tb.innerHTML = html;
    }
  }
}

// ==================== ORDER TAB ====================
function initOrderTab() {
  var now = new Date();
  var ySel = document.getElementById('order-year');
  var mSel = document.getElementById('order-month');
  if (ySel.options.length === 0) {
    for (var y=now.getFullYear()-1; y<=now.getFullYear()+2; y++) {
      var opt = document.createElement('option'); opt.value=y; opt.textContent=y; ySel.appendChild(opt);
    }
    for (var m=1; m<=12; m++) {
      var opt = document.createElement('option'); opt.value=m; opt.textContent=m; mSel.appendChild(opt);
    }
    var defM = now.getMonth()+2, defY = now.getFullYear();
    if (defM > 12) { defM=1; defY++; }
    ySel.value = defY; mSel.value = defM;
  }
  var g = function(k) { return fetch(API_URL + '?key=' + k + '&t=' + Date.now()).then(function(r) { return r.json(); }); };
  Promise.all([g('config'), g('shifts'), g('children'), g('shiftdefs')]).then(function(res) {
    config = res[0] || {};
    shifts = res[1] || {};
    children = res[2] || [];
    shiftDefs = res[3] || [];
  }).catch(function(){}).then(function() {
    renderOrderLockNotice();
    setOrderControlsDisabled(isOrderInputBlocked());
    populateOrderStaff();
  });
}

function populateOrderStaff() {
  var sel = document.getElementById('order-staff');
  var cur = sel.value;
  sel.innerHTML = '<option value="">-- 選択 --</option>';
  var list = getStaffWithChildren();
  for (var i=0; i<list.length; i++) {
    var o = document.createElement('option');
    o.value = list[i].id;
    o.textContent = list[i].id + ' ' + list[i].name;
    sel.appendChild(o);
  }
  sel.value = cur;
  populateOrderChild();
}

function populateOrderChild() {
  var staffId = document.getElementById('order-staff').value;
  var sel = document.getElementById('order-child');
  var cur = sel.value;
  sel.innerHTML = '<option value="">-- 選択 --</option>';
  if (staffId) {
    var list = getChildrenByStaff(staffId);
    for (var i=0; i<list.length; i++) {
      var o = document.createElement('option');
      o.value = list[i].id;
      o.textContent = list[i].name;
      sel.appendChild(o);
    }
  }
  sel.value = cur;
  renderOrderGrid();
}

function renderOrderGrid() {
  var wrap = document.getElementById('order-grid-wrap');
  var summary = document.getElementById('order-summary');
  var actions = document.getElementById('order-actions');
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId || !staffId) {
    wrap.innerHTML = '<p class="placeholder-msg">保護者と子供を選択してください</p>';
    summary.style.display = 'none';
    actions.style.display = 'none';
    return;
  }
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var cfm = getOrderStatus(childId, y, m);
  renderOrderLockNotice();
  setOrderControlsDisabled(isOrderInputBlocked());
  orderLocked = cfm || isOrderInputBlocked();
  orderDirty = false;
  var days = daysInMonth(y, m);
  var todayStr = fmtDate(new Date());
  var disabledCls = orderLocked ? ' disabled' : '';
  var html = '<table class="order-table"><thead><tr><th>日</th><th>曜</th><th>保護者の勤務</th>';
  for (var k=0; k<MEAL_KEYS.length; k++) html += '<th>'+MEAL_NAMES[MEAL_KEYS[k]]+'</th>';
  html += '<th>備考</th></tr></thead><tbody>';
  var totals = {b:0,s1:0,l:0,s2:0,d:0};
  for (var d=1; d<=days; d++) {
    var dow = dayOfWeek(y,m,d);
    var ds = y+'-'+pad(m)+'-'+pad(d);
    var hName = getHolidayName(ds);
    var cls = '';
    if (hName) cls='day-holiday'; else if (dow===0) cls='day-sun'; else if (dow===6) cls='day-sat';
    if (ds===todayStr) cls += ' day-today';
    var o = getOrder(childId, y, m, d);
    var sh = getShift(staffId, y, m, d);
    html += '<tr class="'+cls+'"><td>'+d+'</td><td>'+WEEKDAYS[dow]+'</td>';
    // 勤務区分はその場で手入力できる（勤務DBから取り込めない場合の入力口）
    // 「反映」は日ごとには置かず、表の最後に1つだけ置く
    var shSel = '<select class="shift-sel" data-d="'+d+'"'
              + (shiftEditAllowed() ? '' : ' disabled') + '>' + shiftOptionsHtml(sh) + '</select>';
    html += '<td style="font-size:0.75rem;white-space:nowrap">'+shSel+'</td>';
    for (var k=0; k<MEAL_KEYS.length; k++) {
      var mk = MEAL_KEYS[k];
      var v = o[mk] || '';
      if (v) totals[mk]++;
      var cellCls = 'meal-cell' + (v ? ' '+v : '') + disabledCls;
      html += '<td class="'+cellCls+'" data-d="'+d+'" data-m="'+mk+'">'+TYPE_LABELS[v]+'</td>';
    }
    html += '<td style="text-align:left;font-size:0.75rem;color:#999">'+(hName||'')+'</td></tr>';
  }
  // 表の最後に「勤務区分から一括反映」を1つだけ置く
  // 確定済みでも押せるようにしておく（押すと「修正ボタンを押してください」と案内する）
  html += '<tr class="order-apply-row"><td colspan="3" style="text-align:right">'
       +  '<button class="btn btn-outline" id="grid-apply-all">勤務区分から一括反映</button></td>'
       +  '<td colspan="'+(MEAL_KEYS.length+1)+'" style="text-align:left;font-size:0.75rem;color:#888">'
       +  'この月の勤務区分から食事をまとめて入れます</td></tr>';
  html += '</tbody></table>';
  wrap.innerHTML = html;
  summary.style.display = '';
  actions.style.display = '';
  for (var k=0; k<MEAL_KEYS.length; k++) {
    document.getElementById('os-'+MEAL_KEYS[k]).textContent = totals[MEAL_KEYS[k]];
  }
  updateOrderButtons();

  var cells = wrap.querySelectorAll('.meal-cell:not(.disabled)');
  for (var i=0; i<cells.length; i++) {
    cells[i].addEventListener('click', createCellClickHandler());
  }
  var applyAll = document.getElementById('grid-apply-all');
  if (applyAll) {
    applyAll.addEventListener('click', function(ev) { ev.preventDefault(); applyShiftToMonth(); });
  }
  var sels = wrap.querySelectorAll('select.shift-sel');
  for (var i=0; i<sels.length; i++) {
    sels[i].addEventListener('change', onOrderShiftChange);
  }
}

// 勤務区分の手入力が可能か。受付停止中でも管理者なら入力できる
function shiftEditAllowed() { return hAdminMode || !isOrderInputBlocked(); }

// 注文入力画面で勤務区分を変更したとき
function onOrderShiftChange() {
  var staffId = document.getElementById('order-staff').value;
  if (!staffId) return;
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var d = parseInt(this.getAttribute('data-d'), 10);
  var v = this.value;
  setShift(staffId, y, m, d, v);
  saveShiftDay(staffId, y, m, d, v);
  var sd = v ? getShiftDef(v) : null;
  // 勤務区分を入れたら、その日の食事も入れるか確認する
  if (sd && !orderLocked && confirm(d + '日を「' + sd.name + '」にしました。\nこの勤務区分の食事を注文に反映しますか？')) {
    applyShiftToDay(d);
    return;
  }
  renderOrderGrid();
  showToast(d + '日の勤務区分を「' + (v || '未設定') + '」にしました');
}

// 指定日の勤務区分から、必要な食事を自動で入れる
function applyShiftToDay(day) {
  if (!requireUnlocked()) return;
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId || !staffId) return;
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var sd = getShiftDef(getShift(staffId, y, m, day));
  if (!sd) { showToast('この日の勤務区分に対応する設定がありません'); return; }
  for (var k=0; k<MEAL_KEYS.length; k++) {
    var mk = MEAL_KEYS[k];
    setOrder(childId, y, m, day, mk, (sd.meals && sd.meals[mk]) ? 'normal' : '');
  }
  saveOrdersForChild(childId, y, m);
  orderDirty = true;
  renderOrderGrid();
  showToast(day + '日に「' + sd.name + '」の食事を反映しました');
}

// 月内すべての日に、勤務区分から食事を自動で入れる
function applyShiftToMonth() {
  if (!requireUnlocked()) return;
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId || !staffId) { showToast('保護者と子供を選択してください'); return; }
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var days = daysInMonth(y, m);
  var n = 0;
  for (var d=1; d<=days; d++) {
    var sd = getShiftDef(getShift(staffId, y, m, d));
    if (!sd) continue;
    for (var k=0; k<MEAL_KEYS.length; k++) {
      var mk = MEAL_KEYS[k];
      setOrder(childId, y, m, d, mk, (sd.meals && sd.meals[mk]) ? 'normal' : '');
    }
    n++;
  }
  if (n === 0) { showToast('勤務区分が取り込まれていないか、対応する設定がありません'); return; }
  saveOrdersForChild(childId, y, m);
  orderDirty = true;
  renderOrderGrid();
  showToast(n + '日分に勤務区分から食事を反映しました');
}

function createCellClickHandler() {
  return function() {
    var day = parseInt(this.getAttribute('data-d'));
    var meal = this.getAttribute('data-m');
    var cid = document.getElementById('order-child').value;
    var sid = document.getElementById('order-staff').value;
    var cy = parseInt(document.getElementById('order-year').value);
    var cm = parseInt(document.getElementById('order-month').value);
    if (isOrderInputBlocked()) { showToast('現在、注文の受付を停止しています'); return; }
    var cur = getOrder(cid, cy, cm, day)[meal] || '';
    var idx = TYPE_CYCLE.indexOf(cur);
    var next = TYPE_CYCLE[(idx + 1) % TYPE_CYCLE.length];
    setOrder(cid, cy, cm, day, meal, next);
    saveOrdersForChild(cid, cy, cm);
    this.textContent = TYPE_LABELS[next];
    this.className = 'meal-cell' + (next ? ' '+next : '');
    var detail = day+'日 '+MEAL_NAMES[meal]+' '+(next ? typeLabel(next) : '取消');
    addHistory(sid, cid, cy+'-'+pad(cm), '変更', detail);
    orderDirty = true;
    updateSummary(cy, cm, cid);
    updateOrderButtons();
  };
}

function updateSummary(y, m, childId) {
  var days = daysInMonth(y, m);
  var totals = {b:0,s1:0,l:0,s2:0,d:0};
  for (var d=1; d<=days; d++) {
    var o = getOrder(childId, y, m, d);
    for (var k=0; k<MEAL_KEYS.length; k++) { if (o[MEAL_KEYS[k]]) totals[MEAL_KEYS[k]]++; }
  }
  for (var k=0; k<MEAL_KEYS.length; k++) {
    document.getElementById('os-'+MEAL_KEYS[k]).textContent = totals[MEAL_KEYS[k]];
  }
}

function updateOrderButtons() {
  var childId = document.getElementById('order-child').value;
  if (!childId) return;
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var cfm = getOrderStatus(childId, y, m);
  var status = document.getElementById('order-status');
  var confirmBtn = document.getElementById('order-confirm');
  var editBtn = document.getElementById('order-edit');
  var unconfirmBtn = document.getElementById('order-unconfirm');
  if (cfm && !orderDirty) {
    status.textContent = '確定済み'; status.className = 'order-status confirmed';
    confirmBtn.style.display = 'none'; editBtn.style.display = '';
    editBtn.textContent = hAdminMode ? '修正（管理者）' : '修正';
  } else if (orderDirty) {
    status.textContent = '未保存の変更があります'; status.className = 'order-status unsaved';
    confirmBtn.style.display = ''; confirmBtn.textContent = '確定'; editBtn.style.display = 'none';
  } else {
    status.textContent = '未確定'; status.className = 'order-status editing';
    confirmBtn.style.display = ''; confirmBtn.textContent = '確定'; editBtn.style.display = 'none';
  }
  // 確定解除は管理者のみ、確定済みのときだけ
  if (unconfirmBtn) unconfirmBtn.style.display = (hAdminMode && cfm) ? '' : 'none';
}

// 管理者が確定を取り消す（保護者がもう一度入力し直せるようにする）
function unconfirmOrder() {
  if (!hAdminMode) { showToast('管理者モードで操作してください'); return; }
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId) return;
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var c = getChildById(childId);
  if (!confirm('【確定解除】' + (c ? c.name : childId) + ' の ' + y + '年' + m + '月の確定を取り消しますか？\n\n'
             + '保護者が再度入力・確定できる状態に戻ります。注文の内容は消えません。')) return;
  setOrderConfirmed(childId, y, m, false);
  addHistory(staffId, childId, y+'-'+pad(m), '確定解除', '管理者');
  orderLocked = false; orderDirty = false;
  renderOrderGrid();
  showToast('確定を解除しました');
}

function getSummaryText(childId, y, m) {
  var days = daysInMonth(y, m);
  var t = {b:0,s1:0,l:0,s2:0,d:0};
  for (var d=1; d<=days; d++) {
    var o = getOrder(childId, y, m, d);
    for (var k=0; k<MEAL_KEYS.length; k++) { if (o[MEAL_KEYS[k]]) t[MEAL_KEYS[k]]++; }
  }
  return '朝'+t.b+' 10おや'+t.s1+' 昼'+t.l+' 15おや'+t.s2+' 夕'+t.d;
}

function confirmOrder() {
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId) return;
  if (isOrderInputBlocked()) { showToast('現在、注文の受付を停止しています'); return; }
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var c = getChildById(childId);
  var ps = getStaffById(staffId);
  var msg = '【確定の確認】この子供の注文で間違いありませんか？\n\n'
    + '　子供　： ' + (c ? c.name : childId) + '\n'
    + '　保護者： ' + (ps ? ps.id + '　' + ps.name : staffId) + '\n'
    + '　対象月： ' + y + '年' + m + '月\n'
    + '　内容　： ' + getSummaryText(childId, y, m) + '\n';
  if (!confirm(msg)) return;
  var was = getOrderStatus(childId, y, m);
  saveOrdersForChild(childId, y, m);
  setOrderConfirmed(childId, y, m, true);
  addHistory(staffId, childId, y+'-'+pad(m), was?'修正確定':'確定', getSummaryText(childId,y,m));
  orderLocked = true; orderDirty = false;
  setCellsDisabled(true);
  updateOrderButtons();
  showToast(y+'年'+m+'月の注文を確定しました');
}

function editOrder() {
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId) return;
  if (isOrderInputBlocked()) { showToast('現在、注文の受付を停止しています'); return; }
  // 保育園の管理者はパスワードなしで編集できる
  var savedPw = getEditPassword();
  if (savedPw && !hAdminMode) {
    var input = prompt('編集パスワードを入力してください');
    if (input === null) return;
    if (input !== savedPw) { showToast('パスワードが正しくありません'); return; }
  }
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  addHistory(staffId, childId, y+'-'+pad(m), '修正開始', hAdminMode ? '管理者' : '');
  orderLocked = false; orderDirty = false;
  setCellsDisabled(false);
  var status = document.getElementById('order-status');
  status.textContent = '修正中'; status.className = 'order-status editing';
  document.getElementById('order-confirm').style.display = '';
  document.getElementById('order-confirm').textContent = '確定';
  document.getElementById('order-edit').style.display = 'none';
  showToast('修正モードに切り替えました');
}

function setCellsDisabled(disabled) {
  var cells = document.querySelectorAll('#order-grid-wrap .meal-cell');
  for (var i=0; i<cells.length; i++) {
    if (disabled) cells[i].classList.add('disabled');
    else cells[i].classList.remove('disabled');
  }
  if (!disabled) {
    var activeCells = document.querySelectorAll('#order-grid-wrap .meal-cell:not(.disabled)');
    for (var i=0; i<activeCells.length; i++) {
      activeCells[i].addEventListener('click', createCellClickHandler());
    }
  }
}

// ==================== ORDER LOCK (受付停止) ====================
var DEFAULT_LOCK_MSG = '現在、注文の受付を停止しています。変更が必要な場合は栄養科までご連絡ください。';
function isLockOn() { return !!(config.lock && config.lock.on); }
// 保育園の管理者は受付停止中でも注文を編集できる
function isOrderInputBlocked() {
  if (hAdminMode) return false;
  return isLockOn();
}
function getLockMessage() {
  return (config.lock && config.lock.msg) ? config.lock.msg : DEFAULT_LOCK_MSG;
}
function renderOrderLockNotice() {
  var el = document.getElementById('order-lock-notice');
  if (!el) return;
  if (isLockOn() && !hAdminMode) {
    el.textContent = '【受付停止中】' + getLockMessage();
    el.style.display = 'block';
  } else if (isLockOn() && hAdminMode) {
    el.textContent = '【受付停止中】ただし管理者モードのため、この画面から注文を編集できます。';
    el.style.display = 'block';
  } else if (hAdminMode) {
    el.textContent = '【管理者モード】確定済みの注文もパスワードなしで編集できます。変更は入力履歴に「管理者」と記録されます。';
    el.style.display = 'block';
  } else {
    el.style.display = 'none';
  }
}
function setOrderControlsDisabled(disabled) {
  var ids = ['bulk-lunch-swap','bulk-copy-prev','bulk-clear','order-confirm','order-edit'];
  for (var i=0; i<ids.length; i++) {
    var el = document.getElementById(ids[i]);
    if (el) el.disabled = disabled;
  }
}

function requireUnlocked() {
  if (isOrderInputBlocked()) { showToast('現在、注文の受付を停止しています'); return false; }
  if (orderLocked) { showToast('修正ボタンを押してから操作してください'); return false; }
  return true;
}

// 昼食の食種を一括で入れ替える（普通食⇔きざみ食）。
// 注文の入っていない日はそのまま（空欄のまま）にする。
function bulkSwapLunchType() {
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId) { showToast('子供を選択してください'); return; }
  if (!requireUnlocked()) return;
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var days = daysInMonth(y, m);
  var toKizami = 0, toNormal = 0;
  for (var d=1; d<=days; d++) {
    var cur = getOrder(childId, y, m, d).l || '';
    if (cur === 'normal')      { setOrder(childId, y, m, d, 'l', 'kizami'); toKizami++; }
    else if (cur === 'kizami') { setOrder(childId, y, m, d, 'l', 'normal'); toNormal++; }
  }
  if (toKizami === 0 && toNormal === 0) { showToast('昼食の注文がありません'); return; }
  saveOrdersForChild(childId, y, m);
  var detail = '昼食の食種を入替（普通→きざみ ' + toKizami + '日 / きざみ→普通 ' + toNormal + '日）';
  addHistory(staffId, childId, y+'-'+pad(m), '一括操作', detail);
  orderDirty = true;
  renderOrderGridKeepUnlocked();
  showToast('昼食を入れ替えました（普通→きざみ ' + toKizami + '日 / きざみ→普通 ' + toNormal + '日）');
}

function bulkCopyPrev() {
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId) { showToast('子供を選択してください'); return; }
  if (!requireUnlocked()) return;
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var py = m===1 ? y-1 : y; var pm = m===1 ? 12 : m-1;
  var prevKey = py+'-'+pad(pm);
  if (!orders[prevKey] || !orders[prevKey][childId]) { showToast('前月のデータがありません'); return; }
  var days = daysInMonth(y, m);
  for (var d=1; d<=days; d++) {
    var prev = getOrder(childId, py, pm, d);
    var key = y+'-'+pad(m);
    if (!orders[key]) orders[key] = {};
    if (!orders[key][childId]) orders[key][childId] = {};
    orders[key][childId][d] = {b:prev.b, s1:prev.s1, l:prev.l, s2:prev.s2, d:prev.d};
  }
  saveOrdersForChild(childId, y, m);
  addHistory(staffId, childId, y+'-'+pad(m), '前月コピー', py+'年'+pm+'月からコピー');
  orderDirty = true;
  renderOrderGridKeepUnlocked();
  showToast('前月のデータをコピーしました');
}

function bulkClear() {
  var childId = document.getElementById('order-child').value;
  var staffId = document.getElementById('order-staff').value;
  if (!childId) { showToast('子供を選択してください'); return; }
  if (!requireUnlocked()) return;
  if (!confirm('この月の注文を全てクリアしますか？')) return;
  var y = parseInt(document.getElementById('order-year').value);
  var m = parseInt(document.getElementById('order-month').value);
  var key = y+'-'+pad(m);
  if (orders[key] && orders[key][childId]) delete orders[key][childId];
  saveOrdersForChild(childId, y, m);
  setOrderConfirmed(childId, y, m, false);
  addHistory(staffId, childId, y+'-'+pad(m), 'クリア', '全注文を削除');
  orderDirty = false; orderLocked = false;
  renderOrderGridKeepUnlocked();
  showToast('クリアしました');
}

function renderOrderGridKeepUnlocked() {
  var saveLocked = orderLocked; var saveDirty = orderDirty;
  renderOrderGrid();
  orderLocked = saveLocked; orderDirty = saveDirty;
  setCellsDisabled(orderLocked);
  updateOrderButtons();
}

// ==================== REPORT TAB ====================
function initReportTab() {
  var now = new Date();
  var ySel = document.getElementById('rpt-year');
  var mSel = document.getElementById('rpt-month');
  if (ySel.options.length === 0) {
    for (var y=now.getFullYear()-1; y<=now.getFullYear()+2; y++) {
      var opt = document.createElement('option'); opt.value=y; opt.textContent=y; ySel.appendChild(opt);
    }
    for (var m=1; m<=12; m++) {
      var opt = document.createElement('option'); opt.value=m; opt.textContent=m; mSel.appendChild(opt);
    }
    ySel.value = now.getFullYear(); mSel.value = now.getMonth()+1;
  }
}




// ==================== 子供管理タブ ====================
function initChildrenTab() {
  var get = function(k) { return fetch(API_URL + '?key=' + k + '&t=' + Date.now()).then(function(r){return r.json();}); };
  Promise.all([get('children'), get('staff')]).then(function(res) {
    children = res[0] || [];
    staffList = res[1] || [];
  }).catch(function(){}).then(function() {
    populateChildStaff();
    renderChildList();
  });
}

function populateChildStaff() {
  var search = (document.getElementById('child-staff-search').value || '').toLowerCase();
  var sel = document.getElementById('child-staff');
  var cur = sel.value;
  sel.innerHTML = '<option value="">-- 選択 --</option>';
  var sorted = staffList.slice().sort(function(a,b) {
    if (a.dept < b.dept) return -1; if (a.dept > b.dept) return 1;
    if (a.id < b.id) return -1; if (a.id > b.id) return 1; return 0;
  });
  for (var i=0; i<sorted.length; i++) {
    var st = sorted[i];
    if (search && st.id.toLowerCase().indexOf(search)===-1 &&
        st.name.toLowerCase().indexOf(search)===-1 &&
        (st.dept||'').toLowerCase().indexOf(search)===-1) continue;
    var o = document.createElement('option');
    o.value = st.id;
    o.textContent = st.id + ' ' + st.name + '（' + (st.dept||'') + '）';
    sel.appendChild(o);
  }
  sel.value = cur;
}

function renderChildList() {
  var tb = document.getElementById('child-list');
  if (!tb) return;
  // 月齢の大きい順（年長が上）。他の画面・Excelと並びを揃える
  var sorted = sortChildrenByAgeNow(children);
  var html = '';
  for (var i=0; i<sorted.length; i++) {
    var c = sorted[i];
    var st = getStaffById(c.staffId);
    var now = new Date();
    var ageTxt = childAgeText(c, now.getFullYear(), now.getMonth()+1);
    html += '<tr><td>'+esc(c.name)+'</td>';
    html += '<td><input type="date" class="child-birth" data-id="'+esc(c.id)+'"'
         +  ' value="'+esc(c.birth||'')+'" style="font-size:0.8rem"></td>';
    html += '<td style="white-space:nowrap">'
         +  (ageTxt ? esc(ageTxt) : '<span style="color:#dc3545;font-size:0.78rem">生年月日なし</span>')
         +  '</td>';
    html += '<td>'+esc(st ? st.name+'('+c.staffId+')' : c.staffId)+'</td>';
    html += '<td><select class="child-cat" data-id="'+esc(c.id)+'">';
    for (var k=0; k<CHILD_CATEGORIES.length; k++) {
      var cat = CHILD_CATEGORIES[k];
      html += '<option value="'+cat.key+'"'+(childCategory(c)===cat.key?' selected':'')+'>'+cat.label+'</option>';
    }
    html += '</select></td>';
    html += '<td><button class="btn-del" data-del="'+esc(c.id)+'">削除</button></td></tr>';
  }
  if (!html) html = '<tr><td colspan="6" style="text-align:center;color:#999">子供の登録なし</td></tr>';
  tb.innerHTML = html;
  var births = tb.querySelectorAll('input.child-birth');
  for (var i=0; i<births.length; i++) {
    births[i].addEventListener('change', function() {
      var cid = this.getAttribute('data-id'), v = this.value;
      for (var j=0; j<children.length; j++) if (children[j].id === cid) children[j].birth = v;
      apiSave('children', children);
      renderChildList();
      showToast(v ? '生年月日を ' + v + ' にしました' : '生年月日を消しました');
    });
  }
  var sels = tb.querySelectorAll('select.child-cat');
  for (var i=0; i<sels.length; i++) {
    sels[i].addEventListener('change', function() {
      var cid = this.getAttribute('data-id');
      for (var j=0; j<children.length; j++) if (children[j].id === cid) children[j].category = this.value;
      apiSave('children', children);
      showToast('区分を変更しました');
    });
  }
  var dels = tb.querySelectorAll('button[data-del]');
  for (var i=0; i<dels.length; i++) {
    dels[i].addEventListener('click', function() { deleteChild(this.getAttribute('data-del')); });
  }
}

function submitChild(e) {
  e.preventDefault();
  var staffId = document.getElementById('child-staff').value;
  if (!staffId) { showToast('保護者を選択してください'); return; }
  var name = document.getElementById('cf-name').value.trim();
  if (!name) return;
  children.push({
    id: 'C' + Date.now(),
    staffId: staffId,
    name: name,
    birth: (document.getElementById('cf-birth').value || '').trim(),
    category: document.getElementById('cf-category').value || 'zaien'
  });
  apiSave('children', children);
  document.getElementById('cf-name').value = '';
  document.getElementById('cf-birth').value = '';
  renderChildList();
  showToast(name + 'を登録しました');
}

function deleteChild(childId) {
  var c = getChildById(childId);
  if (!c) return;
  if (!confirm(c.name + 'を削除しますか？\n（この子供の注文データは残りますが一覧に出なくなります）')) return;
  children = children.filter(function(x){ return x.id !== childId; });
  apiSave('children', children);
  renderChildList();
  showToast('削除しました');
}

// ==================== 料金・勤務区分タブ ====================
function initMasterTab() {
  var ySel = document.getElementById('shift-year');
  var mSel = document.getElementById('shift-month');
  if (ySel && ySel.options.length === 0) {
    var now = new Date();
    for (var y=now.getFullYear()-1; y<=now.getFullYear()+2; y++) {
      var o = document.createElement('option'); o.value=y; o.textContent=y; ySel.appendChild(o);
    }
    for (var m=1; m<=12; m++) {
      var o2 = document.createElement('option'); o2.value=m; o2.textContent=m; mSel.appendChild(o2);
    }
    ySel.value = now.getFullYear(); mSel.value = now.getMonth()+1;
  }
  var get = function(k) { return fetch(API_URL + '?key=' + k + '&t=' + Date.now()).then(function(r){return r.json();}); };
  Promise.all([get('prices'), get('shifts'), get('shiftdefs')]).then(function(res) {
    prices = res[0] || {};
    shifts = res[1] || {};
    shiftDefs = res[2] || [];
  }).catch(function(){}).then(function() {
    renderPriceTable();
    renderShiftDefTable();
    initManualShift();
    renderShiftPreview();
  });
}

// ==================== 勤務区分の手入力（月間） ====================
function initManualShift() {
  var ySel = document.getElementById('msh-year');
  var mSel = document.getElementById('msh-month');
  if (!ySel) return;
  if (ySel.options.length === 0) {
    var now = new Date();
    for (var y=now.getFullYear()-1; y<=now.getFullYear()+2; y++) {
      var o = document.createElement('option'); o.value=y; o.textContent=y; ySel.appendChild(o);
    }
    for (var m=1; m<=12; m++) {
      var o2 = document.createElement('option'); o2.value=m; o2.textContent=m; mSel.appendChild(o2);
    }
    // 注文入力と同じく翌月を初期値にする
    var defM = now.getMonth()+2, defY = now.getFullYear();
    if (defM > 12) { defM = 1; defY++; }
    ySel.value = defY; mSel.value = defM;
  }
  populateManualShiftStaff();
  renderManualShiftBulkValues();
  renderManualShiftGrid();
}

function populateManualShiftStaff() {
  var sel = document.getElementById('msh-staff');
  if (!sel) return;
  var search = (document.getElementById('msh-staff-search').value || '').toLowerCase();
  var cur = sel.value;
  sel.innerHTML = '<option value="">-- 選択 --</option>';
  // 子供が登録されている保護者を先に、続けてその他の職員を並べる
  var withChild = {};
  for (var i=0; i<children.length; i++) withChild[children[i].staffId] = true;
  var sorted = staffList.slice().sort(function(a,b) {
    var aw = withChild[a.id] ? 0 : 1, bw = withChild[b.id] ? 0 : 1;
    if (aw !== bw) return aw - bw;
    if (a.dept < b.dept) return -1; if (a.dept > b.dept) return 1;
    if (a.id < b.id) return -1; if (a.id > b.id) return 1; return 0;
  });
  for (var i=0; i<sorted.length; i++) {
    var st = sorted[i];
    if (search && st.id.toLowerCase().indexOf(search)===-1 &&
        st.name.toLowerCase().indexOf(search)===-1 &&
        (st.dept||'').toLowerCase().indexOf(search)===-1) continue;
    var o = document.createElement('option');
    o.value = st.id;
    o.textContent = (withChild[st.id] ? '★ ' : '') + st.id + ' ' + st.name + '（' + (st.dept||'') + '）';
    sel.appendChild(o);
  }
  sel.value = cur;
}

function renderManualShiftBulkValues() {
  var sel = document.getElementById('msh-bulk-value');
  if (!sel) return;
  var cur = sel.value;
  sel.innerHTML = shiftOptionsHtml('');
  sel.value = cur;
}

function renderManualShiftGrid() {
  var wrap = document.getElementById('msh-grid');
  if (!wrap) return;
  var staffId = document.getElementById('msh-staff').value;
  if (!staffId) {
    wrap.innerHTML = '<p class="placeholder-msg">保護者を選択してください</p>';
    return;
  }
  if (shiftDefs.length === 0) {
    wrap.innerHTML = '<p class="placeholder-msg">先に上の「勤務区分マスタ」に勤務区分を登録してください'
                   + '（「標準の7区分を入れる」で作れます）。</p>';
    return;
  }
  var y = parseInt(document.getElementById('msh-year').value);
  var m = parseInt(document.getElementById('msh-month').value);
  var days = daysInMonth(y, m);
  var html = '<table class="data-table" style="min-width:560px"><thead><tr>'
           + '<th>日</th><th>曜</th><th>勤務区分</th><th>この勤務で出る食事</th></tr></thead><tbody>';
  for (var d=1; d<=days; d++) {
    var dow = dayOfWeek(y, m, d);
    var ds = y+'-'+pad(m)+'-'+pad(d);
    var hName = getHolidayName(ds);
    var cls = '';
    if (hName) cls='day-holiday'; else if (dow===0) cls='day-sun'; else if (dow===6) cls='day-sat';
    var cur = getShift(staffId, y, m, d);
    var sd = cur ? getShiftDef(cur) : null;
    var meals = [];
    if (sd) {
      for (var k=0; k<MEAL_KEYS.length; k++) {
        if (sd.meals && sd.meals[MEAL_KEYS[k]]) meals.push(MEAL_NAMES[MEAL_KEYS[k]]);
      }
    }
    var note = sd ? (meals.length ? meals.join('・') : 'なし')
                  : (cur ? '<span style="color:#dc3545">勤務区分マスタに未登録</span>' : '');
    html += '<tr class="'+cls+'"><td>'+d+'</td><td>'+WEEKDAYS[dow]+(hName?'<br><span style="font-size:0.7rem;color:#999">'+esc(hName)+'</span>':'')+'</td>'
          + '<td><select class="msh-sel" data-d="'+d+'">'+shiftOptionsHtml(cur)+'</select></td>'
          + '<td style="text-align:left;font-size:0.8rem;color:#666">'+note+'</td></tr>';
  }
  html += '</tbody></table>';
  wrap.innerHTML = html;
  var sels = wrap.querySelectorAll('select.msh-sel');
  for (var i=0; i<sels.length; i++) {
    sels[i].addEventListener('change', function() {
      var sid = document.getElementById('msh-staff').value;
      var yy = parseInt(document.getElementById('msh-year').value);
      var mm = parseInt(document.getElementById('msh-month').value);
      var dd = parseInt(this.getAttribute('data-d'), 10);
      setShift(sid, yy, mm, dd, this.value);
      saveShiftDay(sid, yy, mm, dd, this.value);
      renderManualShiftGrid();
      setManualShiftStatus(dd + '日を「' + (this.value || '未設定') + '」にしました');
    });
  }
}

function setManualShiftStatus(msg, isError) {
  var el = document.getElementById('msh-status');
  if (!el) return;
  el.style.color = isError ? '#dc3545' : '';
  el.textContent = msg;
}

function manualShiftContext() {
  var staffId = document.getElementById('msh-staff').value;
  if (!staffId) { setManualShiftStatus('保護者を選択してください', true); return null; }
  return {
    staffId: staffId,
    y: parseInt(document.getElementById('msh-year').value),
    m: parseInt(document.getElementById('msh-month').value)
  };
}

// 平日（土日祝を除く）にまとめて同じ勤務区分を入れる
function manualShiftBulkWeekday() {
  var c = manualShiftContext();
  if (!c) return;
  var v = document.getElementById('msh-bulk-value').value;
  var days = daysInMonth(c.y, c.m);
  var n = 0;
  for (var d=1; d<=days; d++) {
    if (!isWorkday(c.y, c.m, d)) continue;
    setShift(c.staffId, c.y, c.m, d, v);
    n++;
  }
  saveShiftStaffMonth(c.staffId, c.y, c.m);
  renderManualShiftGrid();
  setManualShiftStatus('平日 ' + n + '日を「' + (v || '未設定') + '」にしました');
  showToast('平日 ' + n + '日に反映しました');
}

function manualShiftCopyPrev() {
  var c = manualShiftContext();
  if (!c) return;
  var py = c.m === 1 ? c.y - 1 : c.y;
  var pm = c.m === 1 ? 12 : c.m - 1;
  var pym = py + '-' + pad(pm);
  var src = (shifts[pym] && shifts[pym][c.staffId]) ? shifts[pym][c.staffId] : null;
  if (!src) { setManualShiftStatus(py + '年' + pm + '月の勤務区分がありません', true); return; }
  if (!confirm(py + '年' + pm + '月の勤務区分を ' + c.y + '年' + c.m + '月にコピーします。\n現在の内容は上書きされます。')) return;
  var days = daysInMonth(c.y, c.m);
  var n = 0;
  for (var d=1; d<=days; d++) {
    var v = src[String(d)] || '';
    setShift(c.staffId, c.y, c.m, d, v);
    if (v) n++;
  }
  saveShiftStaffMonth(c.staffId, c.y, c.m);
  renderManualShiftGrid();
  setManualShiftStatus(py + '年' + pm + '月から ' + n + '日分をコピーしました');
  showToast('前月からコピーしました');
}

function manualShiftClear() {
  var c = manualShiftContext();
  if (!c) return;
  var st = getStaffById(c.staffId);
  if (!confirm((st ? st.name : c.staffId) + ' の ' + c.y + '年' + c.m + '月の勤務区分をすべて消します。よろしいですか？')) return;
  var days = daysInMonth(c.y, c.m);
  for (var d=1; d<=days; d++) setShift(c.staffId, c.y, c.m, d, '');
  saveShiftStaffMonth(c.staffId, c.y, c.m);
  renderManualShiftGrid();
  setManualShiftStatus(c.y + '年' + c.m + '月の勤務区分を消しました');
  showToast('当月の勤務区分を消しました');
}

function renderPriceTable() {
  var tb = document.getElementById('price-table');
  if (!tb) return;
  var html = '';
  for (var i=0; i<CHILD_CATEGORIES.length; i++) {
    var cat = CHILD_CATEGORIES[i];
    html += '<tr><td>'+cat.label+'</td>';
    for (var k=0; k<MEAL_KEYS.length; k++) {
      html += '<td><input type="number" min="0" step="10" style="width:90px" class="price-input" ' +
              'data-cat="'+cat.key+'" data-meal="'+MEAL_KEYS[k]+'" value="'+getMealPrice(cat.key, MEAL_KEYS[k])+'"></td>';
    }
    html += '<td style="background:#f1f8e9"><input type="number" min="0" step="100" style="width:90px" class="price-input" ' +
            'data-cat="'+cat.key+'" data-meal="'+CARE_KEY+'" value="'+getCarePrice(cat.key)+'"></td>';
    html += '</tr>';
  }
  tb.innerHTML = html;
}

function fillDefaultPrices() {
  // 在園児は月額保育料に含まれるため0円。
  // 一時預かり・学童は 朝150/昼200/夕200 ＋ 保育料1日1000円
  var std = {b:150, s1:0, l:200, s2:0, d:200};
  std[CARE_KEY] = 1000;
  var inputs = document.querySelectorAll('#price-table input.price-input');
  for (var i=0; i<inputs.length; i++) {
    var cat = inputs[i].getAttribute('data-cat');
    var mk  = inputs[i].getAttribute('data-meal');
    inputs[i].value = (cat === 'zaien') ? 0 : std[mk];
  }
  showToast('標準料金を入力しました。「料金を保存」を押してください');
}

function savePrices() {
  var next = {};
  for (var i=0; i<CHILD_CATEGORIES.length; i++) next[CHILD_CATEGORIES[i].key] = {};
  var inputs = document.querySelectorAll('#price-table input.price-input');
  for (var i=0; i<inputs.length; i++) {
    var v = parseInt(inputs[i].value, 10);
    next[inputs[i].getAttribute('data-cat')][inputs[i].getAttribute('data-meal')] = (isNaN(v)||v<0) ? 0 : v;
  }
  var statusEl = document.getElementById('price-status');
  statusEl.textContent = '保存中...';
  fetch(API_URL + '?key=prices', {
    method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(next)
  }).then(function(r){return r.json();}).then(function(res) {
    if (!res || !res.ok) { statusEl.textContent = '保存に失敗しました'; alert('料金の保存に失敗しました: ' + ((res&&res.error)||'不明なエラー')); return; }
    prices = next;
    statusEl.textContent = '保存しました（' + new Date().toLocaleTimeString('ja-JP') + '）';
    showToast('食事料金を保存しました');
  }).catch(function(e) { statusEl.textContent = '保存に失敗しました'; alert('料金の保存に失敗しました: ' + e.message); });
}

function renderShiftDefTable() {
  var tb = document.getElementById('shiftdef-table');
  if (!tb) return;
  var html = '';
  for (var i=0; i<shiftDefs.length; i++) {
    var sd = shiftDefs[i];
    html += '<tr><td>'+esc(sd.name)+'</td>';
    html += '<td><input type="text" class="sd-code" data-i="'+i+'" style="width:110px" value="'+esc(sd.code||'')+'" placeholder="任意"></td>';
    for (var k=0; k<MEAL_KEYS.length; k++) {
      var mk = MEAL_KEYS[k];
      var on = sd.meals && sd.meals[mk];
      html += '<td style="text-align:center"><input type="checkbox" class="sd-chk" data-i="'+i+'" data-meal="'+mk+'"'+(on?' checked':'')+'></td>';
    }
    html += '<td><button class="btn-del" data-sd-del="'+i+'">削除</button></td></tr>';
  }
  if (!html) html = '<tr><td colspan="8" style="text-align:center;color:#999">勤務区分が未登録です。「標準の7区分を入れる」を押してください。</td></tr>';
  tb.innerHTML = html;
  var dels = tb.querySelectorAll('button[data-sd-del]');
  for (var i=0; i<dels.length; i++) {
    dels[i].addEventListener('click', function() {
      var idx = parseInt(this.getAttribute('data-sd-del'), 10);
      if (!confirm(shiftDefs[idx].name + ' を削除しますか？')) return;
      shiftDefs.splice(idx, 1);
      renderShiftDefTable();
      showToast('削除しました。「勤務区分を保存」を押してください');
    });
  }
}

function collectShiftDefs() {
  var codes = document.querySelectorAll('#shiftdef-table input.sd-code');
  for (var i=0; i<codes.length; i++) {
    var idx = parseInt(codes[i].getAttribute('data-i'), 10);
    shiftDefs[idx].code = codes[i].value.trim();
  }
  var chks = document.querySelectorAll('#shiftdef-table input.sd-chk');
  for (var i=0; i<chks.length; i++) {
    var idx = parseInt(chks[i].getAttribute('data-i'), 10);
    var mk = chks[i].getAttribute('data-meal');
    if (!shiftDefs[idx].meals) shiftDefs[idx].meals = {};
    shiftDefs[idx].meals[mk] = chks[i].checked;
  }
  return shiftDefs;
}

function saveShiftDefs() {
  var next = collectShiftDefs();
  var statusEl = document.getElementById('shiftdef-status');
  statusEl.textContent = '保存中...';
  fetch(API_URL + '?key=shiftdefs', {
    method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(next)
  }).then(function(r){return r.json();}).then(function(res) {
    if (!res || !res.ok) { statusEl.textContent = '保存に失敗しました'; alert('勤務区分の保存に失敗しました: ' + ((res&&res.error)||'不明なエラー')); return; }
    shiftDefs = next;
    statusEl.textContent = '保存しました（' + new Date().toLocaleTimeString('ja-JP') + '）';
    renderManualShiftBulkValues();
    renderManualShiftGrid();
    showToast('勤務区分を保存しました');
  }).catch(function(e) { statusEl.textContent = '保存に失敗しました'; alert('勤務区分の保存に失敗しました: ' + e.message); });
}

function addShiftDef(e) {
  e.preventDefault();
  var nameEl = document.getElementById('sd-name');
  var name = nameEl.value.trim();
  if (!name) return;
  if (getShiftDef(name)) { showToast('同じ名前の勤務区分が既にあります'); return; }
  collectShiftDefs();
  var codeEl = document.getElementById('sd-code');
  shiftDefs.push({name: name, code: (codeEl ? codeEl.value.trim() : ''),
                  meals: {b:false,s1:false,l:false,s2:false,d:false}});
  nameEl.value = '';
  if (codeEl) codeEl.value = '';
  renderShiftDefTable();
  showToast(name + ' を追加しました。食事にチェックして保存してください');
}

function fillDefaultShiftDefs() {
  shiftDefs = JSON.parse(JSON.stringify(DEFAULT_SHIFT_DEFS));
  renderShiftDefTable();
  renderManualShiftBulkValues();
  renderManualShiftGrid();
  showToast('標準の7区分を入力しました。「勤務区分を保存」を押してください');
}


// ==================== 職員の勤務区分の取込 ====================
function saveShiftsForMonth(ym, monthData, onDone) {
  var partial = {};
  partial[ym] = monthData;
  fetch(API_URL + '?key=shifts&action=merge', {
    method:'POST', headers:{'Content-Type':'application/json'}, body: JSON.stringify(partial)
  }).then(function(r){return r.json();}).then(function(res) {
    if (!res || !res.ok) { onDone((res && res.error) || '不明なエラー'); return; }
    shifts[ym] = monthData; onDone(null);
  }).catch(function(e) { onDone('通信エラー: ' + e.message); });
}

function syncShiftsFromDb() {
  var y = parseInt(document.getElementById('shift-year').value);
  var m = parseInt(document.getElementById('shift-month').value);
  var statusEl = document.getElementById('shift-status');
  statusEl.style.color = '';
  statusEl.textContent = 'データベースから取得中...';
  fetch('../sync_shifts.php?year=' + y + '&month=' + m + '&t=' + Date.now())
    .then(function(r){return r.json();})
    .then(function(res) {
      if (!res || !res.ok) {
        statusEl.style.color = '#dc3545';
        statusEl.textContent = '同期できませんでした: ' + ((res && res.error) || '不明なエラー');
        renderProbeResult(res, true);
        alert('勤務区分の同期に失敗しました。\n\n' + ((res && res.error) || '不明なエラー') +
              '\n\n画面に詳しい原因と対処を表示しました。\n' +
              '当面は「勤務区分の手入力」またはCSV取込をご利用ください。');
        return;
      }
      // 取り込めた場合でも、古い版が残っていれば知らせる
      if (isSyncVersionOld(res.version)) {
        var pe = document.getElementById('shift-probe-result');
        if (pe) {
          pe.innerHTML = '<div class="notice" style="background:#dc3545;color:#fff;border:none;line-height:1.8">'
            + '<strong>サーバーの sync_shifts.php が古い版です</strong><br>'
            + 'サーバー上の版: ' + esc(res.version || '(版の表示なし)')
            + '　／　この画面が想定する版: ' + esc(EXPECTED_SYNC_VERSION) + '<br>'
            + '最新の sync_shifts.php をサーバーに上書きしてください。</div>';
        }
      }
      var ym = y + '-' + pad(m);
      // 部署CDも一緒に保存する（集計の部署分けに使う）
      var bs = res.busyo || {};
      var hasBusyo = false;
      for (var k in bs) { hasBusyo = true; break; }
      if (hasBusyo) {
        shiftDepts[ym] = bs;
        var dp = {}; dp[ym] = bs;
        apiMerge('shift_depts', dp, 1);
      }
      saveShiftsForMonth(ym, res.shifts || {}, function(err) {
        if (err) { statusEl.style.color = '#dc3545'; statusEl.textContent = '保存に失敗: ' + err; return; }
        statusEl.style.color = '';
        var msg = y+'年'+m+'月の勤務区分を同期しました（'+(res.staffCount||0)+'名 / '+(res.count||0)+'件）';
        var un = res.unmapped || [];
        if (un.length > 0) {
          statusEl.style.color = '#dc3545';
          msg += ' ／ 職員IDに対応づかなかった人が ' + un.length + ' 名います';
          var names = un.slice(0, 10).map(function(u) {
            return (u['氏名'] || '(氏名不明)') + '(' + u['個人CD'] + ')';
          }).join('、');
          alert('勤務区分を同期しましたが、' + un.length + '名は給食システムの職員IDに'
              + '対応づけできませんでした。この職員の勤務区分は取り込まれていません。\n\n'
              + names + (un.length > 10 ? ' ほか' + (un.length-10) + '名' : '')
              + '\n\n【対処】\n'
              + '・職員マスタにその職員が登録されているか確認してください\n'
              + '・登録済みなら、サーバーの data/shift_idmap.json に\n'
              + '  {"' + un[0]['個人CD'] + '": "電子カルテID"} の形で対応を追記してください');
        }
        statusEl.textContent = msg;
        showToast('勤務区分を同期しました');
        renderShiftPreview();
        renderManualShiftGrid();
      });
    })
    .catch(function(e) {
      statusEl.style.color = '#dc3545';
      statusEl.textContent = '同期できませんでした（sync_shifts.php が見つからない可能性があります）';
      renderProbeResult({ok:false, error:'sync_shifts.php を呼び出せませんでした: ' + e.message}, true);
      alert('勤務区分の同期に失敗しました: ' + e.message +
            '\n\nサーバーに sync_shifts.php が配置され、接続設定が済んでいるか確認してください。');
    });
}

// ==================== 勤務DBの接続テスト ====================
function probeShiftDb() {
  var el = document.getElementById('shift-probe-result');
  if (el) el.innerHTML = '<p class="help-text">接続を確認しています...</p>';
  fetch('../sync_shifts.php?probe=1&t=' + Date.now())
    .then(function(r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + '（sync_shifts.php がサーバーにありません）');
      return r.text();
    })
    .then(function(txt) {
      var res;
      try { res = JSON.parse(txt); }
      catch (e) {
        // PHPエラーがそのまま返っている場合。中身をそのまま見せる
        renderProbeResult({ok:false, error:'sync_shifts.php が正しく動いていません', raw:txt.slice(0, 800)}, true);
        return;
      }
      renderProbeResult(res, !res.ok);
    })
    .catch(function(e) {
      renderProbeResult({ok:false, error:e.message}, true);
    });
}

// この画面が想定している sync_shifts.php の版。
// サーバーのファイルが古いと、直したはずの不具合が再発するため照合する。
// ※ sync_shifts.php の SYNC_VERSION を変えたら、ここも必ず同じ値にすること。
var EXPECTED_SYNC_VERSION = '2026-09-30a';

// サーバーの sync_shifts.php が、画面が想定する版より「古い」かどうか。
// 版は 'YYYY-MM-DD<英字>' の形式なので文字列の大小で比較できる。
// サーバーの方が新しい場合は警告しない（先にPHPだけ更新した場合に誤警告しないため）。
function isSyncVersionOld(serverVersion) {
  var sv = String(serverVersion || '').trim();
  if (sv === '') return true;                 // 版の表示が無い＝かなり古い
  return sv < EXPECTED_SYNC_VERSION;
}

// 接続テスト・同期エラーの内容を画面に分かりやすく表示する
function renderProbeResult(res, isError) {
  var el = document.getElementById('shift-probe-result');
  if (!el) return;
  if (!res) { el.innerHTML = ''; return; }

  // サーバーの sync_shifts.php が古い版なら、まずそれを知らせる
  var verWarn = '';
  if (!res.raw) {
    var sv = res.version || '';
    if (isSyncVersionOld(sv)) {
      verWarn = '<div class="notice" style="margin-bottom:10px;background:#dc3545;color:#fff;'
              + 'border:none;line-height:1.8">'
              + '<strong style="font-size:1.05rem">サーバーの sync_shifts.php が古い版です</strong><br>'
              + 'サーバー上の版: ' + esc(sv || '(版の表示なし＝かなり古い版)')
              + '　／　この画面が想定する版: ' + esc(EXPECTED_SYNC_VERSION) + '<br>'
              + '<strong>対処:</strong> 最新の <code>sync_shifts.php</code> をサーバーに上書きしてから、'
              + 'もう一度お試しください。下に出ているエラーは、古い版が原因の可能性があります。'
              + '</div>';
    }
  }
  var rows = [];
  var add = function(k, v) { if (v !== undefined && v !== null && v !== '') rows.push([k, v]); };

  if (isError) {
    var dt = res.detail || {};
    add('結果', '接続できませんでした');
    add('エラー内容', res.error || '不明なエラー');
    add('接続先', dt.host);
    add('データベース', dt.database);
    add('アカウント', dt.user ? (dt.user + (dt.hasPassword ? '（パスワードあり）' : '（パスワードなし）')) : '');
    add('PHPで使えるドライバ', dt.drivers);
    if (dt.tried && dt.tried.length) add('試した接続', dt.tried.join('\n'));
    if (dt.candidates && dt.candidates.length) add('候補', dt.candidates.join(', '));
    if (res.raw) add('サーバーの応答', res.raw);
  } else {
    add('結果', '接続できました');
    add('DBの種類', res.driver);
    add('接続先', res.dsn);
    add('データベース', res.database
        + (res.foundIn && res.foundIn !== res.database ? '（表は ' + res.foundIn + ' にありました）' : ''));
    add('アカウント', res.user);
    var tbl = function(name) {
      var t = res[name];
      if (!t) return;
      var where = t.table ? '（' + t.table + '）' : '';
      if (t.error) add(name, '読めません' + where + ': ' + t.error);
      else if (t.columns && t.columns.length) add(name + ' の列名' + where, t.columns.join(', '));
      else add(name, (t.note || '列が取得できませんでした') + where);
    };
    tbl('JoyKinmData'); tbl('JoyKinmu'); tbl('JoyKojin');
    // どの列を使うことにしたか（列名の大文字小文字違いを自動で吸収している）
    if (res.usedColumns) {
      var uc = [];
      for (var k in res.usedColumns) uc.push(k + ' … ' + res.usedColumns[k]);
      add('実際に使う列', uc.join('\n'));
    }
    // 目的の表が見つからない場合に備えて、このDBにある表を見せる
    if (res.tables && res.tables.length) {
      add('このDBにある表（' + (res.tableCount || res.tables.length) + '個）', res.tables.join(', '));
    }
    if (res.dbSearch && res.dbSearch.length) {
      add('他のDBの探索', res.dbSearch.join('\n'));
    }
  }

  add('sync_shifts.php の版', res.version || '(版の表示なし)');

  var html = verWarn + '<table class="data-table" style="max-width:900px"><tbody>';
  for (var i=0; i<rows.length; i++) {
    // 改行はそのまま見せる（複数の接続を試した内容を1行ずつ読めるように）
    html += '<tr><th style="width:170px;text-align:left;white-space:nowrap">' + esc(rows[i][0]) + '</th>'
          + '<td style="text-align:left;word-break:break-all;font-size:0.8rem;white-space:pre-line">'
          + esc(String(rows[i][1])) + '</td></tr>';
  }
  html += '</tbody></table>';

  // 接続はできたが表が見つからない等のお知らせ
  if (!isError && res.notes && res.notes.length) {
    html += '<div class="notice notice-warning" style="margin-top:10px;border-color:#dc3545;background:#fdecea">'
          + '<strong>確認が必要な点</strong><ul style="margin:6px 0 0 18px;line-height:1.8">';
    for (var i=0; i<res.notes.length; i++) html += '<li>' + esc(res.notes[i]) + '</li>';
    html += '</ul></div>';
  }

  // サーバー側が原因を特定できた場合は、それを最優先で見せる
  var hints = (res.detail && res.detail.hints) ? res.detail.hints : [];
  if (isError && hints.length) {
    html += '<div class="notice notice-warning" style="margin-top:10px;border-color:#dc3545;background:#fdecea">'
          + '<strong>この内容から考えられる原因</strong><ul style="margin:6px 0 0 18px;line-height:1.8">';
    for (var i=0; i<hints.length; i++) html += '<li>' + esc(hints[i]) + '</li>';
    html += '</ul></div>';
  }

  if (isError) {
    html += '<div class="notice notice-warning" style="margin-top:10px">'
          + '<strong>よくある原因と対処</strong><ul style="margin:6px 0 0 18px;line-height:1.8">'
          + '<li><strong>ドライバが入っていない</strong> … php.ini の <code>pdo_sqlsrv</code> / <code>pdo_oci</code> / '
          + '<code>pdo_pgsql</code> / <code>pdo_mysql</code> を有効にしてApacheを再起動してください。</li>'
          + '<li><strong>DBサーバーに届かない</strong> … 給食サーバーからJOYNUSのDBサーバーへ接続できるか'
          + '（ファイアウォール・ポート）をネットワーク担当にご確認ください。</li>'
          + '<li><strong>アカウントが違う</strong> … JOYNUSの管理者に参照専用（SELECTのみ）のアカウントをご確認ください。</li>'
          + '<li><strong>年月の形式が違う</strong> … 接続はできているのにデータが0件の場合は、'
          + 'sync_shifts.php の <code>$KBN</code>（予定/実績）と年月の形式をご確認ください。</li>'
          + '</ul><p style="margin:8px 0 0">'
          + '接続できるようになるまでは、上の<strong>「勤務区分の手入力」</strong>で保護者ごとに入力できます。'
          + '</p></div>';
  } else {
    // 勤務種類マスタの中身。どの列が「Ａ」「夕診」等の名称かを目で確認できる
    if (res.kinmuRows && res.kinmuRows.length) {
      var cols = [];
      for (var i=0; i<res.kinmuRows.length; i++) {
        for (var k in res.kinmuRows[i]) if (cols.indexOf(k) === -1) cols.push(k);
      }
      html += '<div style="margin-top:12px"><strong>勤務種類マスタの中身（先頭' + res.kinmuRows.length + '件）</strong>'
            + '<p class="help-text">「Ａ」「ＡＭ」「夕診」などの名称が入っている列が、勤務区分の表示名です。'
            + '上の「実際に使う列」の表示名が違っていたら、その列名を教えてください。</p>'
            + '<div style="overflow-x:auto"><table class="data-table" style="font-size:0.78rem"><thead><tr>';
      for (var i=0; i<cols.length; i++) html += '<th>' + esc(cols[i]) + '</th>';
      html += '</tr></thead><tbody>';
      for (var i=0; i<res.kinmuRows.length; i++) {
        html += '<tr>';
        for (var j=0; j<cols.length; j++) {
          html += '<td>' + esc(res.kinmuRows[i][cols[j]] || '') + '</td>';
        }
        html += '</tr>';
      }
      html += '</tbody></table></div></div>';
    }
    html += '<p class="help-text" style="margin-top:8px">「実際に使う列」が正しければ、'
          + '「データベースから同期」を押してください。</p>';
  }
  el.innerHTML = html;
}

function importShiftCsv() {
  var f = document.getElementById('shift-csv-file').files[0];
  var statusEl = document.getElementById('shift-status');
  if (!f) { showToast('CSVファイルを選択してください'); return; }
  var reader = new FileReader();
  reader.onload = function(ev) {
    var text = String(ev.target.result || '').replace(/^\uFEFF/, '');
    var lines = text.split(/\r?\n/);
    var byMonth = {}, n = 0, skipped = 0;
    for (var i=0; i<lines.length; i++) {
      var line = lines[i].trim();
      if (!line) continue;
      var cols = line.split(',').map(function(x){ return x.trim().replace(/^"|"$/g,''); });
      if (cols.length < 3) { skipped++; continue; }
      var sid = cols[0], dateStr = cols[1], kubun = cols[2];
      var md = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})$/.exec(dateStr);
      if (!md || !sid || !kubun) { skipped++; continue; }
      var ym = md[1] + '-' + pad(parseInt(md[2],10));
      var day = String(parseInt(md[3],10));
      if (!byMonth[ym]) byMonth[ym] = {};
      if (!byMonth[ym][sid]) byMonth[ym][sid] = {};
      byMonth[ym][sid][day] = kubun;
      n++;
    }
    if (n === 0) {
      statusEl.style.color = '#dc3545';
      statusEl.textContent = '取り込める行がありませんでした（形式: 職員ID,日付,勤務区分）';
      return;
    }
    var months = Object.keys(byMonth), done = 0, errs = [];
    statusEl.style.color = ''; statusEl.textContent = '取込中...';
    months.forEach(function(ym) {
      var merged = {}, existing = shifts[ym] || {};
      for (var sid in existing) { merged[sid] = {}; for (var dd in existing[sid]) merged[sid][dd] = existing[sid][dd]; }
      for (var sid2 in byMonth[ym]) {
        if (!merged[sid2]) merged[sid2] = {};
        for (var dd2 in byMonth[ym][sid2]) merged[sid2][dd2] = byMonth[ym][sid2][dd2];
      }
      saveShiftsForMonth(ym, merged, function(err) {
        if (err) errs.push(ym + ': ' + err);
        done++;
        if (done === months.length) {
          if (errs.length) { statusEl.style.color = '#dc3545'; statusEl.textContent = '一部保存に失敗: ' + errs.join(' / '); }
          else {
            statusEl.style.color = '';
            statusEl.textContent = n + '件を取り込みました（対象月: ' + months.join('、') + '）' + (skipped ? ' ／ 読み飛ばし ' + skipped + '行' : '');
            showToast('勤務区分を取り込みました');
          }
          renderShiftPreview();
          renderManualShiftGrid();
        }
      });
    });
  };
  reader.readAsText(f, 'UTF-8');
}

function downloadFile(content, filename, mime) {
  var blob = new Blob([content], {type: mime});
  var url = URL.createObjectURL(blob);
  var a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function exportShiftCsv() {
  var y = parseInt(document.getElementById('shift-year').value);
  var m = parseInt(document.getElementById('shift-month').value);
  var ym = y + '-' + pad(m);
  var month = shifts[ym] || {};
  var days = daysInMonth(y, m);
  var csv = '\uFEFF職員ID,氏名,日付,勤務区分\n';
  var ids = Object.keys(month).sort();
  for (var i=0; i<ids.length; i++) {
    var st = getStaffById(ids[i]);
    for (var d=1; d<=days; d++) {
      var v = month[ids[i]][d];
      if (!v) continue;
      csv += '"'+ids[i]+'","'+(st?st.name:'')+'","'+y+'-'+pad(m)+'-'+pad(d)+'","'+String(v).replace(/"/g,'""')+'"\n';
    }
  }
  downloadFile(csv, '勤務区分_'+y+'年'+pad(m)+'月.csv', 'text/csv;charset=utf-8');
  showToast('勤務区分CSVを出力しました');
}

function renderShiftPreview() {
  var wrap = document.getElementById('shift-preview');
  if (!wrap) return;
  var y = parseInt(document.getElementById('shift-year').value);
  var m = parseInt(document.getElementById('shift-month').value);
  var ym = y + '-' + pad(m);
  var month = shifts[ym] || {};
  var ids = Object.keys(month).sort();
  if (ids.length === 0) {
    wrap.innerHTML = '<p class="help-text">'+y+'年'+m+'月の勤務区分はまだ取り込まれていません。</p>';
    return;
  }
  var days = daysInMonth(y, m);
  var html = '<p class="help-text">'+y+'年'+m+'月の勤務区分（'+ids.length+'名）</p>';
  html += '<table class="rpt-table"><thead><tr><th>職員ID</th><th>氏名</th>';
  for (var d=1; d<=days; d++) html += '<th>'+d+'</th>';
  html += '</tr></thead><tbody>';
  for (var i=0; i<ids.length; i++) {
    var st = getStaffById(ids[i]);
    html += '<tr><td>'+esc(ids[i])+'</td><td style="white-space:nowrap">'+esc(st?st.name:'')+'</td>';
    for (var d=1; d<=days; d++) html += '<td style="font-size:0.7rem">'+esc(month[ids[i]][d]||'')+'</td>';
    html += '</tr>';
  }
  html += '</tbody></table>';
  wrap.innerHTML = html;
}


// ==================== 食事注文表Excel（添付帳票と同じ形式） ====================
// 出欠確認シート＋区分別の食事注文表シートを出力する
function exportHoikuFormExcel() {
  var y = parseInt(document.getElementById('rpt-year').value);
  var m = parseInt(document.getElementById('rpt-month').value);
  var sheets = [buildAttendanceSheet(y, m)];
  for (var i=0; i<CHILD_CATEGORIES.length; i++) {
    sheets.push(buildOrderFormSheet(y, m, CHILD_CATEGORIES[i]));
  }
  downloadXlsxBook(sheets, '食事注文表_'+y+'年'+pad(m)+'月.xlsx');
  showToast(y+'年'+m+'月の食事注文表を出力しました');
}

// 「出欠確認」シートの一番下に、保育園の職員の勤務表を差し込む。
// 日付の列は上の表と揃えるため、先頭は4列ぶん使い、氏名をB:Dに結合している。
// 並び順は職員IDの若い順。職員マスタに無い方は「保育園職員」タブで
// 個別登録した分を続けて出す。
function appendShiftBlock(sheet, y, m, days) {
  var deptName = getHoikuDeptName();
  var list = getHoikuShiftTargets();
  var label = hoikuMembers.length > 0 ? '保育園の職員' : '部署: ' + deptName;
  if (list.length === 0) list = getHoikuDeptStaff().map(function(s) {
    return {id: s.id, name: s.name || s.id, role: '', fromMaster: true};
  });

  sheet.rows.push([]);
  var tr = sheet.rows.length + 1;
  var title = [XC(y+'年'+m+'月　'+label+'　勤務表', LG(3))];
  for (var c=1; c<4+days; c++) title.push(XC('', LG(3)));
  sheet.rows.push(title);
  sheet.merges.push('A'+tr+':'+xlsxColLetter(3+days)+tr);

  var hdrRow = sheet.rows.length + 1;
  var hdr = [XC('職員ID', LG(1)), XC('氏名', LG(1)), XC('', LG(1)), XC('', LG(1))];
  for (var d=1; d<=days; d++) hdr.push(XC(d, dayFillStyleLg(y,m,d,true)));
  sheet.rows.push(hdr);
  sheet.merges.push('B'+hdrRow+':D'+hdrRow);

  if (list.length === 0) {
    sheet.rows.push([XC('保育園の職員が設定されていません（管理者モード →「保育園職員」タブで選んでください）', LG(4))]);
    return;
  }
  var anyShift = false;
  for (var i=0; i<list.length; i++) {
    var s = list[i];
    var rn = sheet.rows.length + 1;
    var row = [XC(s.fromMaster ? s.id : '', LG(4)), XC(s.name || '', LG(4)),
               XC('', LG(4)), XC('', LG(4))];
    for (var d=1; d<=days; d++) {
      // 「保育園職員」タブで手入力した勤務を優先し、
      // 入力が無い日だけ勤務管理DBから取り込んだ勤務区分を使う
      var v = getHoikuShift(s.id, y, m, d);
      if (!v && s.fromMaster) v = getShift(s.id, y, m, d);
      if (v) anyShift = true;
      row.push(XC(v, dayFillStyleLg(y,m,d,false)));
    }
    sheet.rows.push(row);
    sheet.merges.push('B'+rn+':D'+rn);
  }
  if (!anyShift) {
    sheet.rows.push([XC(y+'年'+m+'月の勤務が入力されていません（管理者モード →「保育園職員」タブで入力してください）', LG(4))]);
  }
}

// 日付列の見出し（日＋曜日）を作る
function formDayHeader(sheet, y, m, days, startCol) {
  var row1 = [], row2 = [];
  for (var c=0; c<startCol; c++) { row1.push(XC('', LG(0))); row2.push(XC('', LG(0))); }
  for (var d=1; d<=days; d++) {
    row1.push(XC(d, dayFillStyleLg(y,m,d,true)));
    row2.push(XC(WEEKDAYS[dayOfWeek(y,m,d)], dayFillStyleLg(y,m,d,true)));
  }
  sheet.rows.push(row1);
  sheet.rows.push(row2);
}

// 出欠確認シート: 区分ごとに子供を並べ、各日に勤務区分（保護者）を表示
function buildAttendanceSheet(y, m) {
  var days = daysInMonth(y, m);
  var sheet = {name:'出欠確認', rows:[], merges:[], cols:[]};
  // A4横1ページに収めるため、日付の列は必要最小限の幅にする
  sheet.cols = [7, 11, 7, 8];
  for (var d=0; d<days; d++) sheet.cols.push(4.2);
  var ncol = 4 + days;
  var lastCol = xlsxColLetter(ncol - 1);

  var tr = sheet.rows.length + 1;
  var t = [XC(y+'年'+m+'月　出欠確認　　マスは食事のある日の保護者の勤務区分（勤務区分がない日は○）', LG(3))];
  for (var c=1; c<ncol; c++) t.push(XC('', LG(3)));
  sheet.rows.push(t);
  sheet.merges.push('A'+tr+':'+lastCol+tr);
  sheet.rows.push([XC('区分', LG(1)), XC('氏名', LG(1)), XC('年齢', LG(1)), XC('食種', LG(1))]);
  // 上で作った見出し行に「区分/氏名/年齢/食種」を載せるため、日付2行の先頭を補う
  var hdrStart = sheet.rows.length;
  formDayHeader(sheet, y, m, days, 4);
  sheet.rows[hdrStart][0] = XC('区分', LG(1));
  sheet.rows[hdrStart][1] = XC('氏名', LG(1));
  sheet.rows[hdrStart][2] = XC('年齢', LG(1));
  sheet.rows[hdrStart][3] = XC('食種', LG(1));
  for (var c=0; c<4; c++) sheet.rows[hdrStart+1][c] = XC('', LG(1));
  sheet.rows.splice(hdrStart-1, 1); // 仮に入れた行を除去
  for (var c=0; c<4; c++) {
    var cl = xlsxColLetter(c);
    sheet.merges.push(cl+(hdrStart)+':'+cl+(hdrStart+1));
  }

  for (var ci=0; ci<CHILD_CATEGORIES.length; ci++) {
    var cat = CHILD_CATEGORIES[ci];
    var kids = sortChildrenByAge(
      childrenWithOrders(y, m, children.filter(function(c) { return childCategory(c) === cat.key; })), y, m);
    if (kids.length === 0) continue;
    var blockStart = sheet.rows.length + 1;
    for (var j=0; j<kids.length; j++) {
      var kid = kids[j];
      var mtype = childMealType(kid, y, m);
      var row = [XC(j===0 ? cat.label : '', LG(3)), XC(kid.name, LG(4)),
                 XC(childAgeText(kid, y, m), LG(2)),
                 XC(mtype ? '［'+mtype+'］' : '', LG(2))];
      for (var d=1; d<=days; d++) {
        var sh = getShift(kid.staffId, y, m, d);
        var o  = getCountedOrder(kid.id, y, m, d);
        var any = false;
        for (var k=0; k<MEAL_KEYS.length; k++) if (o[MEAL_KEYS[k]]) { any = true; break; }
        // 食事のある日は保護者の勤務区分だけを表示する（○は付けない）。
        // 勤務区分が入っていない日は、出欠が分かるように○を出す。
        // 丸は U+25CB を使う（U+25EF は印刷時に大きすぎて隣のマスへはみ出す）
        // 食種（普通／きざみ）は左の「食種」欄で分かるため、ここには出さない。
        var v = any ? (sh || '○') : '';
        row.push(XC(v, dayFillStyleLg(y,m,d,false)));
      }
      sheet.rows.push(row);
    }
    if (kids.length > 1) sheet.merges.push('A'+blockStart+':A'+(sheet.rows.length));
  }
  appendShiftBlock(sheet, y, m, days);
  // A4横・1ページ幅に収める。見出しの3行と氏名欄は各ページで繰り返す
  setFormSheetPage(sheet);
  return sheet;
}

// 食事注文表シート（区分ごと）: 子供1人につき5食分の行、最後に合計食数
function buildOrderFormSheet(y, m, cat) {
  var days = daysInMonth(y, m);
  var NM = MEAL_KEYS.length;
  var sheet = {name:'食事注文表('+cat.label+')', rows:[], merges:[], cols:[]};
  // A4横1ページに収めるため、日付の列は必要最小限の幅にする
  sheet.cols = [11, 7, 7, 9];
  for (var d=0; d<days; d++) sheet.cols.push(4.2);
  sheet.cols.push(5);
  var ncol = 4 + days + 1;
  var lastCol = xlsxColLetter(ncol - 1);

  var tr = sheet.rows.length + 1;
  var t = [XC(y+'年'+m+'月　食事注文表（'+cat.label+'）　　○＝普通食　き＝きざみ食', LG(3))];
  for (var c=1; c<ncol; c++) t.push(XC('', LG(3)));
  sheet.rows.push(t);
  sheet.merges.push('A'+tr+':'+lastCol+tr);

  var hdrStart = sheet.rows.length + 1;
  formDayHeader(sheet, y, m, days, 4);
  var i0 = sheet.rows.length - 2, i1 = sheet.rows.length - 1;
  var hds = ['氏名', '年齢', '食種', '食事'];
  for (var c=0; c<4; c++) { sheet.rows[i0][c] = XC(hds[c], LG(1)); sheet.rows[i1][c] = XC('', LG(1)); }
  sheet.rows[i0].push(XC('計', LG(1)));   sheet.rows[i1].push(XC('', LG(1)));
  for (var c=0; c<4; c++) {
    var cl = xlsxColLetter(c);
    sheet.merges.push(cl+hdrStart+':'+cl+(hdrStart+1));
  }
  sheet.merges.push(lastCol+hdrStart+':'+lastCol+(hdrStart+1));

  var kids = sortChildrenByAge(
    childrenWithOrders(y, m, children.filter(function(c) { return childCategory(c) === cat.key; })), y, m);
  var grand = {}, grandK = {};
  for (var k=0; k<NM; k++) { grand[MEAL_KEYS[k]] = []; grandK[MEAL_KEYS[k]] = []; }
  for (var k=0; k<NM; k++) for (var d=0; d<days; d++) { grand[MEAL_KEYS[k]].push(0); grandK[MEAL_KEYS[k]].push(0); }

  for (var j=0; j<kids.length; j++) {
    var kid = kids[j];
    var blockStart = sheet.rows.length + 1;
    var ageTxt = childAgeText(kid, y, m);
    var mtype = childMealType(kid, y, m);
    for (var k=0; k<NM; k++) {
      var mk = MEAL_KEYS[k];
      var row = [XC(k===0 ? kid.name : '', LG(4)),
                 XC(k===0 ? ageTxt : '', LG(2)),
                 XC(k===0 && mtype ? '［'+mtype+'］' : '', LG(2)),
                 XC(MEAL_NAMES[mk], LG(2))];
      var cnt = 0;
      for (var d=1; d<=days; d++) {
        var o = getCountedOrder(kid.id, y, m, d);
        var v = o[mk] || '';
        if (v) {
          cnt++; grand[mk][d-1]++;
          if (v === 'kizami') grandK[mk][d-1]++;
        }
        // 普通食は○、きざみ食は「き」。栄養科が一目で区別できるようにする
        row.push(XC(v === 'kizami' ? 'き' : (v ? '○' : ''), dayFillStyleLg(y,m,d,false)));
      }
      row.push(XC(cnt, LG(3)));
      sheet.rows.push(row);
    }
    sheet.merges.push('A'+blockStart+':A'+(sheet.rows.length));
    sheet.merges.push('B'+blockStart+':B'+(sheet.rows.length));
    sheet.merges.push('C'+blockStart+':C'+(sheet.rows.length));
  }
  if (kids.length === 0) {
    sheet.rows.push([XC('該当する子供が登録されていません', LG(4))]);
    setFormSheetPage(sheet);
    return sheet;
  }

  // 合計食数
  sheet.rows.push([]);
  var sumStart = sheet.rows.length + 1;
  for (var k=0; k<NM; k++) {
    var mk = MEAL_KEYS[k];
    var row = [XC(k===0 ? '合計食数' : '', LG(3)), XC('', LG(3)), XC('', LG(3)), XC(MEAL_NAMES[mk], LG(3))];
    var tot = 0;
    for (var d=0; d<days; d++) { tot += grand[mk][d]; row.push(XC(grand[mk][d], LG(3))); }
    row.push(XC(tot, LG(3)));
    sheet.rows.push(row);
  }
  sheet.merges.push('A'+sumStart+':C'+(sheet.rows.length));

  // きざみ食の内訳。合計食数のうち何食がきざみかを示す
  var hasKizami = false;
  for (var k=0; k<NM && !hasKizami; k++)
    for (var d=0; d<days; d++) if (grandK[MEAL_KEYS[k]][d] > 0) { hasKizami = true; break; }
  if (hasKizami) {
    var kStart = sheet.rows.length + 1;
    for (var k=0; k<NM; k++) {
      var mk = MEAL_KEYS[k];
      var row2 = [XC(k===0 ? 'うち きざみ食' : '', LG(3)), XC('', LG(3)), XC('', LG(3)), XC(MEAL_NAMES[mk], LG(3))];
      var totK = 0;
      for (var d=0; d<days; d++) {
        totK += grandK[mk][d];
        row2.push(XC(grandK[mk][d] ? grandK[mk][d] : '', LG(3)));
      }
      row2.push(XC(totK ? totK : '', LG(3)));
      sheet.rows.push(row2);
    }
    sheet.merges.push('A'+kStart+':C'+(sheet.rows.length));
  }

  setFormSheetPage(sheet);
  return sheet;
}

// 食事注文表シートの印刷設定（A4横・1ページ幅）
function setFormSheetPage(sheet) {
  sheet.defaultRowHeight = fitRowHeight(sheet.rows.length);
  sheet.page = {
    paper: 9, landscape: true, fitToWidth: 1, fitToHeight: 0,
    repeatRows: '2:3', repeatCols: 'A:D'
  };
}

// 行数に応じてセルの高さを決める。
// 横幅を1ページに収める倍率がかかるため、その分を見込んだ高さの持ち分が
// FORM_HEIGHT_BUDGET。行数で割って、1ページの高さいっぱいまで縦に広げる。
var FORM_HEIGHT_BUDGET = 760;
var FORM_ROW_MAX = 64;   // これ以上は間延びするので止める
var FORM_ROW_MIN = 18;   // これ以下は読みにくいので、はみ出しても縮めない
function fitRowHeight(rowCount) {
  if (!rowCount || rowCount < 1) return 30;
  var h = Math.floor(FORM_HEIGHT_BUDGET / rowCount);
  if (h > FORM_ROW_MAX) h = FORM_ROW_MAX;
  if (h < FORM_ROW_MIN) h = FORM_ROW_MIN;
  return h;
}

// ==================== 全期間Excel出力（月ごとにシート） ====================
// 注文データが存在する年月を古い順に返す
function allOrderMonths() {
  var list = [];
  for (var ym in orders) {
    if (/^\d{4}-\d{2}$/.test(ym)) list.push(ym);
  }
  return list.sort();
}

function exportHoikuAllExcel() {
  var months = allOrderMonths();
  if (months.length === 0) { showToast('注文データがありません'); return; }

  var sheets = [];

  // 1枚目: 全期間の職員別サマリー
  var sum = {name:'全期間サマリー', rows:[], merges:[], cols:[10,14,14,10,12,14,9,12,12]};
  var t0 = sum.rows.length + 1;
  var sumTitle = [XC('保育園 食事代・保育料 全期間サマリー', 3)];
  for (var c=1; c<9; c++) sumTitle.push(XC('',3));
  sum.rows.push(sumTitle);
  sum.merges.push('A'+t0+':I'+t0);
  sum.rows.push([XC('対象期間: ' + months[0] + ' 〜 ' + months[months.length-1], 0)]);
  sum.rows.push([]);
  sum.rows.push([XC('職員ID',1), XC('氏名',1), XC('部署',1), XC('対象月数',1), XC('食数',1), XC('食事代',1),
                 XC('利用日数',1), XC('保育料',1), XC('合計',1)]);
  var agg = {};
  for (var i=0; i<months.length; i++) {
    var ymp = months[i].split('-');
    var rows = staffMonthCostRows(parseInt(ymp[0],10), parseInt(ymp[1],10));
    for (var j=0; j<rows.length; j++) {
      var e = rows[j];
      if (!agg[e.staffId]) {
        agg[e.staffId] = {name:e.staffName, dept:e.dept, total:0, amount:0, months:0,
                          useDays:0, care:0, sum:0};
      }
      agg[e.staffId].total   += e.total;
      agg[e.staffId].amount  += e.amount;
      agg[e.staffId].months  += 1;
      agg[e.staffId].useDays += e.useDays;
      agg[e.staffId].care    += e.care;
      agg[e.staffId].sum     += e.sum;
    }
  }
  var sids = Object.keys(agg).sort();
  var gTotal = 0, gAmount = 0, gDays = 0, gCare = 0, gSum = 0;
  for (var i=0; i<sids.length; i++) {
    var a = agg[sids[i]];
    gTotal += a.total; gAmount += a.amount;
    gDays += a.useDays; gCare += a.care; gSum += a.sum;
    sum.rows.push([XC(sids[i],4), XC(a.name,4), XC(a.dept,4), XC(a.months,2), XC(a.total,2), XC(a.amount,3),
                   XC(a.useDays,2), XC(a.care,3), XC(a.sum,3)]);
  }
  var totRow = sum.rows.length + 1;
  sum.rows.push([XC('合計',1), XC('',1), XC('',1), XC('',1), XC(gTotal,3), XC(gAmount,3),
                 XC(gDays,3), XC(gCare,3), XC(gSum,3)]);
  sum.merges.push('A'+totRow+':D'+totRow);
  sheets.push(sum);

  // 2枚目以降: 月ごとの明細
  for (var i=0; i<months.length; i++) {
    var ymp = months[i].split('-');
    var y = parseInt(ymp[0],10), m = parseInt(ymp[1],10);
    sheets.push(buildHoikuMonthSheet(y, m));
  }

  downloadXlsxBook(sheets, '保育園_食事代保育料集計_全期間.xlsx');
  showToast(months.length + 'か月分をExcelに出力しました');
}

function buildHoikuMonthSheet(y, m) {
  var days = daysInMonth(y, m);
  var NM = MEAL_KEYS.length;
  var sheet = {name: y+'年'+m+'月', rows:[], merges:[], cols:[]};
  sheet.cols = [10, 14, 14, 14, 8];
  for (var k=0; k<NM; k++) sheet.cols.push(7);
  sheet.cols.push(7); sheet.cols.push(12);
  sheet.cols.push(9); sheet.cols.push(12); sheet.cols.push(12);

  var ncol = 5 + NM + 5;
  var lastCol = xlsxColLetter(ncol - 1);
  var tr = sheet.rows.length + 1;
  var titleRow = [XC(y+'年'+m+'月 保育園 食事代・保育料明細', 3)];
  for (var c=1; c<ncol; c++) titleRow.push(XC('',3));
  sheet.rows.push(titleRow);
  sheet.merges.push('A'+tr+':'+lastCol+tr);

  var hdr = [XC('職員ID',1), XC('氏名',1), XC('部署',1), XC('子供',1), XC('区分',1)];
  for (var k=0; k<NM; k++) hdr.push(XC(MEAL_NAMES[MEAL_KEYS[k]],1));
  hdr.push(XC('食数',1)); hdr.push(XC('食事代',1));
  hdr.push(XC('利用日数',1)); hdr.push(XC('保育料',1)); hdr.push(XC('合計',1));
  sheet.rows.push(hdr);

  var rows = staffMonthCostRows(y, m);
  var gTotal = 0, gAmount = 0, gDays = 0, gCare = 0, gSum = 0;
  for (var i=0; i<rows.length; i++) {
    var e = rows[i];
    gTotal += e.total; gAmount += e.amount;
    gDays += e.useDays; gCare += e.care; gSum += e.sum;
    for (var j=0; j<e.kids.length; j++) {
      var kid = e.kids[j];
      var row = [XC(e.staffId,4), XC(e.staffName,4), XC(e.dept,4),
                 XC(kid.child.name,4), XC(categoryLabel(kid.r.category),2)];
      for (var k=0; k<NM; k++) row.push(XC(kid.r.counts[MEAL_KEYS[k]],2));
      row.push(XC(kid.r.total,2));
      row.push(XC(kid.r.amount,3));
      row.push(XC(kid.r.useDays,2));
      row.push(XC(kid.r.care,3));
      row.push(XC(kid.r.sum,3));
      sheet.rows.push(row);
    }
  }
  var totRow = sheet.rows.length + 1;
  var foot = [XC('合計',1)];
  for (var c=1; c<5+NM; c++) foot.push(XC('',1));
  foot.push(XC(gTotal,3)); foot.push(XC(gAmount,3));
  foot.push(XC(gDays,3)); foot.push(XC(gCare,3)); foot.push(XC(gSum,3));
  sheet.rows.push(foot);
  sheet.merges.push('A'+totRow+':'+xlsxColLetter(4+NM)+totRow);

  // 勤務区分（各日の各職員）。画面で選んだ部署の絞り込みをそのまま反映する
  var deptSel = getReportDept();
  sheet.rows.push([]);
  var sr = sheet.rows.length + 1;
  var shTitle = [XC(y+'年'+m+'月 職員別 勤務区分' + (deptSel ? '　【'+deptSel+'】' : ''), 3)];
  for (var c=1; c<3+days; c++) shTitle.push(XC('',3));
  sheet.rows.push(shTitle);
  sheet.merges.push('A'+sr+':'+xlsxColLetter(2+days)+sr);

  var allIds = reportStaffIds(y, m);
  var ids = [];
  for (var i=0; i<allIds.length; i++) if (matchReportDept(allIds[i])) ids.push(allIds[i]);

  var sh = [XC('職員ID',1), XC('氏名',1), XC('部署',1)];
  for (var d=1; d<=days; d++) sh.push(XC(d, dayFillStyle(y,m,d,true)));
  sheet.rows.push(sh);
  if (allIds.length === 0) {
    sheet.rows.push([XC('勤務区分は取り込まれていません', 4)]);
  } else if (ids.length === 0) {
    sheet.rows.push([XC(deptSel + ' に該当する職員がいません', 4)]);
  } else {
    for (var i=0; i<ids.length; i++) {
      var st = getStaffById(ids[i]);
      var r2 = [XC(ids[i],4), XC(st?st.name:'',4), XC(staffDept(ids[i]),4)];
      for (var d=1; d<=days; d++) r2.push(XC(getShift(ids[i], y, m, d), dayFillStyle(y,m,d,false)));
      sheet.rows.push(r2);
    }
  }
  return sheet;
}

// ==================== 食事代・勤務区分セクション ====================
function buildCostSection(y, m) {
  var allRows = staffMonthCostRows(y, m);
  var rows = [];
  for (var i=0; i<allRows.length; i++) if (matchReportDept(allRows[i].staffId)) rows.push(allRows[i]);
  var deptSel = getReportDept();
  var title = y+'年'+m+'月 職員別 食事代・保育料'
            + (deptSel ? '　<span style="font-size:0.85rem;font-weight:normal">【'+esc(deptSel)+'】</span>' : '');
  var html = '<div class="rpt-section"><h3>'+title+'</h3>';
  var unset = true;
  for (var i=0; i<CHILD_CATEGORIES.length; i++) {
    if (getCarePrice(CHILD_CATEGORIES[i].key) > 0) { unset = false; break; }
    for (var k=0; k<MEAL_KEYS.length; k++) {
      if (getMealPrice(CHILD_CATEGORIES[i].key, MEAL_KEYS[k]) > 0) { unset = false; break; }
    }
    if (!unset) break;
  }
  if (unset) {
    html += '<p class="notice notice-warning">食事料金マスタが未設定のため金額が0円になります。'
          + '「料金・勤務区分」タブで1食単価と保育料（1日）を設定してください。</p>';
  }
  if (rows.length === 0) {
    html += '<p class="help-text">'
         +  (allRows.length === 0 ? '確定済みの注文がありません。'
                                  : esc(deptSel) + ' に確定済みの注文がありません。（全'+allRows.length+'名）')
         +  '</p></div>';
    return html;
  }
  html += '<div style="overflow-x:auto"><table class="rpt-table"><thead><tr>';
  html += '<th>職員ID</th><th>氏名</th><th>部署</th><th>子供</th><th>区分</th>';
  for (var k=0; k<MEAL_KEYS.length; k++) html += '<th>'+MEAL_NAMES[MEAL_KEYS[k]]+'</th>';
  html += '<th>食数</th><th>食事代</th><th>利用日数</th><th>保育料</th><th>合計</th>'
       +  '</tr></thead><tbody>';
  var grandAmount = 0, grandTotal = 0, grandDays = 0, grandCare = 0, grandSum = 0;
  for (var i=0; i<rows.length; i++) {
    var e = rows[i];
    grandAmount += e.amount; grandTotal += e.total;
    grandDays += e.useDays; grandCare += e.care; grandSum += e.sum;
    for (var j=0; j<e.kids.length; j++) {
      var kid = e.kids[j];
      html += '<tr>';
      if (j === 0) {
        html += '<td rowspan="'+e.kids.length+'">'+esc(e.staffId)+'</td>';
        html += '<td rowspan="'+e.kids.length+'" style="white-space:nowrap">'+esc(e.staffName)+'</td>';
        html += '<td rowspan="'+e.kids.length+'" style="white-space:nowrap">'+esc(e.dept)+'</td>';
      }
      html += '<td style="white-space:nowrap">'+esc(kid.child.name)+'</td>';
      html += '<td>'+categoryLabel(kid.r.category)+'</td>';
      for (var k=0; k<MEAL_KEYS.length; k++) html += '<td>'+kid.r.counts[MEAL_KEYS[k]]+'</td>';
      html += '<td>'+kid.r.total+'</td><td style="text-align:right">'+yen(kid.r.amount)+'</td>';
      html += '<td>'+kid.r.useDays+'</td><td style="text-align:right">'+yen(kid.r.care)+'</td>'
           +  '<td style="text-align:right;font-weight:600">'+yen(kid.r.sum)+'</td>';
      html += '</tr>';
      if (e.kids.length > 1 && j === e.kids.length - 1) {
        html += '<tr><td colspan="'+(2+MEAL_KEYS.length)+'" style="text-align:right;font-weight:bold">'
             +  esc(e.staffName)+' 合計</td>'
             +  '<td style="font-weight:bold">'+e.total+'</td>'
             +  '<td style="text-align:right;font-weight:bold">'+yen(e.amount)+'</td>'
             +  '<td style="font-weight:bold">'+e.useDays+'</td>'
             +  '<td style="text-align:right;font-weight:bold">'+yen(e.care)+'</td>'
             +  '<td style="text-align:right;font-weight:bold">'+yen(e.sum)+'</td></tr>';
      }
    }
  }
  html += '</tbody><tfoot><tr><td colspan="'+(5+MEAL_KEYS.length)+'" style="text-align:right">総合計</td>'
       +  '<td>'+grandTotal+'</td><td style="text-align:right">'+yen(grandAmount)+'</td>'
       +  '<td>'+grandDays+'</td><td style="text-align:right">'+yen(grandCare)+'</td>'
       +  '<td style="text-align:right">'+yen(grandSum)+'</td></tr></tfoot>';
  html += '</table></div></div>';
  return html;
}

// ==================== 部署マスタ（JOYNUSの部署分類） ====================
// 勤務管理システムの部署コードのうち、当院で実際に使っている部署。
// 除外: 001 2階病棟 / 002 3階病棟 / 003 4階病棟 / 006 精神科デイケア /
//       007 介護 / 012 福祉用具 / 023 情報システム / 026 安全管理室 /
//       027 その他 / 085 会議 / 098 テスト回復期 / 099 テスト病棟
var HOSPITAL_DEPTS = [
  {code:'004', name:'外来・手術'},
  {code:'005', name:'健康管理センター'},
  {code:'008', name:'通所リハ'},
  {code:'009', name:'居宅'},
  {code:'010', name:'訪問看護'},
  {code:'011', name:'訪問介護'},
  {code:'013', name:'総務'},
  {code:'014', name:'保育園'},
  {code:'015', name:'医療連携'},
  {code:'016', name:'医事課'},
  {code:'017', name:'薬剤部'},
  {code:'018', name:'検査科'},
  {code:'019', name:'放射線科'},
  {code:'020', name:'リハビリテーション科'},
  {code:'021', name:'栄養科'},
  {code:'022', name:'看護部'},
  {code:'024', name:'事務部'},
  {code:'025', name:'臨床工学科'},
  {code:'028', name:'新3階病棟'},
  {code:'029', name:'新4階病棟'},
  {code:'030', name:'新5階病棟'},
  {code:'031', name:'医療秘書課'},
  {code:'032', name:'透析室'},
  {code:'033', name:'診療部'},
  {code:'034', name:'医師事務支援'},
  {code:'080', name:'新5階北'}
];
// 当院の部署分類から外している部署コード（画面では「対象外の部署」にまとめる）
var EXCLUDED_DEPT_CODES = {
  '001':'2階病棟', '002':'3階病棟', '003':'4階病棟', '006':'精神科デイケア',
  '007':'介護', '012':'福祉用具', '023':'情報システム', '026':'安全管理室',
  '027':'その他', '085':'会議', '098':'テスト回復期', '099':'テスト病棟'
};

function deptNameByCode(code) {
  var c = String(code || '').trim();
  if (c === '') return '';
  for (var i=0; i<HOSPITAL_DEPTS.length; i++) if (HOSPITAL_DEPTS[i].code === c) return HOSPITAL_DEPTS[i].name;
  if (EXCLUDED_DEPT_CODES[c]) return EXCLUDED_DEPT_CODES[c];
  return '';
}
function deptCodeByName(name) {
  var n = String(name || '').trim();
  if (n === '') return '';
  for (var i=0; i<HOSPITAL_DEPTS.length; i++) if (HOSPITAL_DEPTS[i].name === n) return HOSPITAL_DEPTS[i].code;
  for (var c in EXCLUDED_DEPT_CODES) if (EXCLUDED_DEPT_CODES[c] === n) return c;
  return '';
}
// 当院の部署分類から外れている部署か
function isExcludedDept(name) {
  var c = deptCodeByName(name);
  return c !== '' && !!EXCLUDED_DEPT_CODES[c];
}
// 表示順: ①当院の部署（コード順） ②対象外の部署 ③不明な部署
function deptSortKey(name) {
  var c = deptCodeByName(name);
  if (c === '') return 'z9_' + name;
  if (EXCLUDED_DEPT_CODES[c]) return 'z5_' + c;
  return '1_' + c;
}
// 一覧・見出しに出す表示名
function deptLabel(name) {
  var c = deptCodeByName(name);
  if (c === '') return name;
  return c + ' ' + name + (EXCLUDED_DEPT_CODES[c] ? '（対象外）' : '');
}

// ==================== 集計の部署絞り込み ====================
var DEPT_NONE = '（部署未設定）';

// その職員の部署。勤務管理DBから取り込んだ部署CDを優先し、
// 無ければ職員マスタの部署名を使う。
function staffDept(staffId) {
  var ym = currentReportYm();
  var code = (ym && shiftDepts[ym]) ? shiftDepts[ym][staffId] : '';
  if (!code && shiftDepts.__latest) code = shiftDepts.__latest[staffId];
  var byCode = deptNameByCode(code);
  if (byCode !== '') return byCode;
  var st = getStaffById(staffId);
  var d = st && st.dept ? String(st.dept).trim() : '';
  return d === '' ? DEPT_NONE : d;
}

// 集計画面で選ばれている年月（部署CDの参照に使う）
function currentReportYm() {
  var ye = document.getElementById('rpt-year'), me = document.getElementById('rpt-month');
  if (!ye || !me || !ye.value || !me.value) return '';
  return ye.value + '-' + pad(parseInt(me.value, 10));
}
function getReportDept() {
  var el = document.getElementById('rpt-dept');
  return el ? el.value : '';
}
// 選んだ部署に含まれるか（空欄は全部署）
function matchReportDept(staffId) {
  var sel = getReportDept();
  return sel === '' || staffDept(staffId) === sel;
}

// 集計の対象になる職員ID（注文がある人＋勤務区分が入っている人）
function reportStaffIds(y, m) {
  var ym = y + '-' + pad(m);
  var month = shifts[ym] || {};
  // 子供が登録されている職員（保護者）だけを対象にする。
  // 勤務管理DBからは全職員の勤務が取り込まれるため、絞らないと
  // 保育園と関係のない職員まで並んでしまう。
  var isParent = {};
  for (var i=0; i<children.length; i++) if (children[i].staffId) isParent[children[i].staffId] = true;
  var idSet = {};
  var rows = staffMonthCostRows(y, m);
  for (var i=0; i<rows.length; i++) if (isParent[rows[i].staffId]) idSet[rows[i].staffId] = true;
  for (var sid in month) if (isParent[sid]) idSet[sid] = true;
  return Object.keys(idSet).sort();
}

// その月に食事の注文がある子供だけを返す（確定済みのみ）。
// 帳票に注文のない子供の空行が並ぶのを防ぐ。
function childrenWithOrders(y, m, list) {
  var src = list || children;
  var days = daysInMonth(y, m);
  var out = [];
  for (var i=0; i<src.length; i++) {
    var c = src[i], has = false;
    for (var d=1; d<=days && !has; d++) {
      var o = getCountedOrder(c.id, y, m, d);
      for (var k=0; k<MEAL_KEYS.length; k++) if (o[MEAL_KEYS[k]]) { has = true; break; }
    }
    if (has) out.push(c);
  }
  return out;
}

// 部署の一覧を作る。部署マスタの順（部署コード順）に並べ、
// 該当者がいない部署は出さない。
function populateReportDept(y, m) {
  var sel = document.getElementById('rpt-dept');
  if (!sel) return;
  var cur = sel.value;
  var ids = reportStaffIds(y, m);
  var counts = {};
  for (var i=0; i<ids.length; i++) {
    var d = staffDept(ids[i]);
    counts[d] = (counts[d] || 0) + 1;
  }
  var names = Object.keys(counts).sort(function(a, b) {
    if (a === DEPT_NONE) return 1;
    if (b === DEPT_NONE) return -1;
    var ka = deptSortKey(a), kb = deptSortKey(b);
    return ka < kb ? -1 : (ka > kb ? 1 : 0);
  });
  var html = '<option value="">全部署（' + ids.length + '名）</option>';
  for (var i=0; i<names.length; i++) {
    var n = names[i];
    html += '<option value="' + esc(n) + '">'
         +  esc(deptLabel(n) + '（' + counts[n] + '名）') + '</option>';
  }
  sel.innerHTML = html;
  // 前回選んでいた部署が残っていれば維持する
  sel.value = cur;
  if (sel.selectedIndex < 0) sel.value = '';
}

function buildShiftSection(y, m) {
  var days = daysInMonth(y, m);
  var all = reportStaffIds(y, m);
  var ids = [];
  for (var i=0; i<all.length; i++) if (matchReportDept(all[i])) ids.push(all[i]);
  var deptSel = getReportDept();
  var title = y+'年'+m+'月 職員別 勤務区分'
            + (deptSel ? '　<span style="font-size:0.85rem;font-weight:normal">【'+esc(deptSel)+'】</span>' : '');
  var html = '<div class="rpt-section"><h3>'+title+'</h3>';
  if (all.length === 0) {
    html += '<p class="help-text">勤務区分が取り込まれていません。'
         +  '「料金・勤務区分」タブで取り込むか、「勤務区分の手入力」で入力してください。</p></div>';
    return html;
  }
  if (ids.length === 0) {
    html += '<p class="help-text">'+esc(deptSel)+' に該当する職員がいません。</p></div>';
    return html;
  }
  html += '<p class="help-text">'+ids.length+'名を表示しています'
       +  (deptSel ? '（全'+all.length+'名中）' : '　／　部署ごとにまとめて表示しています') + '</p>';

  // 部署ごとにまとめる。部署名 → 職員ID の並び
  var groups = {}, order = [];
  for (var i=0; i<ids.length; i++) {
    var dp = staffDept(ids[i]);
    if (!groups[dp]) { groups[dp] = []; order.push(dp); }
    groups[dp].push(ids[i]);
  }
  // 部署コード順に並べる（部署マスタの順）
  order.sort(function(a, b) {
    if (a === DEPT_NONE) return 1;
    if (b === DEPT_NONE) return -1;
    var ka = deptSortKey(a), kb = deptSortKey(b);
    return ka < kb ? -1 : (ka > kb ? 1 : 0);
  });

  var ncol = 2 + days;
  html += '<div style="overflow-x:auto"><table class="rpt-table"><thead><tr><th>職員ID</th><th>氏名</th>';
  for (var d=1; d<=days; d++) {
    var dow = dayOfWeek(y,m,d);
    var bg = getHolidayName(y+'-'+pad(m)+'-'+pad(d)) ? 'background:#fff8e1;'
           : (dow===0 ? 'background:#fce4ec;' : (dow===6 ? 'background:#e8eaf6;' : ''));
    html += '<th style="'+bg+'">'+d+'<br><span style="font-size:0.7rem">'+WEEKDAYS[dow]+'</span></th>';
  }
  html += '</tr></thead><tbody>';
  for (var g=0; g<order.length; g++) {
    var dp = order[g];
    var members = groups[dp];
    // 部署の見出し行（部署コード＋部署名＋人数）
    var dcode = deptCodeByName(dp);
    var rowCls = 'dept-row' + (isExcludedDept(dp) ? ' dept-row-excluded' : '');
    html += '<tr class="'+rowCls+'"><td colspan="'+ncol+'" style="text-align:left;font-weight:bold">'
         +  (dcode ? '<span style="font-weight:normal;color:#666">'+esc(dcode)+'</span>　' : '')
         +  esc(dp)
         +  (isExcludedDept(dp) ? '<span style="font-weight:normal;font-size:0.75rem;color:#b26a00">（当院の部署分類の対象外）</span>' : '')
         +  '　<span style="font-weight:normal;font-size:0.8rem">（' + members.length + '名）</span></td></tr>';
    for (var i=0; i<members.length; i++) {
      var sid = members[i];
      var st = getStaffById(sid);
      html += '<tr><td>'+esc(sid)+'</td><td style="white-space:nowrap">'+esc(st?st.name:'')+'</td>';
      for (var d=1; d<=days; d++) {
        var v = getShift(sid, y, m, d);
        html += '<td style="font-size:0.7rem;padding:2px">'+esc(v)+'</td>';
      }
      html += '</tr>';
    }
  }
  html += '</tbody></table></div></div>';
  return html;
}

// 部署「保育園」の勤務表。Excelの各シート末尾に出るものと同じ内容。
function buildHoikuStaffShiftSection(y, m) {
  var days = daysInMonth(y, m);
  var deptName = getHoikuDeptName();
  var list = getHoikuShiftTargets();
  var byMembers = hoikuMembers.length > 0;
  if (list.length === 0) list = getHoikuDeptStaff().map(function(s) {
    return {id: s.id, name: s.name || s.id, role: '', fromMaster: true};
  });
  var title = byMembers ? '保育園の職員　勤務表' : '部署: '+esc(deptName)+'　勤務表';
  var html = '<div class="rpt-section"><h3>'+y+'年'+m+'月 '+title+'</h3>';
  if (list.length === 0) {
    html += '<p class="notice notice-warning">保育園の職員が設定されていません。<br>'
         +  '管理者モード →「<strong>保育園職員</strong>」タブで対象の職員を選んでください。</p></div>';
    return html;
  }
  html += '<p class="help-text">食事注文表Excelの出欠確認シートの一番下に、この内容が出ます。'
       +  '勤務は「保育園職員」タブの<strong>勤務入力</strong>で登録します。</p>';
  html += '<div style="overflow-x:auto"><table class="rpt-table"><thead><tr><th>職員ID</th><th>氏名</th>';
  for (var d=1; d<=days; d++) {
    var dow = dayOfWeek(y,m,d);
    var bg = getHolidayName(y+'-'+pad(m)+'-'+pad(d)) ? 'background:#fff8e1;'
           : (dow===0 ? 'background:#fce4ec;' : (dow===6 ? 'background:#e8eaf6;' : ''));
    html += '<th style="'+bg+'">'+d+'<br><span style="font-size:0.7rem">'+WEEKDAYS[dow]+'</span></th>';
  }
  html += '</tr></thead><tbody>';
  var anyShift = false;
  for (var i=0; i<list.length; i++) {
    var s = list[i];
    html += '<tr><td style="font-size:0.8rem">'
         +  (s.fromMaster ? esc(s.id) : '<span style="color:#999">個別</span>') + '</td>'
         +  '<td style="white-space:nowrap">'+esc(s.name)
         +  (s.role ? '<br><span style="font-size:0.7rem;color:#888">'+esc(s.role)+'</span>' : '')+'</td>';
    for (var d=1; d<=days; d++) {
      var v = getHoikuShift(s.id, y, m, d);
      if (!v && s.fromMaster) v = getShift(s.id, y, m, d);
      if (v) anyShift = true;
      html += '<td style="font-size:0.7rem;padding:2px">'+esc(v)+'</td>';
    }
    html += '</tr>';
  }
  html += '</tbody></table></div>';
  if (!anyShift) {
    html += '<p class="notice notice-warning">'+y+'年'+m+'月の勤務が入力されていません。'
         +  '管理者モード →「保育園職員」タブの「勤務入力」で入力してください。</p>';
  }
  html += '</div>';
  return html;
}

function runReport() {
  fetchAggregateData(runReportInner);
}

function runReportInner() {
  var y = parseInt(document.getElementById('rpt-year').value);
  var m = parseInt(document.getElementById('rpt-month').value);
  var days = daysInMonth(y, m);
  var totals = {b:0,s1:0,l:0,s2:0,d:0};
  var normalTotals = {b:0,s1:0,l:0,s2:0,d:0};
  var kizamiTotals = {b:0,s1:0,l:0,s2:0,d:0};
  var dailyData = [];
  var childRows = [];
  for (var d=1; d<=days; d++) {
    var dayT = {b:0,s1:0,l:0,s2:0,d:0};
    for (var i=0; i<children.length; i++) {
      var c = children[i];
      var o = getCountedOrder(c.id, y, m, d);
      for (var k=0; k<MEAL_KEYS.length; k++) {
        var mk = MEAL_KEYS[k];
        if (o[mk]) { dayT[mk]++; totals[mk]++;
          if (o[mk]==='normal') normalTotals[mk]++; else if (o[mk]==='kizami') kizamiTotals[mk]++;
        }
      }
    }
    dailyData.push({day:d, dow:dayOfWeek(y,m,d), t:dayT});
  }
  var rptKids = sortChildrenByAge(children, y, m);
  for (var i=0; i<rptKids.length; i++) {
    var c = rptKids[i]; var s = getStaffById(c.staffId);
    var ct = {b:0,s1:0,l:0,s2:0,d:0}; var cn = {b:0,s1:0,l:0,s2:0,d:0}; var ck = {b:0,s1:0,l:0,s2:0,d:0};
    for (var d=1; d<=days; d++) {
      var o = getCountedOrder(c.id, y, m, d);
      for (var k=0; k<MEAL_KEYS.length; k++) {
        var mk = MEAL_KEYS[k];
        if (o[mk]) { ct[mk]++; if(o[mk]==='normal') cn[mk]++; else ck[mk]++; }
      }
    }
    var total = 0; for (var k=0; k<MEAL_KEYS.length; k++) total += ct[MEAL_KEYS[k]];
    if (total > 0) childRows.push({childName:c.name, parentName:s?s.name:c.staffId, t:ct, n:cn, k:ck});
  }
  var totalAll = 0; for (var k=0; k<MEAL_KEYS.length; k++) totalAll += totals[MEAL_KEYS[k]];
  var html = '<div class="rpt-section"><h3>'+y+'年'+m+'月 月次合計</h3>';
  html += '<table class="rpt-table"><thead><tr><th>食事</th><th>普通食</th><th>きざみ食</th><th>合計</th></tr></thead><tbody>';
  for (var k=0; k<MEAL_KEYS.length; k++) {
    var mk = MEAL_KEYS[k];
    html += '<tr><td>'+MEAL_NAMES[mk]+'</td><td>'+normalTotals[mk]+'</td><td>'+kizamiTotals[mk]+'</td><td>'+totals[mk]+'</td></tr>';
  }
  html += '</tbody><tfoot><tr><td>合計</td>';
  var nAll=0, kAll=0; for (var k=0; k<MEAL_KEYS.length; k++) { nAll+=normalTotals[MEAL_KEYS[k]]; kAll+=kizamiTotals[MEAL_KEYS[k]]; }
  html += '<td>'+nAll+'</td><td>'+kAll+'</td><td>'+totalAll+'</td></tr></tfoot></table></div>';
  html += '<div class="rpt-section"><h3>子供別集計</h3>';
  html += '<table class="rpt-table"><thead><tr><th>子供名</th><th>保護者</th>';
  for (var k=0; k<MEAL_KEYS.length; k++) html += '<th>'+MEAL_NAMES[MEAL_KEYS[k]]+'</th>';
  html += '<th>合計</th></tr></thead><tbody>';
  for (var i=0; i<childRows.length; i++) {
    var cr = childRows[i];
    html += '<tr><td>'+esc(cr.childName)+'</td><td>'+esc(cr.parentName)+'</td>';
    var rowTotal = 0;
    for (var k=0; k<MEAL_KEYS.length; k++) {
      var mk = MEAL_KEYS[k]; var detail = '';
      if (cr.n[mk]>0 && cr.k[mk]>0) detail = cr.n[mk]+'普/'+cr.k[mk]+'き';
      else if (cr.k[mk]>0) detail = cr.t[mk]+'(き)'; else detail = ''+cr.t[mk];
      html += '<td>'+detail+'</td>'; rowTotal += cr.t[mk];
    }
    html += '<td>'+rowTotal+'</td></tr>';
  }
  html += '</tbody></table></div>';
  html += '<div class="rpt-section"><h3>日別内訳</h3>';
  html += '<table class="rpt-table"><thead><tr><th>日</th><th>曜</th>';
  for (var k=0; k<MEAL_KEYS.length; k++) html += '<th>'+MEAL_NAMES[MEAL_KEYS[k]]+'</th>';
  html += '<th>合計</th></tr></thead><tbody>';
  for (var i=0; i<dailyData.length; i++) {
    var dy = dailyData[i]; var ds = y+'-'+pad(m)+'-'+pad(dy.day);
    var hName = getHolidayName(ds); var label = WEEKDAYS[dy.dow];
    if (hName) label += '('+hName+')';
    var dayTotal = 0;
    html += '<tr><td>'+dy.day+'</td><td style="text-align:center">'+label+'</td>';
    for (var k=0; k<MEAL_KEYS.length; k++) { html += '<td>'+dy.t[MEAL_KEYS[k]]+'</td>'; dayTotal += dy.t[MEAL_KEYS[k]]; }
    html += '<td>'+dayTotal+'</td></tr>';
  }
  html += '</tbody></table></div>';
  populateReportDept(y, m);
  html += buildCostSection(y, m);
  html += buildShiftSection(y, m);
  html += buildHoikuStaffShiftSection(y, m);
  document.getElementById('rpt-result').innerHTML = html;
}

// 部署を変えたときは、取得済みのデータのまま描き直す（再取得はしない）
function onReportDeptChange() {
  if (!document.getElementById('rpt-result').innerHTML) return;
  runReportInner();
}

// ==================== HISTORY TAB ====================
function renderHistory() {
  populateHistoryFilters();
  var monthF = document.getElementById('hist-month-filter').value;
  var staffF = document.getElementById('hist-staff-filter').value;
  var tb = document.getElementById('history-list');
  var html = ''; var count = 0;
  for (var i=0; i<opHistory.length && count<200; i++) {
    var h = opHistory[i];
    if (monthF && h.yearMonth !== monthF) continue;
    if (staffF && h.staffId !== staffF) continue;
    html += '<tr>';
    html += '<td style="white-space:nowrap">'+esc(h.timestamp)+'</td>';
    html += '<td>'+esc(h.staffName)+'</td><td>'+esc(h.childName)+'</td>';
    html += '<td>'+esc(h.yearMonth)+'</td><td>'+esc(h.action)+'</td><td>'+esc(h.detail)+'</td>';
    html += '</tr>'; count++;
  }
  if (!html) html = '<tr><td colspan="6" style="text-align:center;color:#999">履歴なし</td></tr>';
  tb.innerHTML = html;
}

function populateHistoryFilters() {
  var monthSel = document.getElementById('hist-month-filter');
  var staffSel = document.getElementById('hist-staff-filter');
  var curMonth = monthSel.value, curStaff = staffSel.value;
  var months = {}, staffIds = {};
  for (var i=0; i<opHistory.length; i++) {
    months[opHistory[i].yearMonth] = true;
    staffIds[opHistory[i].staffId] = opHistory[i].staffName;
  }
  monthSel.innerHTML = '<option value="">全期間</option>';
  Object.keys(months).sort().reverse().forEach(function(ym) {
    var o = document.createElement('option'); o.value=ym; o.textContent=ym; monthSel.appendChild(o);
  });
  monthSel.value = curMonth;
  staffSel.innerHTML = '<option value="">全保護者</option>';
  Object.keys(staffIds).sort().forEach(function(id) {
    var o = document.createElement('option'); o.value=id; o.textContent=id+' '+staffIds[id]; staffSel.appendChild(o);
  });
  staffSel.value = curStaff;
}

// ==================== INITIALIZATION ====================
document.addEventListener('DOMContentLoaded', function() {
  loadData().then(function() {
    document.querySelectorAll('.tab-btn').forEach(function(btn) {
      btn.addEventListener('click', function() {
        // 管理者トグルなど data-tab を持たないボタンは対象外
        var t = this.getAttribute('data-tab');
        if (t) showTab(t);
      });
    });

    var todayInput = document.getElementById('today-date');
    todayInput.value = fmtDate(new Date());
    todayInput.addEventListener('change', renderToday);
    document.getElementById('today-prev').addEventListener('click', function() {
      var d = new Date(todayInput.value); d.setDate(d.getDate()-1); todayInput.value=fmtDate(d); renderToday();
    });
    document.getElementById('today-next').addEventListener('click', function() {
      var d = new Date(todayInput.value); d.setDate(d.getDate()+1); todayInput.value=fmtDate(d); renderToday();
    });
    document.getElementById('today-reset').addEventListener('click', function() {
      todayInput.value = fmtDate(new Date()); renderToday();
    });

    document.getElementById('order-year').addEventListener('change', renderOrderGrid);
    document.getElementById('order-month').addEventListener('change', renderOrderGrid);
    document.getElementById('order-staff').addEventListener('change', populateOrderChild);
    document.getElementById('order-child').addEventListener('change', renderOrderGrid);
    document.getElementById('bulk-shift-month').addEventListener('click', applyShiftToMonth);
    document.getElementById('bulk-lunch-swap').addEventListener('click', bulkSwapLunchType);
    document.getElementById('bulk-copy-prev').addEventListener('click', bulkCopyPrev);
    document.getElementById('bulk-clear').addEventListener('click', bulkClear);
    document.getElementById('order-confirm').addEventListener('click', confirmOrder);
    document.getElementById('order-edit').addEventListener('click', editOrder);
    document.getElementById('order-unconfirm').addEventListener('click', unconfirmOrder);

    document.getElementById('rpt-run').addEventListener('click', runReport);
    document.getElementById('rpt-dept').addEventListener('change', onReportDeptChange);
    document.getElementById('hdept-save').addEventListener('click', saveHoikuDeptSetting);
    document.getElementById('hm-dept').addEventListener('change', renderHoikuMemberUI);
    document.getElementById('hm-search').addEventListener('input', renderHoikuMemberUI);
    document.getElementById('hm-add-dept').addEventListener('click', addVisibleHoikuMembers);
    document.getElementById('hm-clear').addEventListener('click', clearHoikuMembers);
    document.getElementById('hsk-save').addEventListener('click', saveHoikuShiftKindsFromText);
    document.getElementById('hsk-default').addEventListener('click', fillDefaultHoikuShiftKinds);
    document.getElementById('hstaff-form').addEventListener('submit', submitHoikuStaff);
    document.getElementById('hss-year').addEventListener('change', renderHoikuShiftGrid);
    document.getElementById('hss-month').addEventListener('change', renderHoikuShiftGrid);
    document.getElementById('hss-bulk-weekday').addEventListener('click', hoikuShiftBulkWeekday);
    document.getElementById('hss-copy-prev').addEventListener('click', hoikuShiftCopyPrev);
    document.getElementById('hss-clear').addEventListener('click', hoikuShiftClear);
    document.getElementById('rpt-all-excel').addEventListener('click', function(){ fetchAggregateData(exportHoikuAllExcel); });
    document.getElementById('rpt-form-excel').addEventListener('click', function(){ fetchAggregateData(exportHoikuFormExcel); });
    document.getElementById('hadmin-toggle').addEventListener('click', toggleHoikuAdmin);
    document.getElementById('child-form').addEventListener('submit', submitChild);
    document.getElementById('child-staff-search').addEventListener('input', populateChildStaff);
    document.getElementById('price-save').addEventListener('click', savePrices);
    document.getElementById('price-default').addEventListener('click', fillDefaultPrices);
    document.getElementById('shiftdef-save').addEventListener('click', saveShiftDefs);
    document.getElementById('shiftdef-default').addEventListener('click', fillDefaultShiftDefs);
    document.getElementById('shiftdef-form').addEventListener('submit', addShiftDef);
    document.getElementById('shift-sync').addEventListener('click', syncShiftsFromDb);
    document.getElementById('shift-probe').addEventListener('click', probeShiftDb);
    document.getElementById('msh-staff-search').addEventListener('input', populateManualShiftStaff);
    document.getElementById('msh-staff').addEventListener('change', renderManualShiftGrid);
    document.getElementById('msh-year').addEventListener('change', renderManualShiftGrid);
    document.getElementById('msh-month').addEventListener('change', renderManualShiftGrid);
    document.getElementById('msh-bulk-weekday').addEventListener('click', manualShiftBulkWeekday);
    document.getElementById('msh-copy-prev').addEventListener('click', manualShiftCopyPrev);
    document.getElementById('msh-clear').addEventListener('click', manualShiftClear);
    document.getElementById('shift-csv-import').addEventListener('click', importShiftCsv);
    document.getElementById('shift-csv-export').addEventListener('click', exportShiftCsv);
    document.getElementById('shift-year').addEventListener('change', renderShiftPreview);
    document.getElementById('shift-month').addEventListener('change', renderShiftPreview);
    document.getElementById('hpw-save').addEventListener('click', function() {
      var pw = document.getElementById('hpw-input').value;
      if (!pw) { showToast('パスワードを入力してください'); return; }
      var next = {}; for (var k in hoikuConfig) next[k] = hoikuConfig[k];
      next.password = pw;
      saveHoikuConfig(next, function(err) {
        if (err) { alert('パスワードの保存に失敗しました: ' + err); return; }
        document.getElementById('hpw-input').value = '';
        renderHoikuPwStatus();
        showToast('保育園の管理者パスワードを設定しました');
      });
    });
    document.getElementById('hpw-clear').addEventListener('click', function() {
      if (!confirm('保育園の管理者パスワードを解除しますか？')) return;
      var next = {}; for (var k in hoikuConfig) next[k] = hoikuConfig[k];
      delete next.password;
      saveHoikuConfig(next, function(err) {
        if (err) { alert('パスワードの解除に失敗しました: ' + err); return; }
        renderHoikuPwStatus();
        showToast('パスワードを解除しました');
      });
    });
    var verEl = document.getElementById('app-version');
    if (verEl) verEl.textContent = 'ver ' + APP_VERSION;
    applyHoikuAdmin();
    document.getElementById('rpt-print').addEventListener('click', function() { window.print(); });

    document.getElementById('hist-month-filter').addEventListener('change', renderHistory);
    document.getElementById('hist-staff-filter').addEventListener('change', renderHistory);

    renderToday();
  }).catch(function(err) {
    document.getElementById('toast').textContent = 'データ読み込みエラー: ' + err.message;
    document.getElementById('toast').classList.add('show');
    document.getElementById('toast').style.opacity = '1';
  });
});
