/* Script Editor 0.3.0 前端：區塊庫｜任務｜細節 三欄編輯器（ui-kit 4.0.1）。
   資料模型與 se_core.py 相同（block / project / step）。每次修改都直接改 S.project，
   0.5 秒後自動送 /api/validate，問題標在對應的任務與步驟上。
   半成品可以儲存；匯出才要求沒有問題。 */
(function () {
  'use strict';

  /* ================================================================ 小工具 */
  var $ = function (s, root) { return (root || document).querySelector(s); };
  var $$ = function (s, root) { return Array.prototype.slice.call((root || document).querySelectorAll(s)); };
  var ic = function (n, s) { return window.TbIcons ? TbIcons.svg(n, { size: s || 16 }) : ''; };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function store(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* 無痕或封鎖儲存：只是記憶 */ } }
  function load(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  // 與後端 project_slug 相同：專案名 → 檔名
  function slug(name) { return String(name || '').replace(/[^A-Za-z0-9_-]+/g, '-').replace(/^-+|-+$/g, ''); }
  var SAFE_RE = /^[\x20\x23\x24\x27-\x3b\x3d\x3f-\x5d\x5f-\x7b\x7d\x7e]+$/;   // 同 se_core.SAFE_TEXT_RE
  var RESERVED_RE = /^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i;
  function nameProblem(name) {
    if (!name.trim()) return '請輸入名稱';
    if (!SAFE_RE.test(name)) return '請用 ASCII（不含 ! " % & < > ^ |）';
    if (!slug(name)) return '至少要有一個英文字母或數字';
    if (RESERVED_RE.test(slug(name))) return '和 Windows 保留名稱（CON、NUL、COM1…）衝突';
    return '';
  }

  /* ================================================================ API */
  function getJson(url) {
    return fetch(url, { cache: 'no-store' }).then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, error: { code: 'NETWORK', message: '本機服務沒有回應' } }; });
  }
  function post(url, body) {
    return fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Toolbox-Request': '1' },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.json(); })
      .catch(function () { return { ok: false, error: { code: 'NETWORK', message: '本機服務沒有回應' } }; });
  }
  function unwrap(res) {
    if (res && res.ok === true) return res.result;
    var e = new Error((res && res.error && (res.error.message || res.error.code)) || '服務沒有回應');
    e.code = res && res.error && res.error.code;
    e.detail = res && res.error && res.error.detail;
    throw e;
  }
  function download(name, text, type) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([text], { type: type || 'application/octet-stream' }));
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  /* ================================================================ 狀態 */
  var S = {
    presets: [], custom: [], blocks: {},     // 區塊庫
    project: null,
    savedName: '',     // 伺服器上的名稱（'' = 還沒存過）
    baseJson: '',      // 上次開啟/儲存時的內容（判斷有沒有改過）
    sel: { kind: 'project' },
    folded: new Set(), // 收合的任務（物件參照，排序後也跟著走）
    lib: '*', q: '',
    issues: [], checked: false, checkFailed: false, vseq: 0, vtimer: 0
  };
  function defaultProject() {
    return { name: '', title: '', requireAdmin: true, runAll: true, bundleRoot: 'auto', logFile: '',
             tasks: [{ name: 'Task 1', steps: [] }] };
  }
  function normalize(p) {
    var d = { name: '', title: '', requireAdmin: true, runAll: true, bundleRoot: 'auto', logFile: '' };
    p = (p && typeof p === 'object') ? p : {};
    Object.keys(d).forEach(function (k) { if (p[k] === undefined) p[k] = d[k]; });
    if (!Array.isArray(p.tasks)) p.tasks = [];
    p.tasks.forEach(function (t) { if (!Array.isArray(t.steps)) t.steps = []; });
    return p;
  }
  function dirty() { return JSON.stringify(S.project) !== S.baseJson; }
  function projLabel() { return S.project.name || '未命名'; }
  function blockOf(id) { return S.blocks[id] || null; }
  function setProject(p, savedName) {
    S.project = normalize(p);
    S.savedName = savedName || '';
    S.baseJson = JSON.stringify(S.project);
    S.sel = { kind: 'project' };
    S.folded = new Set();
    S.issues = []; S.checked = false;
    renderAll();
    validateSoon(0);
    $('#tasksCol').scrollTop = 0;
  }
  // keepInsp: 正在細節面板打字時不重畫面板（避免游標跳掉）
  function changed(keepInsp) {
    renderProjCard(); renderTasks(); renderState();
    if (!keepInsp) renderInsp();
    validateSoon();
  }

  /* ================================================================ 自動檢查 */
  function stripPrefix(x) {
    var m = String(x.message || '');
    if (x.step != null) m = m.replace(/^.* \/ step \d+: /, '');
    else if (x.task != null) m = m.replace(/^Task(「.*?」| \d+): /, '');
    else if (x.field === 'status') m = m.replace(/^狀態列 \/ step (\d+): /, '狀態列第 $1 項：');
    return m;
  }
  function validateSoon(delay) {
    clearTimeout(S.vtimer);
    S.vtimer = setTimeout(validateNow, delay == null ? 500 : delay);
  }
  function validateNow() {
    clearTimeout(S.vtimer);
    var seq = ++S.vseq;
    return post('/api/validate', { project: S.project }).then(function (res) {
      if (seq !== S.vseq) return;
      if (!res || !res.ok) { S.checkFailed = true; renderState(); return; }
      S.checkFailed = false; S.checked = true;
      S.issues = (res.result.issues || []).map(function (x) {
        return { task: x.task, step: x.step, field: x.field, msg: stripPrefix(x) };
      });
      renderState(); renderTasks(); renderInspIssues();
    });
  }
  function issuesAt(ti, si) {   // si === undefined：任務本身；數字：那一步
    return S.issues.filter(function (x) {
      return x.task === ti && (si === undefined ? x.step == null : x.step === si);
    });
  }
  function projectIssues() { return S.issues.filter(function (x) { return x.task == null; }); }

  /* ================================================================ 區塊庫 */
  var libChips = null;
  function catOf(b) { return b.category || '一般'; }
  function refreshBlocks() {
    return getJson('/api/blocks').then(unwrap).then(function (r) {
      S.presets = r.presets || []; S.custom = r.custom || [];
      S.blocks = {};
      S.presets.concat(S.custom).forEach(function (b) { S.blocks[b.id] = b; });
      if (r.errors && r.errors.length) {
        tbToast('有 ' + r.errors.length + ' 個區塊檔讀不到：' + r.errors[0], { kind: 'warn', ttl: 8000 });
      }
      renderChips(); renderLib();
    });
  }
  function renderChips() {
    var cats = [], all = S.presets.concat(S.custom);
    all.forEach(function (b) { if (cats.indexOf(catOf(b)) < 0) cats.push(catOf(b)); });
    if (S.lib !== '*' && S.lib !== '@custom' && cats.indexOf(S.lib) < 0) S.lib = '*';
    var html = '<button type="button" class="tb-chip" data-value="*">全部</button>';
    // 自訂區塊分散在不同分類時，多一個「全部自訂」；都在「自訂」分類就不用重複
    var showCustom = S.custom.length && !S.custom.every(function (b) { return catOf(b) === '自訂'; });
    if (!showCustom && S.lib === '@custom') S.lib = '*';
    if (showCustom) html += '<button type="button" class="tb-chip" data-value="@custom">全部自訂<span class="tb-chip__n">' + S.custom.length + '</span></button>';
    html += cats.map(function (c) {
      var n = all.filter(function (b) { return catOf(b) === c; }).length;
      return '<button type="button" class="tb-chip" data-value="' + esc(c) + '">' + esc(c) + '<span class="tb-chip__n">' + n + '</span></button>';
    }).join('');
    $('#libChips').innerHTML = html;
    if (!libChips) libChips = tbChips('#libChips', { mode: 'single', onChange: function (v) { S.lib = v[0] || '*'; renderLib(); } });
    libChips.set(S.lib === '*' ? [] : [S.lib]);
  }
  function renderLib() {
    var all = S.presets.concat(S.custom), cats = [], html = '', shown = 0;
    all.forEach(function (b) { if (cats.indexOf(catOf(b)) < 0) cats.push(catOf(b)); });
    cats.forEach(function (c) {
      if (S.lib !== '*' && S.lib !== '@custom' && S.lib !== c) return;
      var list = all.filter(function (b) {
        if (catOf(b) !== c) return false;
        if (S.lib === '@custom' && b._src !== 'custom') return false;
        return !S.q || (b.name + ' ' + b.id + ' ' + (b.desc || '') + ' ' + c).toLowerCase().indexOf(S.q) >= 0;
      });
      if (!list.length) return;
      html += '<div class="se-libcat">' + esc(c) + '<span class="tb-spacer"></span>' + list.length + '</div>';
      list.forEach(function (b) {
        shown++;
        var t = [];
        if (b._src === 'custom') t.push(['自訂', 'custom']);
        if (b.needsBundle) t.push(['工具包', '']);
        if (b.raw) t.push(['批次行', '']);
        if (b.restarts) t.push(['重開機', 'warn']);
        html += '<div class="se-libitem" draggable="true" data-bid="' + esc(b.id) + '" title="' + esc((b.desc ? b.desc + '\n' : '') + b.id) + '">' +
          '<span class="se-libitem__name">' + esc(b.name) + '</span>' +
          '<span class="se-libitem__acts">' + t.map(tag).join('') +
          (b._src === 'custom' ? '<button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm se-libitem__add" data-edit title="編輯自訂區塊" aria-label="編輯 ' + esc(b.name) + '">' + ic('pencil', 14) + '</button>' : '') +
          '<button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm se-libitem__add" data-add title="加到選取的任務" aria-label="加入 ' + esc(b.name) + '">' + ic('plus', 14) + '</button></span>' +
          '</div>';
      });
    });
    $('#libList').innerHTML = html || '<div class="tb-empty">沒有符合的區塊</div>';
    $('#libCount').textContent = shown + ' 個';
  }
  function targetTask() {
    var ts = S.project.tasks;
    if (S.sel.kind !== 'project' && ts[S.sel.ti]) return S.sel.ti;
    if (!ts.length) { ts.push({ name: 'Task 1', steps: [] }); }
    return 0;
  }
  function addStep(ti, bid, at) {
    var steps = S.project.tasks[ti].steps;
    var idx = at == null ? steps.length : at;
    steps.splice(idx, 0, { block: bid });
    S.folded.delete(S.project.tasks[ti]);
    S.sel = { kind: 'step', ti: ti, si: idx };
    changed();
  }

  /* ================================================================ 任務 */
  function taskKeys() {   // 同 se_core.task_keys：有字母用字母，其餘依序 1, 2, 3…
    var n = 0;
    return S.project.tasks.map(function (t) {
      var k = String(t.key || '').trim().toUpperCase();
      if (k) return k;
      n += 1; return String(n);
    });
  }
  function stepParams(s, b) {
    return ((b && b.params) || []).map(function (p) {
      var ov = (s.params || {})[p.name] || {};
      return { name: p.name, mode: ov.mode || p.mode || 'ask',
               value: ov.value != null ? ov.value : (p.value || ''),
               prompt: ov.prompt || p.prompt || p.name,
               def: ov.default != null ? ov.default : (p.default || ''),
               uppercase: ov.uppercase != null ? ov.uppercase : !!p.uppercase,
               minLength: ov.minLength != null ? ov.minLength : p.minLength,
               maxLength: ov.maxLength != null ? ov.maxLength : p.maxLength };
    });
  }
  function argLine(s, b) {
    return stepParams(s, b).map(function (p) {
      if (p.mode === 'fixed') return /[\\/]/.test(p.value) ? p.value.split(/[\\/]/).pop() : p.value;
      return '‹' + p.name + '›';
    }).filter(Boolean).join('  ');
  }
  function flags(s, b) {
    var f = [];
    if (!b) return [['找不到區塊', 'warn']];
    if (b.raw) f.push(['批次行', '']);
    stepParams(s, b).forEach(function (p) { if (p.mode === 'ask') f.push(['詢問 ' + p.name, 'custom']); });
    if (s.loop) f.push([s.loop.mode === 'times' ? '重複 ' + s.loop.times + ' 次' : '重複 ' + s.loop.minutes + ' 分', '']);
    if (s.onFail === 'continue') f.push(['失敗也繼續', '']); else if (s.onFail === 'ask') f.push(['失敗時詢問', '']);
    if (s.confirm) f.push(['執行前確認', '']);
    if (s.askAfter) f.push(['成功後問', '']);
    if (b.restarts) f.push(['重開機', 'warn']);
    return f;
  }
  function tag(t) { return '<span class="se-tag' + (t[1] ? ' se-tag--' + t[1] : '') + '">' + esc(t[0]) + '</span>'; }

  function renderProjCard() {
    var p = S.project;
    $('#pcTitle').textContent = p.title || p.name || '未命名專案';
    var m = [];
    if (p.requireAdmin) m.push(['需要系統管理員', '']);
    m.push([p.runAll ? '主選單有 [A] 全部執行' : '沒有全部執行', '']);
    if (p.statusSteps && p.statusSteps.length) m.push(['狀態列 ' + p.statusSteps.length + ' 項', '']);
    m.push([(p.bundleRoot || 'auto') === 'auto' ? '工具包：自動尋找' : '工具包：' + p.bundleRoot, '']);
    m.push([p.logFile ? 'Log：' + p.logFile : 'Log：腳本同資料夾', '']);
    var pi = projectIssues().length;
    if (pi) m.unshift([pi + ' 個專案設定問題', 'warn']);
    $('#pcMeta').innerHTML = m.map(tag).join('');
    $('#projCard').classList.toggle('is-sel', S.sel.kind === 'project');
  }
  function renderTasks() {
    var tasks = S.project.tasks, ks = taskKeys(), group = '', html = '';
    if (!tasks.length) {
      html = '<div class="se-empty"><b>還沒有任務</b>每個任務就是匯出腳本主選單的一項。按下面的「新增任務」，再從左邊把區塊拖進來。</div>';
    }
    tasks.forEach(function (t, ti) {
      if (t.group && t.group !== group) html += '<div class="se-group">' + esc(t.group) + '</div>';
      group = t.group || group;
      var sel = S.sel.kind === 'task' && S.sel.ti === ti;
      var iss = issuesAt(ti).length, stepIss = S.issues.filter(function (x) { return x.task === ti && x.step != null; }).length;
      var folded = S.folded.has(t);
      html += '<div class="tb-card se-task' + (sel ? ' is-sel' : '') + (folded ? ' is-folded' : '') + '" data-ti="' + ti + '">' +
        '<div class="se-task__head">' +
        '<button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm se-task__fold" data-fold title="' + (folded ? '展開' : '收合') + '" aria-label="' + (folded ? '展開' : '收合') + '" aria-expanded="' + !folded + '">' + ic('chevron-down', 15) + '</button>' +
        '<span class="se-key' + (/^[A-Z]$/.test(ks[ti]) ? ' se-key--letter' : '') + '" title="主選單按鍵">' + esc(ks[ti]) + '</span>' +
        '<div class="se-task__title"><div class="se-task__name">' + esc(t.name || '（沒有名稱）') + '</div>' + (t.desc ? '<div class="se-task__desc">' + esc(t.desc) + '</div>' : '') + '</div>' +
        '<span class="se-task__badges">' + (iss || stepIss ? '<span class="se-tag se-tag--warn">' + ic('triangle-alert', 11) + ' ' + (iss + stepIss) + ' 個問題</span>' : '') +
        (t.restarts ? tag(['重開機', 'warn']) : '') + (t.requireFiles ? tag(['檢查 ' + t.requireFiles.length + ' 個檔', '']) : '') +
        '<span class="se-tag">' + t.steps.length + ' 步</span></span>' +
        '<span class="se-task__acts"><button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" data-tmove="-1" title="上移" aria-label="上移"' + (ti === 0 ? ' disabled' : '') + '>' + ic('arrow-up', 14) + '</button>' +
        '<button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" data-tmove="1" title="下移" aria-label="下移"' + (ti === tasks.length - 1 ? ' disabled' : '') + '>' + ic('arrow-down', 14) + '</button>' +
        '<button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" data-tcopy title="複製任務" aria-label="複製任務">' + ic('copy', 14) + '</button>' +
        '<button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" data-tdel title="刪除任務" aria-label="刪除任務">' + ic('trash-2', 14) + '</button></span></div>' +
        '<div class="se-steps" data-ti="' + ti + '">' + t.steps.map(function (s, si) {
          var b = blockOf(s.block), a = b ? argLine(s, b) : '', has = issuesAt(ti, si).length;
          var ssel = S.sel.kind === 'step' && S.sel.ti === ti && S.sel.si === si;
          return '<div class="tb-sort-item se-step' + (ssel ? ' is-sel' : '') + (has ? ' has-issue' : '') + '" data-id="' + ti + ':' + si + '" data-si="' + si + '">' +
            '<span class="tb-sort-item__handle">' + ic('grip-vertical', 14) + '</span><span class="se-step__idx">' + (si + 1) + '</span>' +
            '<div class="tb-sort-item__main"><div class="se-step__name">' + esc(b ? b.name : '?' + s.block) +
            (has ? ' <span class="se-warnicon" title="' + esc(issuesAt(ti, si)[0].msg) + '">' + ic('triangle-alert', 12) + '</span>' : '') + '</div>' +
            (a ? '<div class="se-step__args">' + esc(a) + '</div>' : '') + '</div>' +
            '<span class="se-step__flags">' + flags(s, b).map(tag).join('') + '</span>' +
            '<span class="tb-sort-item__btns"><button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" data-tb-remove title="移除步驟" aria-label="移除步驟">' + ic('x', 14) + '</button></span></div>';
        }).join('') + '</div>' +
        '<div class="se-dropend" data-ti="' + ti + '">' + (t.steps.length ? '把區塊拖到這裡，加在最後' : '這個任務還沒有步驟：從左邊拖一個區塊進來') + '</div></div>';
    });
    $('#taskList').innerHTML = html;
    $('#taskCount').textContent = tasks.length + ' 個（匯出後主選單的每一項）';
    $$('.se-steps', $('#taskList')).forEach(function (l) {
      var ti = +l.dataset.ti;
      tbSortable(l, {
        group: 'steps',
        acceptExternal: function (dt) { return Array.prototype.indexOf.call(dt.types, 'text/se-block') >= 0; },
        onExternalDrop: function (dt, idx) { addStep(ti, dt.getData('text/se-block'), idx); },
        beforeRemove: function (it) { removeStep(ti, +it.dataset.si); return false; },
        onChange: function (order, info) {
          if (info.removed) return;
          var all = {};
          S.project.tasks.forEach(function (t, i) { t.steps.forEach(function (s, j) { all[i + ':' + j] = s; }); });
          var moved = all[info.id];
          var next = order.map(function (k) { return all[k]; });
          if (info.from === 'other') {
            var f = info.id.split(':');
            S.project.tasks[+f[0]].steps.splice(+f[1], 1);
          }
          S.project.tasks[ti].steps = next;
          S.sel = { kind: 'step', ti: ti, si: next.indexOf(moved) };
          setTimeout(function () { changed(); }, 0);
        }
      });
    });
  }
  // 拖到任務最下面的虛線框：區塊從區塊庫來＝加在最後；步驟從別處拖來＝搬到最後
  function dropKind(dt) {
    var types = Array.prototype.slice.call(dt.types || []);
    if (types.indexOf('text/se-block') >= 0) return 'block';
    if (types.indexOf('application/x-tb-sort') >= 0) return 'step';
    return '';
  }
  $('#taskList').addEventListener('dragover', function (e) {
    var z = e.target.closest('.se-dropend'); if (!z || !dropKind(e.dataTransfer)) return;
    e.preventDefault(); z.classList.add('is-over');
  });
  $('#taskList').addEventListener('dragleave', function (e) {
    var z = e.target.closest('.se-dropend'); if (z && !z.contains(e.relatedTarget)) z.classList.remove('is-over');
  });
  $('#taskList').addEventListener('drop', function (e) {
    var z = e.target.closest('.se-dropend'); if (!z) return;
    var kind = dropKind(e.dataTransfer); if (!kind) return;
    e.preventDefault(); z.classList.remove('is-over');
    var ti = +z.dataset.ti;
    if (kind === 'block') return addStep(ti, e.dataTransfer.getData('text/se-block'));
    var id = e.dataTransfer.getData('application/x-tb-sort').split(':');
    var fti = +id[0], fsi = +id[1], src = S.project.tasks[fti];
    if (!src || !src.steps[fsi]) return;
    var s = src.steps.splice(fsi, 1)[0];
    S.project.tasks[ti].steps.push(s);
    S.sel = { kind: 'step', ti: ti, si: S.project.tasks[ti].steps.length - 1 };
    changed();
  });
  function removeStep(ti, si) {
    var t = S.project.tasks[ti], s = t.steps.splice(si, 1)[0], b = blockOf(s.block);
    if (S.sel.kind === 'step' && S.sel.ti === ti) S.sel = { kind: 'task', ti: ti };
    changed();
    tbToast('已移除「' + (b ? b.name : s.block) + '」', { kind: 'info', ttl: 6000, action: { label: '復原', onClick: function () {
      var at = S.project.tasks.indexOf(t); if (at < 0) return;
      t.steps.splice(Math.min(si, t.steps.length), 0, s);
      S.sel = { kind: 'step', ti: at, si: Math.min(si, t.steps.length - 1) }; changed();
    } } });
  }
  function deleteTask(ti) {
    var t = S.project.tasks[ti];
    var go = t.steps.length
      ? tbConfirm({ title: '刪除任務', message: '刪除「' + (t.name || '') + '」和它的 ' + t.steps.length + ' 個步驟？刪除後可以按「復原」。', accept: '刪除', danger: true })
      : Promise.resolve(true);
    go.then(function (ok) {
      if (!ok) return;
      var at = S.project.tasks.indexOf(t); if (at < 0) return;
      S.project.tasks.splice(at, 1);
      S.sel = { kind: 'project' };
      changed();
      tbToast('已刪除任務「' + (t.name || '') + '」', { kind: 'info', ttl: 6000, action: { label: '復原', onClick: function () {
        S.project.tasks.splice(Math.min(at, S.project.tasks.length), 0, t);
        S.sel = { kind: 'task', ti: S.project.tasks.indexOf(t) }; changed();
      } } });
    });
  }
  $('#taskList').addEventListener('click', function (e) {
    var card = e.target.closest('.se-task'); if (!card) return;
    var ti = +card.dataset.ti, tasks = S.project.tasks, t = tasks[ti];
    if (e.target.closest('[data-fold]')) { if (S.folded.has(t)) S.folded.delete(t); else S.folded.add(t); renderTasks(); syncFoldAll(); return; }
    var mv = e.target.closest('[data-tmove]');
    if (mv) {
      var to = ti + +mv.dataset.tmove;
      if (to < 0 || to >= tasks.length) return;
      tasks.splice(to, 0, tasks.splice(ti, 1)[0]);
      S.sel = { kind: 'task', ti: to }; changed();
      return;
    }
    if (e.target.closest('[data-tcopy]')) {
      var c = clone(t); c.name = (t.name || 'Task') + ' copy'; delete c.key;
      tasks.splice(ti + 1, 0, c); S.sel = { kind: 'task', ti: ti + 1 }; changed();
      return;
    }
    if (e.target.closest('[data-tdel]')) return deleteTask(ti);
    var st = e.target.closest('.se-step');
    if (st && !e.target.closest('button')) return select({ kind: 'step', ti: ti, si: +st.dataset.si });
    if (e.target.closest('.se-task__head') && !e.target.closest('button')) return select({ kind: 'task', ti: ti });
  });
  function syncFoldAll() {
    var any = S.project.tasks.some(function (t) { return !S.folded.has(t); });
    $('#foldAll').innerHTML = ic(any ? 'chevron-up' : 'chevron-down', 15) + (any ? '全部收合' : '全部展開');
  }

  /* ================================================================ 細節面板 */
  function select(sel) {
    S.sel = sel;
    renderTasks(); renderProjCard(); renderInsp();
    if (window.innerWidth <= 900) $('#shell').classList.add('insp-open');
  }
  function crumb() {
    var h = '<button type="button" data-go="project">' + ic('settings', 13) + ' 專案</button>';
    var t = S.project.tasks[S.sel.ti];
    if (S.sel.kind !== 'project' && t) h += ic('chevron-right', 13) + (S.sel.kind === 'task' ? '<b>' + esc(t.name || '任務 ' + (S.sel.ti + 1)) + '</b>' : '<button type="button" data-go="task">' + esc(t.name || '任務 ' + (S.sel.ti + 1)) + '</button>');
    if (S.sel.kind === 'step') h += ic('chevron-right', 13) + '<b>步驟 ' + (S.sel.si + 1) + '</b>';
    h += '<span class="tb-spacer"></span><button type="button" class="se-drawer-x" data-close-drawer title="關閉" aria-label="關閉">' + ic('x', 14) + '</button>';
    $('#crumb').innerHTML = h;
  }
  $('#crumb').addEventListener('click', function (e) {
    var g = e.target.closest('[data-go]');
    if (g) select(g.dataset.go === 'project' ? { kind: 'project' } : { kind: 'task', ti: S.sel.ti });
  });
  function sw(id, label, sub, on) {
    return '<label class="se-switchrow"><span>' + esc(label) + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>' +
      '<span class="tb-switch"><input type="checkbox" id="' + id + '"' + (on ? ' checked' : '') + '></span></label>';
  }
  function fld(label, inner, hint) {
    return '<label class="tb-field"><span class="tb-field__label">' + label + '</span>' + inner + (hint ? '<span class="tb-field__hint">' + hint + '</span>' : '') + '</label>';
  }
  function fldDiv(label, inner, hint) {   // 裡面是按鈕群組時不能用 <label>（點標籤會觸發第一顆按鈕）
    return '<div class="tb-field"><span class="tb-field__label">' + label + '</span>' + inner + (hint ? '<span class="tb-field__hint">' + hint + '</span>' : '') + '</div>';
  }
  function seg(id, opts, cur) {
    return '<div class="tb-seg" role="group" id="' + id + '">' + opts.map(function (o) {
      return '<button type="button" class="tb-seg__btn" aria-pressed="' + (o[0] === cur) + '" data-v="' + o[0] + '">' + o[1] + '</button>';
    }).join('') + '</div>';
  }
  function onSeg(el, fn) {
    if (!el) return;
    el.addEventListener('click', function (e) {
      var b = e.target.closest('.tb-seg__btn'); if (!b) return;
      $$('.tb-seg__btn', el).forEach(function (x) { x.setAttribute('aria-pressed', x === b ? 'true' : 'false'); });
      fn(b.dataset.v);
    });
  }
  function onInput(id, fn) { var el = document.getElementById(id); if (el) el.addEventListener('input', function () { fn(el.value); changed(true); }); }
  function onCheck(id, fn) { var el = document.getElementById(id); if (el) el.addEventListener('change', function () { fn(el.checked); changed(true); }); }
  function issueBoxHtml(list) {
    return list.map(function (x) {
      return '<div class="tb-callout tb-callout--warn">' + ic('triangle-alert') + '<div>' + esc(x.msg) +
        (x.field === 'name' ? ' <button type="button" class="tb-btn tb-btn--sm" data-act="name">取名</button>' : '') + '</div></div>';
    }).join('');
  }
  function currentIssues() {
    if (S.sel.kind === 'step') return issuesAt(S.sel.ti, S.sel.si);
    if (S.sel.kind === 'task') return issuesAt(S.sel.ti);
    return projectIssues();
  }
  function renderInspIssues() {
    var box = $('#inspIssues'); if (!box) return;
    box.innerHTML = issueBoxHtml(currentIssues());
    box.hidden = !box.innerHTML;
  }
  function intOrNull(v) { var n = parseInt(v, 10); return isNaN(n) ? null : n; }

  function renderInsp() {
    var t = S.project.tasks[S.sel.ti];
    if (S.sel.kind !== 'project' && !t) S.sel = { kind: 'project' };
    if (S.sel.kind === 'step' && !t.steps[S.sel.si]) S.sel = { kind: 'task', ti: S.sel.ti };
    crumb();
    var body = $('#inspBody');
    body.innerHTML = '<div class="se-issuebox" id="inspIssues"></div>' +
      (S.sel.kind === 'step' ? stepPanelHtml() : S.sel.kind === 'task' ? taskPanelHtml() : projectPanelHtml());
    renderInspIssues();
    if (S.sel.kind === 'step') bindStepPanel(); else if (S.sel.kind === 'task') bindTaskPanel(); else bindProjectPanel();
    TbIcons.render(body);
  }
  $('#inspBody').addEventListener('click', function (e) { if (e.target.closest('[data-act="name"]')) openSaveDlg(S.savedName ? 'rename' : 'save'); });

  /* ---------- 步驟 */
  function stepPanelHtml() {
    var s = S.project.tasks[S.sel.ti].steps[S.sel.si], b = blockOf(s.block);
    if (!b) return '<div class="tb-callout tb-callout--warn">' + ic('triangle-alert') + '<div>找不到區塊「' + esc(s.block) + '」。可能是自訂區塊被刪掉了，請刪除這一步或重新建立同 id 的區塊。</div></div>';
    var h = '<div class="se-blockcard"><div class="se-blockcard__main"><div class="se-blockcard__name">' + esc(b.name) + ' ' + (b._src === 'custom' ? tag(['自訂', 'custom']) : '') + '</div>' +
      '<div class="tb-small tb-muted">' + esc(b.desc || '') + '</div>' +
      '<div class="se-blockcard__cmd">' + esc(b.cmd || (b.raw || []).slice(0, 3).join(' ⏎ ')) + '</div></div>' +
      (b._src === 'custom' ? '<button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" id="spEditBlock" title="編輯這個自訂區塊" aria-label="編輯這個自訂區塊">' + ic('pencil', 14) + '</button>' : '') + '</div>';
    var ps = stepParams(s, b);
    if (ps.length) {
      h += '<div class="se-sec"><h3 class="tb-section-title">參數</h3>' + ps.map(function (p, i) {
        return '<div class="se-param" data-pi="' + i + '"><div class="se-param__head"><b>' + esc(p.name) + '</b><span class="tb-muted tb-small">' + esc(p.prompt) + '</span>' +
          seg('spMode' + i, [['ask', '執行時詢問'], ['fixed', '固定值']], p.mode) + '</div>' +
          (p.mode === 'fixed'
            ? '<input class="tb-input tb-input--mono" data-k="value" value="' + esc(p.value) + '" placeholder="固定值" aria-label="' + esc(p.name) + ' 固定值" spellcheck="false">'
            : '<input class="tb-input tb-input--mono" data-k="default" value="' + esc(p.def) + '" placeholder="預設值（操作員可以直接按 Enter）" aria-label="' + esc(p.name) + ' 預設值" spellcheck="false">') +
          '<div class="se-param__more"><label class="tb-check"><input type="checkbox" data-k="uppercase"' + (p.uppercase ? ' checked' : '') + '> 轉大寫</label><span>長度</span>' +
          '<input class="tb-input tb-input--mono" type="number" min="0" max="256" data-k="minLength" value="' + esc(p.minLength == null ? '' : p.minLength) + '" placeholder="最短" aria-label="最短長度">–' +
          '<input class="tb-input tb-input--mono" type="number" min="0" max="256" data-k="maxLength" value="' + esc(p.maxLength == null ? '' : p.maxLength) + '" placeholder="最長" aria-label="最長長度"></div></div>';
      }).join('') + '</div>';
    }
    if (b.raw) {
      return h + '<div class="tb-callout">' + ic('info') + '<div>批次行區塊會原樣展開，不檢查結束碼；失敗處理和重複設定不適用。</div></div>';
    }
    var lm = s.loop ? s.loop.mode : '';
    var brc = (Array.isArray(b.expectRc) && b.expectRc.length ? b.expectRc : [0]).join(', ');
    h += '<div class="se-sec"><h3 class="tb-section-title">執行控制</h3>' +
      fldDiv('失敗時', seg('spFail', [['stop', '停止任務'], ['continue', '繼續下一步'], ['ask', '詢問操作員']], s.onFail || 'stop')) +
      fld('可接受的結束碼', '<input class="tb-input tb-input--mono" id="spRc" value="' + esc(Array.isArray(s.expectRc) ? s.expectRc.join(', ') : '') + '" placeholder="' + esc(brc) + '（區塊預設）">', '留空＝用區塊預設 ' + esc(brc) + '；填了只影響這一步，用逗號分隔') +
      sw('spConfirm', '執行前確認', '操作員可以選擇略過這一步', !!s.confirm) +
      fld('成功後再問（選填）', '<input class="tb-input" id="spAsk" value="' + esc(s.askAfter || '') + '" placeholder="例如 Restart now?">', '回答 No 就不跑這個任務後面的步驟，任務仍算成功') +
      fldDiv('重複執行', seg('spLoop', [['', '不重複'], ['times', '固定次數'], ['duration', '持續時間']], lm) +
        '<div class="se-row" id="spLoopArgs" style="margin-top:6px"' + (lm ? '' : ' hidden') + '>' +
        '<input class="tb-input tb-input--mono se-num" type="number" id="spTimes" min="2" max="9999" value="' + ((s.loop && s.loop.times) || 3) + '"' + (lm === 'times' ? '' : ' hidden') + ' aria-label="次數"><span class="tb-small tb-muted" id="spTimesL"' + (lm === 'times' ? '' : ' hidden') + '>次</span>' +
        '<input class="tb-input tb-input--mono se-num" type="number" id="spMin" min="1" max="1440" value="' + ((s.loop && s.loop.minutes) || 10) + '"' + (lm === 'duration' ? '' : ' hidden') + ' aria-label="分鐘"><span class="tb-small tb-muted" id="spMinL"' + (lm === 'duration' ? '' : ' hidden') + '>分鐘</span>' +
        '<span class="tb-small tb-muted">，每次間隔</span><input class="tb-input tb-input--mono se-num" type="number" id="spDelay" min="0" max="3600" value="' + ((s.loop && s.loop.delaySec) || 0) + '" aria-label="間隔秒數"><span class="tb-small tb-muted">秒</span></div>') + '</div>';
    return h;
  }
  function bindStepPanel() {
    var s = S.project.tasks[S.sel.ti].steps[S.sel.si], b = blockOf(s.block);
    if (!b) return;
    var eb = $('#spEditBlock'); if (eb) eb.onclick = function () { openBlock(b.id); };
    $$('.se-param', $('#inspBody')).forEach(function (row) {
      var p = (b.params || [])[+row.dataset.pi]; if (!p) return;
      function ov() { s.params = s.params || {}; return (s.params[p.name] = s.params[p.name] || {}); }
      function tidy() { if (s.params && s.params[p.name] && !Object.keys(s.params[p.name]).length) delete s.params[p.name]; if (s.params && !Object.keys(s.params).length) delete s.params; }
      onSeg($('.tb-seg', row), function (v) { ov().mode = v; changed(); });
      $$('[data-k]', row).forEach(function (el) {
        el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', function () {
          var k = el.dataset.k, o = ov();
          if (el.type === 'checkbox') o[k] = el.checked;
          else if (el.type === 'number') { var n = intOrNull(el.value); if (n == null) delete o[k]; else o[k] = n; }
          else o[k] = el.value;
          tidy(); changed(true);
        });
      });
    });
    if (b.raw) return;
    onSeg($('#spFail'), function (v) { if (v === 'stop') delete s.onFail; else s.onFail = v; changed(true); });
    onInput('spRc', function (v) {
      var codes = v.split(',').map(function (x) { return x.trim(); }).filter(Boolean).map(function (x) { return /^-?\d+$/.test(x) ? +x : NaN; });
      if (!codes.length) delete s.expectRc; else s.expectRc = codes.every(function (c) { return !isNaN(c); }) ? codes : ['?'];
    });
    onCheck('spConfirm', function (v) { if (v) s.confirm = true; else delete s.confirm; });
    onInput('spAsk', function (v) { if (v.trim()) s.askAfter = v.trim(); else delete s.askAfter; });
    function syncLoop(mode) {
      if (!mode) { delete s.loop; }
      else s.loop = { mode: mode,
                      times: Math.max(2, intOrNull($('#spTimes').value) || 3),
                      minutes: Math.max(1, intOrNull($('#spMin').value) || 10),
                      delaySec: Math.max(0, intOrNull($('#spDelay').value) || 0) };
      $('#spLoopArgs').hidden = !mode;
      ['spTimes', 'spTimesL'].forEach(function (id) { document.getElementById(id).hidden = mode !== 'times'; });
      ['spMin', 'spMinL'].forEach(function (id) { document.getElementById(id).hidden = mode !== 'duration'; });
      changed(true);
    }
    onSeg($('#spLoop'), syncLoop);
    ['spTimes', 'spMin', 'spDelay'].forEach(function (id) {
      document.getElementById(id).addEventListener('input', function () { if (s.loop) syncLoop(s.loop.mode); });
    });
  }

  /* ---------- 任務 */
  function taskPanelHtml() {
    var t = S.project.tasks[S.sel.ti];
    var groups = [];
    S.project.tasks.forEach(function (x) { if (x.group && groups.indexOf(x.group) < 0) groups.push(x.group); });
    return '<div class="se-sec">' + fld('任務名稱（主選單文字，ASCII）', '<input class="tb-input" id="tpName" value="' + esc(t.name || '') + '">') +
      fld('選單說明（選填）', '<input class="tb-input" id="tpDesc" value="' + esc(t.desc || '') + '">') +
      '<div class="se-fgrid">' + fld('分組標題', '<input class="tb-input" id="tpGroup" value="' + esc(t.group || '') + '" list="grpList" placeholder="選填"><datalist id="grpList">' +
        groups.map(function (g) { return '<option value="' + esc(g) + '">'; }).join('') + '</datalist>', '和上一個任務不同時，選單先印這個標題') +
      fld('選單按鍵', '<input class="tb-input tb-input--mono" id="tpKey" maxlength="1" value="' + esc(t.key || '') + '" placeholder="自動編號">', '留空＝1, 2, 3…；或 B～Z') + '</div></div>' +
      '<div class="se-sec"><h3 class="tb-section-title">執行前檢查</h3>' +
      sw('tpTools', '檢查步驟用到的工具檔', '缺少 {TOOLS}\\xxx.exe 就列出並停止', !!t.checkTools) +
      fld('其他必要檔案（每行一個）', '<textarea class="tb-input tb-input--mono se-ta" id="tpFiles" rows="3" spellcheck="false" placeholder="{TOOLS}\\Tool64W.exe">' + esc((t.requireFiles || []).join('\n')) + '</textarea>', '可用 {TOOLS}、{BUNDLE}') +
      sw('tpBundleOpt', '找不到工具包時只略過需要它的步驟', '不算失敗，畫面顯示 [INFO]', !!t.bundleOptional) +
      sw('tpRestarts', '視窗版按鈕標「Restarts」', '沒開就依步驟自動判斷', t.restarts === true) + '</div>' +
      '<div class="tb-muted tb-small">共 ' + t.steps.length + ' 個步驟，點步驟可以改參數與失敗處理。</div>';
  }
  function bindTaskPanel() {
    var t = S.project.tasks[S.sel.ti];
    onInput('tpName', function (v) { t.name = v; crumb(); });
    onInput('tpDesc', function (v) { if (v) t.desc = v; else delete t.desc; });
    onInput('tpGroup', function (v) { if (v.trim()) t.group = v.trim(); else delete t.group; });
    onInput('tpKey', function (v) { v = v.trim().toUpperCase(); if (v) t.key = v; else delete t.key; });
    onInput('tpFiles', function (v) {
      var files = v.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean);
      if (files.length) t.requireFiles = files; else delete t.requireFiles;
    });
    onCheck('tpTools', function (v) { if (v) t.checkTools = true; else delete t.checkTools; });
    onCheck('tpBundleOpt', function (v) { if (v) t.bundleOptional = true; else delete t.bundleOptional; });
    onCheck('tpRestarts', function (v) { if (v) t.restarts = true; else delete t.restarts; });
  }

  /* ---------- 專案 */
  function statusEligible(b) { return b && !b.raw && !b.needsBundle; }
  function projectPanelHtml() {
    var p = S.project;
    var rows = (p.statusSteps || []).map(function (s, i) {
      var b = blockOf(s.block);
      var params = stepParams(s, b).map(function (pp) {
        var v = pp.mode === 'fixed' ? pp.value : pp.def;
        return '<input class="tb-input tb-input--mono" data-st="' + i + '" data-sp="' + esc(pp.name) + '" value="' + esc(v) + '" placeholder="' + esc(pp.name) + '" title="' + esc(pp.prompt) + '" aria-label="' + esc(pp.name) + '">';
      }).join('');
      return '<div class="se-statusrow"><span>' + esc(b ? b.name : '?' + s.block) + '</span>' + params +
        '<button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" data-st-del="' + i + '" title="移除" aria-label="移除">' + ic('x', 14) + '</button></div>';
    }).join('');
    var opts = S.presets.concat(S.custom).filter(statusEligible).map(function (b) {
      return '<option value="' + esc(b.id) + '">' + esc(b.name) + '</option>';
    }).join('');
    return '<div class="se-sec">' +
      fld('視窗標題（.bat 標題與選單頂端，ASCII）', '<input class="tb-input" id="ppTitle" value="' + esc(p.title || '') + '" placeholder="' + esc(p.name || 'My Tool') + '">', '空白＝用專案名稱') +
      sw('ppAdmin', '需要系統管理員權限', '執行時自動要求提升', !!p.requireAdmin) +
      sw('ppRunAll', '主選單加 [A] 全部執行', '依序跑完所有任務，失敗就停', !!p.runAll) +
      sw('ppSummary', '任務結束時列出每一步的結果', 'OK／FAILED／SKIPPED', p.summary !== false) + '</div>' +
      '<div class="se-sec"><h3 class="tb-section-title">工具包</h3>' +
      fld('根目錄', '<input class="tb-input tb-input--mono" id="ppRoot" value="' + esc(p.bundleRoot || 'auto') + '" spellcheck="false">', 'auto＝先找桌面、再找腳本所在資料夾，取名稱日期最新的') +
      '<div class="se-fgrid">' + fld('資料夾名稱（可用 *）', '<input class="tb-input tb-input--mono" id="ppFolder" value="' + esc(p.bundleFolder || '') + '" placeholder="ToolBundle_*" spellcheck="false">') +
      fld('工具所在子資料夾', '<input class="tb-input tb-input--mono" id="ppSub" value="' + esc(p.bundleSub != null ? p.bundleSub : 'win64') + '" placeholder="空白＝資料夾本身" spellcheck="false">') + '</div>' +
      fld('檢查檔（選填）', '<input class="tb-input tb-input--mono" id="ppCheck" value="' + esc(p.bundleCheck || '') + '" placeholder="Tool64W.exe" spellcheck="false">', '找到這個檔才算有效的工具包') + '</div>' +
      '<div class="se-sec"><h3 class="tb-section-title">主選單狀態列</h3><div class="tb-small tb-muted">每次畫主選單前先跑這些唯讀區塊，結果顯示在選單上方；視窗版顯示成狀態卡片（F5 重新讀取）。只能用不需要工具包的單行區塊，參數一律填死。</div>' +
      (rows || '<div class="tb-small tb-muted">（沒有狀態列）</div>') +
      '<div class="se-row"><select class="tb-select" id="ppStatusAdd" aria-label="選擇狀態列區塊">' + opts + '</select><button type="button" class="tb-btn tb-btn--sm" id="ppStatusAddBtn">' + ic('plus', 14) + '加入</button></div></div>' +
      '<div class="se-sec"><h3 class="tb-section-title">Log</h3>' +
      fld('Log 檔路徑', '<input class="tb-input tb-input--mono" id="ppLog" value="' + esc(p.logFile || '') + '" placeholder="空白＝腳本同資料夾的 ' + esc((slug(p.name) || 'tool') + '.log') + '" spellcheck="false">') + '</div>';
  }
  function bindProjectPanel() {
    var p = S.project;
    onInput('ppTitle', function (v) { p.title = v; });
    onCheck('ppAdmin', function (v) { p.requireAdmin = v; });
    onCheck('ppRunAll', function (v) { p.runAll = v; });
    onCheck('ppSummary', function (v) { if (v) delete p.summary; else p.summary = false; });
    onInput('ppRoot', function (v) { p.bundleRoot = v.trim() || 'auto'; });
    onInput('ppFolder', function (v) { v = v.trim(); if (v) p.bundleFolder = v; else delete p.bundleFolder; });
    onInput('ppSub', function (v) { p.bundleSub = v.trim(); });
    onInput('ppCheck', function (v) { v = v.trim(); if (v) p.bundleCheck = v; else delete p.bundleCheck; });
    onInput('ppLog', function (v) { p.logFile = v.trim(); });
    $('#ppStatusAddBtn').onclick = function () {
      var b = blockOf($('#ppStatusAdd').value); if (!b) return;
      var params = {};
      (b.params || []).forEach(function (pp) { params[pp.name] = { mode: 'fixed', value: pp.default || '' }; });
      (p.statusSteps = p.statusSteps || []).push(Object.keys(params).length ? { block: b.id, params: params } : { block: b.id });
      changed();
    };
    $$('[data-st-del]', $('#inspBody')).forEach(function (btn) {
      btn.onclick = function () {
        p.statusSteps.splice(+btn.dataset.stDel, 1);
        if (!p.statusSteps.length) delete p.statusSteps;
        changed();
      };
    });
    $$('[data-st]', $('#inspBody')).forEach(function (el) {
      el.addEventListener('input', function () {
        var s = p.statusSteps[+el.dataset.st];
        (s.params = s.params || {})[el.dataset.sp] = { mode: 'fixed', value: el.value };
        changed(true);
      });
    });
  }

  /* ================================================================ 頁首狀態 */
  var FMT_TXT = { bat: '匯出 .bat', gui: '匯出 GUI .bat', both: '匯出兩種' };
  function exportFmt() { var f = load('se.exportFormat'); return FMT_TXT[f] ? f : ''; }
  function renderState() {
    var d = dirty();
    $('#projName').textContent = projLabel();
    var st = $('#projState');
    if (d) { st.textContent = '未儲存'; st.className = 'tb-badge tb-badge--warn'; }
    else if (S.savedName) { st.textContent = '已儲存'; st.className = 'tb-badge tb-badge--ok'; }
    else { st.textContent = '新專案'; st.className = 'tb-badge'; }
    var b = $('#issuesBtn'), n = S.issues.length;
    if (S.checkFailed) { b.classList.remove('is-ok'); b.innerHTML = ic('circle-x') + '<span>無法檢查</span>'; }
    else if (!S.checked) { b.classList.remove('is-ok'); b.innerHTML = ic('loader') + '<span>檢查中…</span>'; }
    else { b.classList.toggle('is-ok', !n); b.innerHTML = ic(n ? 'triangle-alert' : 'circle-check') + '<span>' + (n ? n + ' 個問題' : '可以匯出') + '</span>'; }
    $('#exportTxt').textContent = FMT_TXT[exportFmt()] || '匯出…';
    document.title = (d ? '• ' : '') + projLabel() + ' — Script Editor';
  }
  function renderAll() { renderProjCard(); renderTasks(); renderInsp(); renderState(); syncFoldAll(); }

  /* ================================================================ 儲存、開啟、另存 */
  function saveAs(name, extra) {
    var proj = Object.assign({}, S.project, { name: name });
    return post('/api/project/save', Object.assign({ project: proj, originalName: S.savedName }, extra || {})).then(unwrap).then(function (r) {
      S.project.name = name;
      S.savedName = r.name;
      S.baseJson = JSON.stringify(S.project);
      renderState(); renderProjCard();
      tbToast('已儲存 ' + r.name + (r.issues ? '（還有 ' + r.issues + ' 個問題，匯出前要修好）' : ''), { kind: 'ok', ttl: r.issues ? 4500 : 2500 });
      return true;
    });
  }
  function save() {   // Ctrl+S／儲存鈕；回傳 Promise<是否存好>
    if (!S.savedName || !S.project.name) return openSaveDlg('save');
    return saveAs(S.project.name).catch(function (e) {
      if (e.code === 'NAME_TAKEN') return openSaveDlg('save', e.detail);
      tbToast('儲存失敗：' + e.message, { kind: 'danger' });
      return false;
    });
  }
  var saveCtx = null;
  function openSaveDlg(mode, conflict) {
    var titles = { save: '儲存專案', saveas: '另存新名稱', rename: '重新命名' };
    $('#saveTitle').textContent = titles[mode];
    $('#saveGo').textContent = mode === 'rename' ? '重新命名' : '儲存';
    var name = $('#saveName');
    name.value = mode === 'saveas' ? (S.project.name ? S.project.name + ' copy' : '') : S.project.name;
    saveCtx = { mode: mode, list: [], conflict: conflict || null };
    $('#saveErr').hidden = true;
    getJson('/api/projects').then(function (res) { if (saveCtx && res.ok) { saveCtx.list = res.result; checkSaveName(); } });
    checkSaveName();
    var d = tbDialog('#saveDlg');
    var p = d.open().then(function () { var ok = saveCtx && saveCtx.done; saveCtx = null; return !!ok; });
    setTimeout(function () { name.focus(); name.select(); }, 0);
    return p;
  }
  function isSelf(n) { return S.savedName && slug(S.savedName).toLowerCase() === slug(n).toLowerCase(); }
  function checkSaveName() {
    if (!saveCtx) return;
    var n = $('#saveName').value, f = slug(n), prob = nameProblem(n);
    $('#saveFile').textContent = (f || '?') + '.json';
    var clash = null;
    if (!prob && !(saveCtx.mode !== 'saveas' && isSelf(n)) && !(saveCtx.mode === 'saveas' && isSelf(n))) {
      saveCtx.list.forEach(function (it) { if (slug(it.name).toLowerCase() === f.toLowerCase()) clash = { name: it.name, file: slug(it.name) + '.json', tasks: it.tasks, updated: it.updated }; });
      if (!clash && saveCtx.conflict && slug(saveCtx.conflict.file.replace(/\.json$/i, '')).toLowerCase() === f.toLowerCase()) clash = saveCtx.conflict;
    }
    saveCtx.clash = clash;
    $('#saveWarn').hidden = !clash && !prob;
    $('#saveWarnTxt').innerHTML = prob ? esc(prob) : clash ? ('已經有專案 <b class="tb-mono">' + esc(clash.name || clash.file) + '</b>' +
      (clash.updated || clash.tasks != null ? '（' + [clash.updated, clash.tasks != null ? clash.tasks + ' 個任務' : ''].filter(Boolean).join('，') + '）' : '') +
      ' 存成同一個檔 <b class="tb-mono">' + esc(clash.file) + '</b>。<br>換個名字，或確定要覆蓋它。') : '';
    $('#saveOver').hidden = !clash;
    $('#saveGo').disabled = !!prob || !!clash;
  }
  $('#saveName').addEventListener('input', function () { $('#saveErr').hidden = true; checkSaveName(); });
  $('#saveName').addEventListener('keydown', function (e) { if (e.key === 'Enter' && !e.isComposing && !$('#saveGo').disabled) { e.preventDefault(); doSaveDlg(false); } });
  $('#saveGo').onclick = function () { doSaveDlg(false); };
  $('#saveOver').onclick = function () { doSaveDlg(true); };
  function doSaveDlg(overwrite) {
    if (!saveCtx) return;
    var ctx = saveCtx, name = $('#saveName').value.trim();
    if (nameProblem(name)) return;
    if (ctx.mode === 'rename' && !S.savedName) {   // 還沒存過：只改名字
      S.project.name = name; ctx.done = true; tbDialog('#saveDlg').close(); changed(); return;
    }
    var extra = { overwrite: overwrite === true };
    if (ctx.mode === 'rename') extra.renameFrom = S.savedName;
    var oldName = S.savedName;
    $('#saveGo').disabled = true; $('#saveOver').disabled = true;
    saveAs(name, extra).then(function () {
      ctx.done = true; tbDialog('#saveDlg').close();
      if (ctx.mode === 'rename' && oldName) tbToast('已改名為 ' + name, { kind: 'ok' });
      renderInsp(); validateSoon(0);
    }).catch(function (e) {
      if (e.code === 'NAME_TAKEN') { ctx.conflict = e.detail; checkSaveName(); return; }
      $('#saveErrTxt').textContent = e.message; $('#saveErr').hidden = false;
    }).then(function () { $('#saveOver').disabled = false; if (saveCtx) checkSaveName(); });
  }
  // 有未儲存的修改時：儲存／不儲存／取消；回傳 Promise<可以繼續>
  function askUnsaved(what) {
    if (!dirty()) return Promise.resolve(true);
    $('#unsavedTitle').textContent = projLabel() + ' 還沒儲存';
    $('#unsavedMsg').textContent = '要先儲存再' + what + '嗎？不儲存的話，這次的修改會不見。';
    return tbDialog('#unsavedDlg').open().then(function (v) {
      if (v === 'drop') return true;
      if (v === 'save') return save();
      return false;
    });
  }

  /* ---------- 開啟 */
  var openTabs = tbTabs('#openTabs');
  var openData = { mine: [], samples: [] };
  function openDlg(tab) {
    askUnsaved('開啟別的專案').then(function (go) {
      if (!go) return;
      $('#mineQ').value = '';
      Promise.all([getJson('/api/projects'), getJson('/api/samples')]).then(function (r) {
        openData.mine = r[0].ok ? r[0].result : [];
        openData.samples = r[1].ok ? r[1].result : [];
        if (!r[0].ok) tbToast('讀取專案清單失敗：' + ((r[0].error || {}).message || ''), { kind: 'danger' });
        renderOpenLists();
        openTabs.select(tab);
        tbDialog('#openDlg').open();
      });
    });
  }
  function renderOpenLists() {
    var q = $('#mineQ').value.trim().toLowerCase();
    var mine = openData.mine.filter(function (it) { return !q || (it.name + ' ' + (it.title || '')).toLowerCase().indexOf(q) >= 0; });
    $('#mineN').textContent = openData.mine.length;
    $('#sampleN').textContent = openData.samples.length;
    $('#mineList').innerHTML = mine.length ? mine.map(function (it) {
      var cur = S.savedName && slug(S.savedName).toLowerCase() === slug(it.name).toLowerCase();
      return '<div class="tb-list__item" data-open="' + esc(it.name) + '" tabindex="0" role="button"><span>' + ic('file-text') + '</span><div class="tb-list__main"><div class="tb-list__title tb-mono">' + esc(it.name) +
        (cur ? ' <span class="tb-badge tb-badge--accent">目前</span>' : '') + '</div><div class="tb-list__sub">' +
        esc([it.title && it.title !== it.name ? it.title : '', it.tasks + ' 個任務', it.updated].filter(Boolean).join(' · ')) + '</div></div>' +
        '<div class="tb-list__actions"><button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" data-del="' + esc(it.name) + '" title="刪除" aria-label="刪除專案 ' + esc(it.name) + '">' + ic('trash-2', 14) + '</button></div></div>';
    }).join('') : '<div class="tb-empty">' + (openData.mine.length ? '沒有符合的專案' : '還沒有儲存過的專案。從「內建範例」開始，或按「新專案」。') + '</div>';
    $('#sampleList').innerHTML = openData.samples.length ? openData.samples.map(function (it) {
      return '<div class="tb-list__item"><span>' + ic('bookmark') + '</span><div class="tb-list__main"><div class="tb-list__title">' + esc(it.title || it.name) + '</div><div class="tb-list__sub">' +
        esc((it.title && it.title !== it.name ? it.name + ' · ' : '') + it.tasks + ' 個任務') + '</div></div>' +
        '<div class="tb-list__actions"><button type="button" class="tb-btn tb-btn--sm" data-sample="' + esc(it.id) + '">用這個開始</button></div></div>';
    }).join('') : '<div class="tb-empty">沒有內建範例</div>';
    TbIcons.render($('#openDlg'));
  }
  $('#mineQ').addEventListener('input', renderOpenLists);
  function openProject(name) {
    return getJson('/api/project?name=' + encodeURIComponent(name)).then(unwrap).then(function (p) {
      tbDialog('#openDlg').close();
      setProject(p, p.name || name);
      tbToast('已開啟 ' + (p.name || name), { kind: 'ok', ttl: 1800 });
    }).catch(function (e) { tbToast('開啟失敗：' + e.message, { kind: 'danger' }); });
  }
  $('#openDlg').addEventListener('click', function (e) {
    var del = e.target.closest('[data-del]');
    if (del) {
      var n = del.dataset.del;
      tbConfirm({ title: '刪除專案', message: '刪除「' + n + '」？已匯出的 .bat 不受影響，但這個專案檔刪了就救不回來。', accept: '刪除', danger: true }).then(function (ok) {
        if (!ok) return;
        post('/api/project/delete', { name: n }).then(unwrap).then(function () {
          afterDeleted(n);
          openData.mine = openData.mine.filter(function (it) { return it.name !== n; });
          renderOpenLists();
          tbToast('已刪除 ' + n, { kind: 'ok' });
        }).catch(function (er) { tbToast('刪除失敗：' + er.message, { kind: 'danger' }); });
      });
      return;
    }
    var smp = e.target.closest('[data-sample]');
    if (smp) {
      getJson('/api/sample?id=' + encodeURIComponent(smp.dataset.sample)).then(unwrap).then(function (p) {
        var title = p.title || p.name;
        p.name = '';
        tbDialog('#openDlg').close();
        setProject(p, '');
        tbToast('已用範例「' + title + '」開新專案，儲存時再取名', { kind: 'ok', ttl: 3500 });
      }).catch(function (er) { tbToast('範例載入失敗：' + er.message, { kind: 'danger' }); });
      return;
    }
    var it = e.target.closest('[data-open]');
    if (it) openProject(it.dataset.open);
  });
  $('#openDlg').addEventListener('keydown', function (e) {
    var it = e.target.closest('[data-open]');
    if (it && e.target === it && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openProject(it.dataset.open); }
  });
  function afterDeleted(n) {
    if (S.savedName && slug(S.savedName).toLowerCase() === slug(n).toLowerCase()) {
      S.savedName = ''; S.baseJson = '';   // 檔案沒了：目前內容算未儲存
      renderState();
    }
  }

  /* ---------- 專案選單 */
  tbMenu('#projBtn', [
    { label: '新專案', icon: 'plus', onClick: function () {
      askUnsaved('開新專案').then(function (go) { if (go) setProject(defaultProject(), ''); });
    } },
    { label: '開啟…', icon: 'folder-open', onClick: function () { openDlg('op-mine'); } },
    { label: '從範例開始…', icon: 'bookmark', onClick: function () { openDlg('op-samples'); } },
    '-',
    { label: '儲存', icon: 'save', kbd: 'Ctrl+S', onClick: save },
    { label: '另存新名稱…', icon: 'copy', onClick: function () { openSaveDlg('saveas'); } },
    { label: '重新命名…', icon: 'pencil', onClick: function () { openSaveDlg('rename'); } },
    '-',
    { label: '刪除這個專案…', icon: 'trash-2', danger: true, onClick: function () {
      if (!S.savedName) return tbToast('這個專案還沒存過，不用刪除', { kind: 'info' });
      var n = S.savedName;
      tbConfirm({ title: '刪除專案', message: '刪除「' + n + '」？已匯出的 .bat 不受影響。畫面上的內容會留著，變成未儲存。', accept: '刪除', danger: true }).then(function (ok) {
        if (!ok) return;
        post('/api/project/delete', { name: n }).then(unwrap).then(function () { afterDeleted(n); tbToast('已刪除 ' + n, { kind: 'ok' }); })
          .catch(function (e) { tbToast('刪除失敗：' + e.message, { kind: 'danger' }); });
      });
    } }
  ]);
  $('#saveBtn').onclick = save;
  document.addEventListener('keydown', function (e) {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === 's' || e.key === 'S')) {
      e.preventDefault();
      if (document.querySelector('dialog[open]')) return;
      save();
    }
  });
  window.addEventListener('beforeunload', function (e) { if (dirty()) { e.preventDefault(); e.returnValue = ''; } });

  /* ---------- 問題清單 */
  function goIssue(x) {
    if (x.field === 'name') return openSaveDlg(S.savedName ? 'rename' : 'save');
    var t = S.project.tasks[x.task];
    if (t) S.folded.delete(t);
    select(x.task == null ? { kind: 'project' } : x.step != null ? { kind: 'step', ti: x.task, si: x.step } : { kind: 'task', ti: x.task });
    var el = x.task == null ? $('#projCard') : $('.se-task[data-ti="' + x.task + '"]' + (x.step != null ? ' .se-step[data-si="' + x.step + '"]' : ''));
    if (el) el.scrollIntoView({ block: 'center' });
  }
  $('#issuesBtn').onclick = function () {
    if (S.checkFailed) return validateNow();
    if (!S.issues.length) return tbToast(S.checked ? '沒有問題，可以匯出' : '檢查中…', { kind: S.checked ? 'ok' : 'info', ttl: 1800 });
    $('#issueList').innerHTML = S.issues.map(function (x, i) {
      var t = S.project.tasks[x.task];
      var where = x.task == null ? (x.field === 'status' ? '主選單狀態列' : '專案設定') : (t ? (t.name || '任務 ' + (x.task + 1)) : '') + (x.step != null ? ' · 步驟 ' + (x.step + 1) : '');
      return '<div class="tb-list__item"><span class="se-warnicon">' + ic('triangle-alert') + '</span><div class="tb-list__main"><div class="tb-list__title">' + esc(where) + '</div><div class="tb-list__sub">' + esc(x.msg) + '</div></div>' +
        '<div class="tb-list__actions"><button type="button" class="tb-btn tb-btn--sm" data-go="' + i + '">' + (x.field === 'name' ? '取名' : '前往') + '</button></div></div>';
    }).join('');
    tbDialog('#issuesDlg').open();
  };
  $('#issueList').addEventListener('click', function (e) {
    var g = e.target.closest('[data-go]'); if (!g) return;
    var x = S.issues[+g.dataset.go]; if (!x) return;
    tbDialog('#issuesDlg').close();
    goIssue(x);
  });

  /* ================================================================ 匯出 */
  function ensureChecked() { return S.checked && !S.vtimer ? Promise.resolve() : validateNow(); }
  function exportAs(fmt) {
    store('se.exportFormat', fmt); renderState();
    return ensureChecked().then(function () {
      if (S.issues.length) {
        tbToast('還有 ' + S.issues.length + ' 個問題，修好才能匯出', { kind: 'warn', action: { label: '查看', onClick: function () { $('#issuesBtn').click(); } } });
        return false;
      }
      var list = fmt === 'both' ? ['bat', 'gui'] : [fmt], done = [];
      return list.reduce(function (chain, f) {
        return chain.then(function () {
          return post('/api/export', { project: S.project, format: f }).then(unwrap).then(function (r) {
            download(r.filename, r.text); done.push(r.filename);
          });
        });
      }, Promise.resolve()).then(function () {
        tbToast('已匯出 ' + done.join('、'), { kind: 'ok' });
        return true;
      }).catch(function (e) {
        tbToast('匯出失敗：' + e.message + (done.length ? '（已匯出 ' + done.join('、') + '）' : ''), { kind: 'danger', ttl: 8000 });
        return false;
      });
    });
  }
  var exportMenu = tbMenu('#exportMenu', [
    { group: '匯出格式' },
    { label: '選單版 .bat（命令列選單）', icon: 'terminal', onClick: function () { exportAs('bat'); } },
    { label: '視窗版 GUI .bat（按鈕＋狀態卡片）', icon: 'layout-dashboard', onClick: function () { exportAs('gui'); } },
    { label: '兩種都匯出', icon: 'download', onClick: function () { exportAs('both'); } },
    '-',
    { label: '預覽…', icon: 'eye', onClick: function () { openPreview(); } }
  ], { align: 'end' });
  $('#exportBtn').onclick = function () { var f = exportFmt(); if (f) exportAs(f); else exportMenu.open(); };

  /* ---------- 預覽 */
  var PV = { v: 'bat', ti: 0, seq: 0 };
  function pad(s, n) { s = String(s); while (s.length < n) s += ' '; return s; }
  function openPreview() {
    PV.ti = S.sel.kind === 'project' ? 0 : S.sel.ti;
    PV.v = exportFmt() === 'gui' ? 'gui' : 'bat';
    $$('#pvSeg .tb-seg__btn').forEach(function (x) { x.setAttribute('aria-pressed', x.dataset.v === PV.v ? 'true' : 'false'); });
    ensureChecked().then(function () { renderPv(); tbDialog('#pvDlg').open(); });
  }
  $('#previewBtn').onclick = openPreview;
  $('#pvTask').onchange = function () { PV.ti = +this.value; renderPv(); };
  onSeg($('#pvSeg'), function (v) { PV.v = v; renderPv(); });
  function renderPv() {
    var P = S.project, ks = taskKeys(), L = [], bar = '============================================================';
    var title = P.title || P.name || 'Tool';
    if (!P.tasks.length) PV.ti = -1; else if (PV.ti < 0 || PV.ti >= P.tasks.length) PV.ti = 0;
    $('#pvTask').innerHTML = P.tasks.map(function (t, i) { return '<option value="' + i + '">[' + esc(ks[i]) + '] ' + esc(t.name) + '</option>'; }).join('');
    $('#pvTask').value = PV.ti;
    L.push('', bar, '<span class="k">                 ' + esc(title) + '</span>', bar, '');
    (P.statusSteps || []).forEach(function (s) {
      var b = blockOf(s.block);
      L.push('<span class="info">  ‹' + esc(b ? b.name : s.block) + ' 的輸出›</span>');
    });
    if (P.statusSteps && P.statusSteps.length) L.push('');
    L.push('------------------------------------------------------------', '');
    var g = '';
    P.tasks.forEach(function (t, i) {
      if (t.group && t.group !== g) L.push('  ' + esc(t.group));
      g = t.group || g;
      var line = '    [' + esc(ks[i]) + '] ' + esc(t.name);
      L.push(i === PV.ti ? '<span class="hl">' + pad(line, 60) + '</span>' : line);
      if (t.desc) L.push('<span class="d">           ' + esc(t.desc) + '</span>');
    });
    L.push('');
    if (P.runAll) L.push('    [A] Run all tasks in order');
    L.push('    [0] Exit', bar, 'Select an option: ' + (PV.ti >= 0 ? '<span class="k">' + esc(ks[PV.ti]) + '</span>' : ''));
    $('#pvConsole').innerHTML = L.join('\n');

    var gh = '<div class="se-gui__title">' + ic('terminal', 13) + '<span>' + esc(title) + '</span>— ▢ ✕</div><div class="se-gui__body"><div class="se-gui__btns">', gg = '';
    P.tasks.forEach(function (t) {
      if (t.group && t.group !== gg) gh += '<div class="se-gui__grp">' + esc(t.group) + '</div>';
      gg = t.group || gg;
      var restarts = t.restarts === true || t.steps.some(function (s) { return (blockOf(s.block) || {}).restarts; });
      gh += '<div class="se-gui__btn"><span>' + esc(t.name) + '</span>' + (restarts ? '<small>Restarts</small>' : '') + '</div>';
    });
    gh += '</div><div class="se-gui__cards">' + ((P.statusSteps || []).map(function (s) {
      var b = blockOf(s.block); return '<div class="se-gui__card"><b>' + esc(b ? b.name : s.block) + '</b>執行時讀取</div>';
    }).join('') || '<div class="tb-small" style="color:#777">沒有狀態列</div>') +
      ((P.statusSteps || []).length ? '<div class="tb-small" style="color:#777">F5 重新讀取</div>' : '') + '</div></div><div class="se-gui__log">Ready.</div>';
    $('#pvGui').innerHTML = gh;
    $('#pvConsole').hidden = PV.v !== 'bat'; $('#pvGui').hidden = PV.v !== 'gui';

    var fl = [], t = P.tasks[PV.ti];
    if (!t) fl.push('<li class="is-q"><span>!</span><div>還沒有任務</div></li>');
    else {
      if (t.checkTools) fl.push('<li class="is-q"><span>✓</span><div>檢查步驟用到的工具檔<small>缺少就列出並停止</small></div></li>');
      if (t.requireFiles) fl.push('<li class="is-q"><span>✓</span><div>檢查 ' + t.requireFiles.length + ' 個必要檔案<small>' + esc(t.requireFiles.map(function (f) { return f.split(/[\\/]/).pop(); }).join('、')) + '；缺少就停止</small></div></li>');
      t.steps.forEach(function (s, i) {
        var b = blockOf(s.block), sub = [];
        if (!b) { fl.push('<li class="is-q"><span>!</span><div>找不到區塊「' + esc(s.block) + '」</div></li>'); return; }
        if (s.confirm) fl.push('<li class="is-q"><span>?</span><div>Run "' + esc(b.name) + '"? (Y/N)<small>操作員可以略過</small></div></li>');
        stepParams(s, b).forEach(function (p) { if (p.mode === 'ask') fl.push('<li class="is-q"><span>?</span><div class="se-ask">' + esc(p.prompt) + ':' + (p.def ? ' [' + esc(p.def) + ']' : '') + '<small>執行時輸入 ' + esc(p.name) + '</small></div></li>'); });
        var a = argLine(s, b); if (a) sub.push(a);
        if (s.loop) sub.push(s.loop.mode === 'times' ? '重複 ' + s.loop.times + ' 次' : '持續 ' + s.loop.minutes + ' 分鐘');
        if (!b.raw) sub.push(s.onFail === 'continue' ? '失敗也繼續' : s.onFail === 'ask' ? '失敗時詢問' : '失敗就停止任務');
        fl.push('<li><span>' + (i + 1) + '</span><div>' + esc(b.name) + '<small>' + esc(sub.join(' · ')) + '</small></div></li>');
        if (s.askAfter) fl.push('<li class="is-q"><span>?</span><div>' + esc(s.askAfter) + ' (Y/N)<small>回答 N 就結束任務（算成功）</small></div></li>');
      });
      if (!t.steps.length) fl.push('<li class="is-q"><span>!</span><div>這個任務還沒有步驟</div></li>');
      if (P.summary !== false) fl.push('<li><span>✓</span><div>結果摘要<small>每一步 OK／FAILED／SKIPPED，寫進 ' + esc(P.logFile || (slug(P.name) || 'tool') + '.log') + '</small></div></li>');
    }
    $('#pvFlow').innerHTML = fl.join('');

    var n = S.issues.length, btn = $('#pvExport');
    btn.innerHTML = ic('download') + (n ? '先修好 ' + n + ' 個問題才能匯出' : '匯出這個版本');
    btn.disabled = !!n;
    $('#pvFoot').textContent = n ? '' : '計算檔案大小…';
    if (!n) {
      var seq = ++PV.seq, v = PV.v;
      post('/api/export', { project: P, format: v }).then(function (res) {
        if (seq !== PV.seq) return;
        if (!res.ok) { $('#pvFoot').textContent = (res.error || {}).message || ''; btn.disabled = true; return; }
        var kb = Math.max(1, Math.round(res.result.bytes / 1024));
        $('#pvFoot').textContent = res.result.filename + ' · 約 ' + kb + ' KB · ' + (v === 'gui' ? '雙擊開視窗（WinForms），一樣是單一檔案' : '不需要安裝任何東西');
      });
    }
    TbIcons.render($('#pvDlg'));
  }
  $('#pvExport').onclick = function () { exportAs(PV.v).then(function (ok) { if (ok) tbDialog('#pvDlg').close(); }); };

  /* ================================================================ 自訂區塊 */
  var blkEditing = null;
  tbMenu('#moreMenu', [
    { group: '區塊包（分享給同事）' },
    { label: '匯出區塊包…', icon: 'upload', onClick: function () { openPackExport(); } },
    { label: '匯入區塊包…', icon: 'download', onClick: function () { openPackImport(); } },
    '-',
    { label: '新增自訂區塊…', icon: 'plus', onClick: function () { openBlock(null); } }
  ], { align: 'end' });
  $('#newBlock').onclick = function () { openBlock(null); };
  function blkKind() { var b = $('#bKind .tb-seg__btn[aria-pressed="true"]'); return b ? b.dataset.v : 'cmd'; }
  function setBlkKind(k) {
    $$('#bKind .tb-seg__btn').forEach(function (x) { x.setAttribute('aria-pressed', x.dataset.v === k ? 'true' : 'false'); });
    $('#bCmdWrap').hidden = k !== 'cmd'; $('#bRawWrap').hidden = k !== 'raw'; $('#bShowRow').hidden = k !== 'cmd';
  }
  onSeg($('#bKind'), setBlkKind);
  function autoShow() {
    var v = $('#bCmd').value.trim();
    var m = v.match(/^"?\{(?:TOOLS|BUNDLE)\}\\([^"]+?)"?(\s+.*)?$/);
    $('#bShow').textContent = m ? m[1] + (m[2] || '') : v;
  }
  $('#bCmd').addEventListener('input', autoShow);
  $('#bShowEdit').onclick = function () {
    var on = $('#bDisplay').hidden;
    $('#bDisplay').hidden = !on; $('#bShow').hidden = on;
    this.textContent = on ? '用自動文字' : '自訂顯示文字';
    if (on) { $('#bDisplay').value = $('#bDisplay').value || $('#bShow').textContent; $('#bDisplay').focus(); }
    else $('#bDisplay').value = '';
  };
  function paramRow(p) {
    p = p || { name: '', prompt: '', mode: 'ask' };
    var fixed = p.mode === 'fixed';
    var tr = document.createElement('tr');
    tr.innerHTML = '<td><input class="tb-input tb-input--mono" data-k="name" value="' + esc(p.name) + '" placeholder="NAME" aria-label="參數名稱" spellcheck="false"></td>' +
      '<td><input class="tb-input" data-k="prompt" value="' + esc(p.prompt || '') + '" placeholder="提示文字（ASCII）" aria-label="提示文字"></td>' +
      '<td><select class="tb-select" data-k="mode" aria-label="方式"><option value="ask"' + (fixed ? '' : ' selected') + '>詢問</option><option value="fixed"' + (fixed ? ' selected' : '') + '>固定</option></select></td>' +
      '<td><input class="tb-input tb-input--mono" data-k="val" value="' + esc(fixed ? (p.value || '') : (p.default || '')) + '" placeholder="選填" aria-label="預設或固定值" spellcheck="false"></td>' +
      '<td><input class="tb-input tb-input--mono" data-k="validate" value="' + esc(p.validate || '') + '" placeholder="選填" aria-label="格式檢查" spellcheck="false"></td>' +
      '<td><input type="checkbox" data-k="uppercase"' + (p.uppercase ? ' checked' : '') + ' aria-label="轉大寫"></td>' +
      '<td class="se-len"><input class="tb-input tb-input--mono" type="number" min="0" max="256" data-k="minLength" value="' + esc(p.minLength == null ? '' : p.minLength) + '" placeholder="最短" aria-label="最短">–<input class="tb-input tb-input--mono" type="number" min="0" max="256" data-k="maxLength" value="' + esc(p.maxLength == null ? '' : p.maxLength) + '" placeholder="最長" aria-label="最長"></td>' +
      '<td><button type="button" class="tb-btn tb-btn--ghost tb-btn--icon tb-btn--sm" data-rm title="移除參數" aria-label="移除參數">' + ic('x', 14) + '</button></td>';
    tr._orig = p;
    return tr;
  }
  $('#bAddP').onclick = function () { $('#bParams').appendChild(paramRow()); };
  $('#bParams').addEventListener('click', function (e) { var b = e.target.closest('[data-rm]'); if (b) b.closest('tr').remove(); });
  function usageInProject(id) {
    var n = 0;
    S.project.tasks.forEach(function (t) { t.steps.forEach(function (s) { if (s.block === id) n++; }); });
    (S.project.statusSteps || []).forEach(function (s) { if (s.block === id) n++; });
    return n;
  }
  function openBlock(id) {
    var b = id ? blockOf(id) : null;
    blkEditing = b ? id : null;
    $('#blkTitle').textContent = b ? '編輯自訂區塊' : '新增自訂區塊';
    $('#bId').value = b ? b.id : ''; $('#bId').disabled = !!b;
    $('#bName').value = b ? b.name : '';
    $('#bCat').value = b ? (b.category || '') : '自訂';
    $('#bDesc').value = b ? (b.desc || '') : '';
    $('#bCmd').value = b && b.cmd ? b.cmd : '';
    $('#bRaw').value = b && b.raw ? b.raw.join('\n') : '';
    setBlkKind(b && b.raw && !b.cmd ? 'raw' : 'cmd');
    $('#bDisplay').value = b && b.display ? b.display : '';
    $('#bDisplay').hidden = !(b && b.display); $('#bShow').hidden = !!(b && b.display);
    $('#bShowEdit').textContent = b && b.display ? '用自動文字' : '自訂顯示文字';
    autoShow();
    $('#bRc').value = b && b.expectRc ? b.expectRc.join(', ') : '0';
    $('#bBundle').checked = !!(b && b.needsBundle);
    $('#bRestarts').checked = !!(b && b.restarts);
    $('#bParams').innerHTML = '';
    ((b && b.params) || []).forEach(function (p) { $('#bParams').appendChild(paramRow(p)); });
    var cats = [];
    S.presets.concat(S.custom).forEach(function (x) { if (cats.indexOf(catOf(x)) < 0) cats.push(catOf(x)); });
    $('#catList').innerHTML = cats.map(function (c) { return '<option value="' + esc(c) + '">'; }).join('');
    $('#bErr').hidden = true;
    $('#bDel').style.display = b ? '' : 'none';
    $('#bUsage').textContent = '';
    if (b) {
      getJson('/api/pack/inventory').then(function (res) {
        if (!res.ok || blkEditing !== id) return;
        var used = res.result.projects.filter(function (p) { return p.blocks.indexOf(id) >= 0; }).map(function (p) { return p.name; });
        var here = usageInProject(id);
        $('#bUsage').textContent = (used.length ? '用到這個區塊的專案：' + used.join('、') : '已儲存的專案都沒有用到這個區塊') +
          (here ? '；目前畫面上的專案有 ' + here + ' 個步驟用到' : '');
      });
    }
    TbIcons.render($('#blkDlg'));
    tbDialog('#blkDlg').open();
    setTimeout(function () { (b ? $('#bName') : $('#bName')).focus(); }, 0);
  }
  function collectBlock() {
    var base = {};
    if (blkEditing) {   // 保留表單沒有的欄位，避免編輯時弄丟
      var orig = blockOf(blkEditing) || {};
      Object.keys(orig).forEach(function (k) { if (k.charAt(0) !== '_') base[k] = clone(orig[k]); });
    }
    ['cmd', 'raw', 'display', 'params', 'expectRc', 'needsBundle', 'restarts', 'desc'].forEach(function (k) { delete base[k]; });
    var b = Object.assign(base, {
      id: $('#bId').value.trim(),
      name: $('#bName').value.trim(),
      category: $('#bCat').value.trim() || '自訂'
    });
    var desc = $('#bDesc').value.trim(); if (desc) b.desc = desc;
    if (blkKind() === 'raw') {
      var raw = $('#bRaw').value.split(/\r?\n/).map(function (l) { return l.replace(/\s+$/, ''); }).filter(function (l) { return l.length; });
      if (raw.length) b.raw = raw;
    } else {
      var cmd = $('#bCmd').value.trim(); if (cmd) b.cmd = cmd;
      var disp = $('#bDisplay').hidden ? '' : $('#bDisplay').value.trim(); if (disp) b.display = disp;
    }
    var rc = $('#bRc').value.split(',').map(function (x) { return parseInt(x.trim(), 10); }).filter(function (x) { return !isNaN(x); });
    if (rc.length && !(rc.length === 1 && rc[0] === 0 && !(blkEditing && (blockOf(blkEditing) || {}).expectRc))) b.expectRc = rc;
    if ($('#bBundle').checked) b.needsBundle = true;
    if ($('#bRestarts').checked) b.restarts = true;
    var params = [];
    $$('#bParams tr').forEach(function (tr) {
      var p = {};
      var o = tr._orig || {};
      Object.keys(o).forEach(function (k) { if (['name', 'prompt', 'mode', 'default', 'value', 'validate', 'uppercase', 'minLength', 'maxLength'].indexOf(k) < 0) p[k] = clone(o[k]); });
      var get = function (k) { return $('[data-k="' + k + '"]', tr); };
      p.name = get('name').value.trim();
      if (!p.name) return;
      p.prompt = get('prompt').value.trim() || p.name;
      p.mode = get('mode').value;
      var val = get('val').value.trim();
      if (val) { if (p.mode === 'fixed') p.value = val; else p.default = val; }
      var re = get('validate').value.trim(); if (re) p.validate = re;
      if (get('uppercase').checked) p.uppercase = true;
      var lo = intOrNull(get('minLength').value), hi = intOrNull(get('maxLength').value);
      if (lo != null) p.minLength = lo;
      if (hi != null) p.maxLength = hi;
      params.push(p);
    });
    if (params.length) b.params = params;
    return b;
  }
  function blkError(msg) { $('#bErrTxt').textContent = msg; $('#bErr').hidden = !msg; }
  $('#bSave').onclick = function () {
    var b = collectBlock();
    if (!blkEditing && S.blocks[b.id]) {
      return blkError(S.blocks[b.id]._src === 'custom' ? '已經有自訂區塊用 id「' + b.id + '」，請換一個，或從區塊庫編輯它。' : 'id「' + b.id + '」是內建區塊，請換一個。');
    }
    blkError('');
    post('/api/blocks/save', { block: b }).then(unwrap).then(function () {
      tbDialog('#blkDlg').close();
      return refreshBlocks();
    }).then(function () {
      tbToast('已儲存自訂區塊「' + b.name + '」', { kind: 'ok' });
      changed();
    }).catch(function (e) { blkError(e.message); });
  };
  $('#bDel').onclick = function () {
    var id = blkEditing; if (!id) return;
    var b = blockOf(id) || { name: id }, here = usageInProject(id);
    tbConfirm({ title: '刪除自訂區塊', message: '刪除「' + b.name + '」（' + id + '）？' + (here ? '目前的專案有 ' + here + ' 個步驟用到它，刪除後這些步驟會變成問題，匯出前要換掉。' : '用到它的專案匯出前要換掉。'), accept: '刪除', danger: true }).then(function (ok) {
      if (!ok) return;
      post('/api/blocks/delete', { id: id }).then(unwrap).then(function () {
        tbDialog('#blkDlg').close();
        return refreshBlocks();
      }).then(function () { tbToast('已刪除區塊「' + b.name + '」', { kind: 'ok' }); changed(); })
        .catch(function (e) { blkError('刪除失敗：' + e.message); });
    });
  };
  $('#libList').addEventListener('dragstart', function (e) {
    var it = e.target.closest('.se-libitem'); if (!it) return;
    e.dataTransfer.setData('text/se-block', it.dataset.bid); e.dataTransfer.effectAllowed = 'copy';
  });
  $('#libList').addEventListener('click', function (e) {
    var it = e.target.closest('.se-libitem'); if (!it) return;
    if (e.target.closest('[data-edit]')) return openBlock(it.dataset.bid);
    if (!e.target.closest('[data-add]')) return;
    var ti = targetTask();
    addStep(ti, it.dataset.bid);
    tbToast('已加到「' + (S.project.tasks[ti].name || '任務 ' + (ti + 1)) + '」', { kind: 'ok', ttl: 1600 });
  });
  $('#libList').addEventListener('dblclick', function (e) {
    var it = e.target.closest('.se-libitem'); if (!it || e.target.closest('button')) return;
    var b = blockOf(it.dataset.bid); if (b && b._src === 'custom') openBlock(b.id);
  });
  $('#libQ').addEventListener('input', function () { S.q = this.value.trim().toLowerCase(); renderLib(); });

  /* ================================================================ 區塊包 */
  var PACK_MAX = 5 * 1024 * 1024;
  var PACK_ACT = { create: '新增', overwrite: '覆蓋', rename: '改名', skip: '略過' };
  var imp = null;   // { content, file, preview, decisions }
  function impError(msg) { $('#impErrTxt').textContent = msg || ''; $('#impErr').hidden = !msg; }
  function openPackImport() {
    imp = null; impError('');
    $('#impPreview').hidden = true; $('#impDrop').hidden = false;
    $('#impGo').disabled = true; $('#impGo').textContent = '匯入';
    tbDialog('#impDlg').open();
  }
  var impDrop = tbDrop('#impDrop', { accept: ['.json'], onFiles: function (files) {
    var f = files[0];
    impError('');
    if (f.size > PACK_MAX) return impError('檔案太大（' + (f.size / 1048576).toFixed(1) + ' MB），上限 5 MB');
    impDrop.setBusy(true);
    f.text().then(function (text) {
      imp = { content: text, file: f.name, preview: null, decisions: {} };
      return packPreview();
    }).catch(function (e) { impError('讀取檔案失敗：' + e.message); })
      .then(function () { impDrop.setBusy(false); });
  } });
  function packPreview() {
    return post('/api/pack/preview', { content: imp.content, decisions: imp.decisions }).then(unwrap).then(function (r) {
      imp.preview = r;
      var p = r.pack || {};
      $('#impDrop').hidden = true; $('#impPreview').hidden = false;
      var nb = r.items.filter(function (it) { return it.kind === 'block'; }).length, np = r.items.length - nb;
      $('#impMeta').innerHTML = '<b>' + esc(p.name || imp.file) + '</b><span class="tb-muted tb-small">' +
        esc([imp.file, p.createdAt, 'Script Editor ' + ((p.tool && p.tool.version) || p.version || '?'), nb + ' 個區塊、' + np + ' 個專案'].filter(Boolean).join(' · ')) + '</span>' +
        (p.description ? '<div class="tb-small">' + esc(p.description) + '</div>' : '') +
        '<button type="button" class="tb-btn tb-btn--ghost tb-btn--sm" id="impOther">換一個檔</button>';
      $('#impAllRow').hidden = !r.items.some(function (it) { return it.conflict; });
      $('#impBody').innerHTML = r.items.map(function (it) {
        var act;
        if (it.conflict) {
          var opts = it.builtin ? ['rename', 'skip'] : ['overwrite', 'rename', 'skip'];
          var cur = imp.decisions[it.key] || (it.action !== 'conflict' ? it.action : '');
          act = '<select class="tb-select" data-key="' + esc(it.key) + '" aria-label="處理方式">' + (cur ? '' : '<option value="" selected disabled>請選擇…</option>') +
            opts.map(function (o) { return '<option value="' + o + '"' + (o === cur ? ' selected' : '') + '>' + PACK_ACT[o] + (o === 'rename' && it.action === 'rename' ? '（' + esc(it.target) + '）' : '') + '</option>'; }).join('') + '</select>';
        } else act = '<span class="tb-small">新增</span>';
        return '<tr><td>' + (it.kind === 'block' ? '區塊' : '專案') + '</td><td><span class="tb-mono">' + esc(it.name) + '</span>' + (it.label ? '<br><span class="tb-small tb-muted">' + esc(it.label) + '</span>' : '') + '</td>' +
          '<td>' + (it.conflict ? '<span class="tb-badge tb-badge--warn">' + (it.builtin ? '與內建區塊同名' : '已存在') + '</span>' : '<span class="tb-badge tb-badge--ok">新項目</span>') + '</td><td>' + act + '</td></tr>';
      }).join('');
      $('#impWarn').innerHTML = (r.warnings || []).map(esc).join('<br>');
      var n = r.items.filter(function (it) { return it.action !== 'skip' && it.action !== 'conflict'; }).length;
      $('#impGo').disabled = !!r.unresolved.length || !n;
      $('#impGo').textContent = r.unresolved.length ? '匯入（還有 ' + r.unresolved.length + ' 項沒選）' : n ? '匯入 ' + n + ' 項' : '沒有要匯入的項目';
    }).catch(function (e) { impError('無法讀取區塊包：' + e.message); });
  }
  $('#impDlg').addEventListener('click', function (e) {
    if (e.target.closest('#impOther')) { imp = null; $('#impPreview').hidden = true; $('#impDrop').hidden = false; $('#impGo').disabled = true; $('#impGo').textContent = '匯入'; return; }
    var all = e.target.closest('[data-all]');
    if (all && imp && imp.preview) {
      imp.preview.items.forEach(function (it) {
        if (it.conflict) imp.decisions[it.key] = (all.dataset.all === 'overwrite' && it.builtin) ? 'rename' : all.dataset.all;
      });
      packPreview();
    }
  });
  $('#impBody').addEventListener('change', function (e) {
    var s = e.target.closest('[data-key]'); if (!s || !imp) return;
    imp.decisions[s.dataset.key] = s.value; packPreview();
  });
  $('#impGo').onclick = function () {
    if (!imp) return;
    $('#impGo').disabled = true;
    post('/api/pack/import', { content: imp.content, decisions: imp.decisions, confirm: true }).then(unwrap).then(function (r) {
      tbDialog('#impDlg').close();
      return refreshBlocks().then(function () {
        changed();
        var nb = r.written.filter(function (w) { return w.kind === 'block'; }).length;
        var projs = r.written.filter(function (w) { return w.kind === 'project'; });
        var msg = '已匯入 ' + nb + ' 個區塊、' + projs.length + ' 個專案' + (r.backups ? '；原檔備份在 ' + r.backups : '');
        tbToast(msg, { kind: 'ok', ttl: projs.length ? 9000 : 5000,
          action: projs.length ? { label: '開啟「' + projs[0].name + '」', onClick: function () {
            askUnsaved('開啟匯入的專案').then(function (go) { if (go) openProject(projs[0].name); });
          } } : null });
      });
    }).catch(function (e) { impError(e.message); $('#impGo').disabled = false; });
  };

  function expError(msg) { $('#expErrTxt').textContent = msg || ''; $('#expErr').hidden = !msg; }
  function openPackExport() {
    getJson('/api/pack/inventory').then(unwrap).then(function (inv) {
      var cur = S.savedName;
      var custom = {};
      inv.blocks.forEach(function (b) { custom[b.id] = true; });
      $('#expName').value = slug(cur) || 'my-blocks';
      $('#expDesc').value = '';
      expError('');
      $('#expProj').innerHTML = inv.projects.length ? inv.projects.map(function (p) {
        var used = p.blocks.filter(function (id) { return custom[id]; });
        return '<label class="tb-list__item"><input type="checkbox" data-proj="' + esc(p.name) + '" data-uses="' + esc(used.join(' ')) + '"' + (p.name === cur ? ' checked' : '') + '>' +
          '<div class="tb-list__main"><div class="tb-list__title tb-mono">' + esc(p.name) + '</div><div class="tb-list__sub">' +
          esc([p.title, p.tasks + ' 個任務', used.length ? '用到 ' + used.length + ' 個自訂區塊' : ''].filter(Boolean).join(' · ')) + '</div></div></label>';
      }).join('') : '<div class="tb-empty">還沒有儲存過的專案</div>';
      $('#expBlk').innerHTML = inv.blocks.length ? inv.blocks.map(function (b) {
        return '<label class="tb-list__item"><input type="checkbox" data-blk="' + esc(b.id) + '"><div class="tb-list__main"><div class="tb-list__title">' + esc(b.name) + '</div><div class="tb-list__sub tb-mono">' + esc(b.id) + (b.category ? ' · ' + esc(b.category) : '') + '</div></div></label>';
      }).join('') : '<div class="tb-empty">還沒有自訂區塊</div>';
      $$('[data-proj]', $('#expProj')).forEach(function (cb) { if (cb.checked) syncUses(cb); });
      syncExp();
      tbDialog('#expDlg').open();
    }).catch(function (e) { tbToast('讀取清單失敗：' + e.message, { kind: 'danger' }); });
  }
  function syncUses(cb) {
    if (!cb.checked) return;
    (cb.dataset.uses || '').split(' ').filter(Boolean).forEach(function (id) {
      var t = $('[data-blk="' + CSS.escape(id) + '"]', $('#expBlk')); if (t) t.checked = true;
    });
  }
  function picked(attr) { return $$('[' + attr + ']', $('#expDlg')).filter(function (c) { return c.checked; }).map(function (c) { return c.getAttribute(attr); }); }
  function syncExp() {
    var nb = picked('data-blk').length, total = $$('[data-blk]', $('#expBlk')).length;
    $('#expCount').textContent = total ? '已選 ' + nb + '／' + total : '';
    $('#expAll').hidden = !total;
    $('#expAll').textContent = nb < total ? '全選' : '全不選';
    var name = $('#expName').value.trim().replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+|[._]+$/g, '') || 'script-editor-pack';
    $('#expGoTxt').textContent = '匯出 ' + name + '.sepack.json';
  }
  $('#expDlg').addEventListener('change', function (e) { var cb = e.target.closest('[data-proj]'); if (cb) syncUses(cb); syncExp(); });
  $('#expName').addEventListener('input', syncExp);
  $('#expAll').onclick = function () {
    var boxes = $$('[data-blk]', $('#expBlk')), on = boxes.some(function (b) { return !b.checked; });
    boxes.forEach(function (b) { b.checked = on; }); syncExp();
  };
  $('#expGo').onclick = function () {
    var req = { name: $('#expName').value.trim(), description: $('#expDesc').value.trim(), blocks: picked('data-blk'), projects: picked('data-proj') };
    if (!req.blocks.length && !req.projects.length) return expError('請至少勾一個區塊或專案');
    post('/api/pack/export', req).then(unwrap).then(function (r) {
      download(r.filename, r.content, 'application/json');
      tbDialog('#expDlg').close();
      tbToast('已匯出 ' + r.filename + '（' + r.counts.blocks + ' 個區塊、' + r.counts.projects + ' 個專案）' + (r.warnings.length ? '；注意：' + r.warnings.join('；') : ''), { kind: r.warnings.length ? 'warn' : 'ok', ttl: r.warnings.length ? 9000 : 4000 });
    }).catch(function (e) { expError(e.message); });
  };

  /* ================================================================ 版面、深淺色、服務狀態 */
  $('#projCard').onclick = function () { select({ kind: 'project' }); };
  $('#addTask').onclick = function () {
    S.project.tasks.push({ name: 'Task ' + (S.project.tasks.length + 1), steps: [] });
    S.sel = { kind: 'task', ti: S.project.tasks.length - 1 };
    changed();
    $('#tasksCol').scrollTop = 1e6;
    setTimeout(function () { var n = $('#tpName'); if (n) { n.focus(); n.select(); } }, 0);
  };
  $('#foldAll').onclick = function () {
    var any = S.project.tasks.some(function (t) { return !S.folded.has(t); });
    S.project.tasks.forEach(function (t) { if (any) S.folded.add(t); else S.folded.delete(t); });
    renderTasks(); syncFoldAll();
  };
  document.addEventListener('click', function (e) {
    if (e.target.closest('[data-close-drawer]') || e.target === $('#scrim')) $('#shell').classList.remove('lib-open', 'insp-open');
  });
  $('#libToggle').onclick = function () { $('#shell').classList.add('lib-open'); };

  function syncMode() {
    var dark = TbTheme.get().resolved === 'dark';
    $('#modeBtn').innerHTML = ic(dark ? 'sun' : 'moon');
    $('#modeBtn').title = dark ? '切換成淺色' : '切換成深色';
  }
  $('#modeBtn').addEventListener('click', function () { TbTheme.set(TbTheme.get().resolved === 'dark' ? 'light' : 'dark'); syncMode(); });
  document.addEventListener('tb-theme-change', syncMode);
  syncMode();

  var svcOk = null;
  function pollServer() {
    getJson('/api/health').then(function (res) {
      var ok = !!(res && res.ok);
      $('#svcDot').className = 'tb-dot ' + (ok ? 'tb-dot--ok' : 'tb-dot--danger');
      $('#svcText').textContent = ok ? '服務正常' : '服務已停止';
      $('#svc').title = ok ? '本機服務 127.0.0.1:' + res.port + '（v' + res.version + '）' : 'Script Editor 的本機服務沒有回應，請重新啟動';
      if (ok && res.version) $('#ver').textContent = res.version;
      if (ok && svcOk === false) { refreshBlocks(); validateSoon(0); }
      svcOk = ok;
    });
  }

  /* ================================================================ 啟動 */
  window.__se = {   // 自動化測試鉤子
    state: S,
    blocksById: blockOf,
    dirty: dirty,
    setProject: setProject,
    addTask: function (name) { S.project.tasks.push({ name: name, steps: [] }); changed(); },
    addStep: addStep,
    currentProject: function () { return S.project; },
    validate: validateNow,
    exportText: function (fmt) { return post('/api/export', { project: S.project, format: fmt || 'bat' }).then(unwrap); }
  };
  setProject(defaultProject(), '');
  refreshBlocks().then(function () { renderAll(); }).catch(function (e) { tbToast('區塊庫載入失敗：' + e.message, { kind: 'danger' }); });
  pollServer(); setInterval(pollServer, 5000);
  TbIcons.render(document);
})();
