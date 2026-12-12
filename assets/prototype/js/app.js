/* ============================================================
   石标 · StoneMark · 原型公共脚本
   顶栏 / 页面标签 / 演示页（详情、列表、审核记录）/ 问题清单
   看板数据 / 命令面板（⌘K）/ 通用交互
   ============================================================ */
(function () {
  const root = document.body.dataset.root || '../';
  const link = (p) => root + p;

  /* ---------------- 数据 ---------------- */
  const ISSUES = [
    { id: 1, title: '审核失败后弹窗关闭，已填写内容丢失', pri: 'h', page: '订单详情', status: 'draft', statusText: '待提交', shots: 3, who: '周', time: '今天 09:13', selected: true },
    { id: 2, title: '明细合计与状态栏金额相差一分钱', pri: 'm', page: '订单详情', status: 'ai', statusText: 'AI 处理中', shots: 1, who: 'AI', time: '今天 09:52', selected: false },
    { id: 3, title: '筛选条件重置后页码没有回到第一页', pri: 'm', page: '订单列表', status: 'review', statusText: '待验收', shots: 2, who: 'AI', time: '今天 10:12', selected: false },
    { id: 4, title: '归档按钮的二次确认文案与实际动作不一致', pri: 'l', page: '订单列表', status: 'draft', statusText: '待提交', shots: 1, who: '周', time: '今天 09:31', selected: true },
    { id: 5, title: '批量导出的文件名缺少批次号', pri: 'l', page: '订单列表', status: 'draft', statusText: '待提交', shots: 1, who: '周', time: '今天 09:28', selected: true }
  ];

  const PASSED = [
    { title: '批量操作后工具栏的数量没有刷新', pri: 'l', page: '订单列表', time: '昨天' },
    { title: '金额输入框没有限制两位小数', pri: 'm', page: '订单详情', time: '昨天' },
    { title: '附件预览在 Safari 下显示空白', pri: 'l', page: '审核记录', time: '2 天前' }
  ];

  const PRI = { h: '高', m: '中', l: '低' };

  const PAGES = [
    { label: '我的项目', group: '项目', href: 'projects/list.html', keys: 'xiangmu 项目 列表' },
    { label: '项目管理', group: '项目', href: 'projects/manage.html', keys: '项目管理 页面 模块 登记' },
    { label: '回收站', group: '项目', href: 'projects/trash.html', keys: '回收站 删除 恢复' },
    { label: '首页', group: '开始', href: 'start/home.html', keys: 'home 首页 最近' },
    { label: '导入项目', group: '开始', href: 'start/import.html', keys: 'import 导入 模板' },
    { label: '工作台', group: '看', href: 'workspace/workbench.html', keys: 'workbench 画布 浏览' },
    { label: '标注', group: '标', href: 'workspace/workbench-annotate.html', keys: 'annotate 标注 问题' },
    { label: '录制流程', group: '流程', href: 'workspace/recording.html', keys: 'record 录制' },
    { label: '演示模式', group: '看', href: 'workspace/present.html', keys: 'present 演示 全屏' },
    { label: '问题看板', group: '验', href: 'issues/board.html', keys: 'board 看板 kanban' },
    { label: '验收对比', group: '验', href: 'issues/compare.html', keys: 'compare 对比 前后' },
    { label: '流程与回放', group: '流程', href: 'flows/flows.html', keys: 'flows 回放' },
    { label: '交给 AI', group: '交', href: 'handoff/handoff.html', keys: 'handoff ai 交接' },
    { label: '导出与评审包', group: '交付', href: 'delivery/export.html', keys: 'export 导出 评审包' },
    { label: '设置与诊断', group: '设置', href: 'settings/settings.html', keys: 'settings 设置 诊断' },
    { label: '状态与异常', group: '参考', href: 'start/states.html', keys: 'states 空态 异常' }
  ];

  /* ---------------- 顶栏 ---------------- */
  function shell(active) {
    const nav = [
      ['projects', '项目', 'projects/list.html'],
      ['workbench', '工作台', 'workspace/workbench.html'],
      ['board', '问题看板', 'issues/board.html'],
      ['flows', '流程', 'flows/flows.html'],
      ['delivery', '交付', 'delivery/export.html'],
      ['settings', '设置', 'settings/settings.html']
    ].map(([key, label, href]) =>
      `<a href="${link(href)}" class="${active === key ? 'on' : ''}">${label}</a>`
    ).join('');

    return `
      <header class="topbar">
        <a class="brand" href="${link('start/home.html')}"><img src="${root}branding/stonemark-logo.svg" alt="StoneMark" /></a>
        <a class="project" href="${link('projects/manage.html')}"><span class="sq"></span>商品运营原型<span class="cv">▾</span></a>
        <nav class="mainnav">${nav}</nav>
        <div class="grow"></div>
        <button class="btn sm" data-share>分享</button>
        <button class="cmdk-btn" data-cmdk>搜索 <kbd>⌘K</kbd></button>
        <div class="avatar">周</div>
        <button class="iconbtn" data-toast="更多设置后续补充">⋯</button>
      </header>`;
  }

  /* ---------------- 页面标签条 ---------------- */
  function tabs(activePage, mode) {
    const base = mode === 'annotate' ? 'workspace/workbench-annotate.html' : 'workspace/workbench.html';
    const pages = [
      ['list', '订单列表'],
      ['detail', '订单详情'],
      ['audit', '审核记录']
    ].map(([key, label]) =>
      `<a class="tab ${activePage === key ? 'on' : ''}" href="${link(base)}?page=${key}">${label}${activePage === key ? '<span class="x">✕</span>' : ''}</a>`
    ).join('');

    return `
      <div class="tabstrip">
        ${pages}
        <a class="tab add" href="${link('start/import.html')}">＋</a>
        <div class="grow"></div>
        <div class="mini-nav"><a data-toast="后退">‹</a><a data-toast="前进">›</a><a data-toast="刷新画布">↻</a></div>
        <span class="vp-label">桌面 · 1440 × 900 · 96%</span>
        <div class="seg">
          <a href="${link('workspace/workbench.html')}?page=${activePage}" class="${mode === 'browse' ? 'on' : ''}">浏览</a>
          <a href="${link('workspace/workbench-annotate.html')}?page=${activePage}" class="${mode === 'annotate' ? 'on' : ''}">标注</a>
        </div>
        <a class="btn sm" href="${link('workspace/present.html')}?page=${activePage}">▶ 演示</a>
      </div>`;
  }

  /* ---------------- 被评审的演示页 ---------------- */
  const PNAV = `
    <div class="pnav">
      <div class="pbrand">商品运营</div>
      <a class="on">订单</a><a>商品</a><a>库存</a><a>数据</a>
      <div class="rt"><span class="scene-chip">当前场景：提交失败</span><div style="width:24px;height:24px;border-radius:50%;background:#E8E4D9"></div></div>
    </div>`;

  function detailPage(pins) {
    return `
      <div class="pnav">
        <div class="pbrand">商品运营</div>
        <a class="on">订单</a><a>商品</a><a>库存</a><a>数据</a>
        <div class="rt"><span class="scene-chip">当前场景：提交失败</span><div style="width:24px;height:24px;border-radius:50%;background:#E8E4D9"></div></div>
      </div>
      <div class="pbody">
        <div class="pcrumb">订单 / 订单详情</div>
        <div class="ptitle">订单 SO-20261118-0427</div>
        <div class="psub"><span>杭州青野贸易</span><span>·</span><span>下单 11 月 18 日 09:12</span><span class="tag warn">待审核</span></div>
        <div class="pgrid">
          <div class="pb">
            <h4>商品明细</h4>
            <div class="kv"><span>云纹陶瓷杯 · 米白</span><span>× 12</span></div>
            <div class="kv"><span>亚麻桌旗 · 原色</span><span>× 6</span></div>
            <div class="kv"><span>竹制餐盘 · 两件</span><span>× 2</span></div>
            <div class="kv"><span>运费</span><span>包邮</span></div>
          </div>
          <div class="pb">
            <h4>审核信息</h4>
            <div class="ln"><span>提交人</span><b>李珂</b></div>
            <div class="ln"><span>风控结果</span><b>正常</b></div>
            <div class="ln"><span>上次审核</span><b>—</b></div>
            <div class="pact"><button class="mbtn">暂存</button><button class="mbtn solid">审核</button></div>
          </div>
          <div class="pb">
            <h4>处理记录</h4>
            <div class="ln"><span>09:13 提交审核失败</span></div>
            <div class="ln"><span>09:13 弹窗关闭，填写内容丢失</span></div>
            <div class="ln"><span>09:15 返回订单列表</span></div>
          </div>
        </div>
        <table class="ptable">
          <thead><tr><th>商品</th><th>规格</th><th>数量</th><th>金额</th></tr></thead>
          <tbody>
            <tr><td>云纹陶瓷杯</td><td>米白</td><td>12</td><td>¥ 3,120.00</td></tr>
            <tr><td>亚麻桌旗</td><td>原色</td><td>6</td><td>¥ 1,166.00</td></tr>
            <tr><td>竹制餐盘</td><td>两件</td><td>2</td><td>¥ 0.00</td></tr>
          </tbody>
        </table>
      </div>
      <div class="dim"></div>
      <div class="dialog">
        <div class="dh"><b>审核订单</b><span class="x">✕</span></div>
        <div class="db">
          <div class="hint">审核意见</div>
          <div class="ta">客户要求分两批发货，第二批 11 月 22 日前发出。已与客户确认。</div>
          <div class="rr"><span class="sel"><i></i>通过</span><span><i></i>驳回</span><span><i></i>转交风控</span></div>
        </div>
        <div class="df"><button class="mbtn">取消</button><button class="mbtn solid">提交审核</button></div>
        ${pins ? '<div class="mark" style="right:8px;bottom:26px;width:80px;height:34px"></div><div class="pin" style="right:-30px;bottom:36px">01</div>' : ''}
      </div>`;
  }

  function listPage() {
    return `
      ${PNAV}
      <div class="pbody">
        <div class="pcrumb">订单 / 订单列表</div>
        <div class="ptitle">订单列表</div>
        <div class="psub"><span>共 126 条</span><span>·</span><span>待审核 6 条</span><span class="tag">正常流程</span></div>
        <div class="pfilter"><span class="on">状态：全部</span><span>时间：近 3 天</span><span>客户：全部</span><span>重置</span></div>
        <table class="plist-table">
          <thead><tr><th>订单</th><th>客户</th><th>状态</th><th>金额</th></tr></thead>
          <tbody>
            <tr><td>SO-20261118-0427</td><td>杭州青野贸易</td><td><span class="tag warn">待审核</span></td><td>¥ 4,286.00</td></tr>
            <tr><td>SO-20261118-0426</td><td>苏州青禾</td><td><span class="tag">已完成</span></td><td>¥ 1,980.00</td></tr>
            <tr><td>SO-20261118-0425</td><td>南京栖木</td><td><span class="tag">已完成</span></td><td>¥ 760.00</td></tr>
            <tr><td>SO-20261117-0398</td><td>成都云边</td><td><span class="tag warn">待审核</span></td><td>¥ 2,340.00</td></tr>
            <tr><td>SO-20261117-0397</td><td>广州木棉</td><td><span class="tag">已完成</span></td><td>¥ 5,120.00</td></tr>
          </tbody>
        </table>
        <div style="display:flex;justify-content:space-between;margin-top:12px;font-size:10.5px;color:#A3AEA5">
          <span>第 1 / 3 页</span><span>下一页 ›</span>
        </div>
      </div>`;
  }

  function auditPage() {
    return `
      ${PNAV}
      <div class="pbody">
        <div class="pcrumb">订单 / 审核记录</div>
        <div class="ptitle">审核记录</div>
        <div class="psub"><span>最近 30 天</span><span>·</span><span>共 42 条</span></div>
        <table class="plist-table">
          <thead><tr><th>时间</th><th>订单</th><th>操作人</th><th>结果</th></tr></thead>
          <tbody>
            <tr><td>11-18 09:13</td><td>SO-20261118-0427</td><td>李珂</td><td><span class="tag warn">提交失败</span></td></tr>
            <tr><td>11-17 16:20</td><td>SO-20261117-0398</td><td>王敏</td><td>驳回 · 缺发票</td></tr>
            <tr><td>11-17 15:02</td><td>SO-20261117-0397</td><td>系统</td><td>风控通过</td></tr>
            <tr><td>11-17 14:58</td><td>SO-20261117-0397</td><td>李珂</td><td>提交审核</td></tr>
            <tr><td>11-16 11:30</td><td>SO-20261116-0312</td><td>王敏</td><td>通过</td></tr>
          </tbody>
        </table>
      </div>`;
  }

  function demo(opts) {
    const kind = opts.kind || 'detail';
    if (kind === 'list') return `<div class="demo">${listPage()}</div>`;
    if (kind === 'audit') return `<div class="demo">${auditPage()}</div>`;
    return `<div class="demo">${detailPage(!!opts.pins)}</div>`;
  }

  /* ---------------- 问题清单 ---------------- */
  function queue(mode) {
    const rows = ISSUES.map((it) => `
      <a class="qi ${mode === 'annotate' && it.id === 1 ? 'on' : ''} ${it.selected ? 'sel' : ''}"
         href="${link('issues/issue.html')}">
        <span class="chk"></span>
        <span class="pr ${it.pri}"></span>
        <span class="tt">${it.title}</span>
        <span class="status ${it.status}"><i></i>${it.statusText}</span>
      </a>`).join('');

    const draft = ISSUES.filter((i) => i.status === 'draft').length;
    const ai = ISSUES.filter((i) => i.status === 'ai').length;
    const review = ISSUES.filter((i) => i.status === 'review').length;

    return `
      <div class="qhead">
        <span class="t">本次问题</span><span class="n">${ISSUES.length}</span>
        <span class="sel">已选 ${ISSUES.filter((i) => i.selected).length} 条</span>
      </div>
      <div class="qlist">${rows}</div>
      <div class="qfoot">
        <span>${draft} 条待提交</span><span class="bar"><i style="width:${draft / ISSUES.length * 100}%"></i></span>
        <span>${ai} 条 AI 处理中 · ${review} 条待验收</span>
        <div class="grow"></div>
        <a class="btn primary sm" href="${link('handoff/handoff.html')}">交给 AI 处理<span class="count">${draft}</span></a>
      </div>`;
  }

  /* ---------------- 看板 ---------------- */
  function card(it, done) {
    return `
      <a class="icard" href="${link('issues/issue.html')}" data-issue="${it.id || 0}">
        <span class="pick"></span>
        <span class="accent" style="background:${it.pri === 'h' ? 'var(--high)' : it.pri === 'm' ? 'var(--mid)' : 'var(--low)'}"></span>
        <div class="top"><span class="pri ${it.pri}">${PRI[it.pri]}</span><span>${it.page}</span><span style="margin-left:auto">${it.time}</span></div>
        <div class="t">${it.title}</div>
        <div class="m">${done ? '<span>你已通过</span>' : `<span>${it.shots} 张截图</span>`}
          <span class="who"><span class="a ${it.who === 'AI' ? 'ai' : ''}">${it.who}</span>${it.status === 'ai' ? '正在改' : ''}</span>
        </div>
      </a>`;
  }

  function board() {
    const cols = [
      { key: 'draft', label: '待处理', color: '#B78A5E', items: ISSUES.filter((i) => i.status === 'draft') },
      { key: 'ai', label: 'AI 处理中', color: '#C9A25E', items: ISSUES.filter((i) => i.status === 'ai') },
      { key: 'review', label: '待验收', color: '#7E9DB5', items: ISSUES.filter((i) => i.status === 'review') },
      { key: 'done', label: '已通过', color: '#8FA48F', items: PASSED.map((p, i) => ({ ...p, id: 0, status: 'done', shots: 0, who: '周', time: p.time })) }
    ];

    return cols.map((c) => `
      <section class="col ${c.key === 'done' ? 'done' : ''}">
        <div class="col-h"><span class="d" style="background:${c.color}"></span><span class="n">${c.label}</span><span class="c">${c.items.length}</span></div>
        <div class="cards">
          ${c.items.map((i) => card(i, c.key === 'done')).join('')}
          ${c.key === 'done' ? '' : '<div class="addcard">拖动或新建问题</div>'}
        </div>
      </section>`).join('');
  }

  /* ---------------- 命令面板 ---------------- */
  let cmdkState = { open: false, index: 0, items: [] };

  function palette() {
    let mask = document.querySelector('.cmdk');
    if (!mask) {
      mask = document.createElement('div');
      mask.className = 'cmdk';
      mask.innerHTML = `
        <div class="cmdk-box">
          <input id="cmdkInput" placeholder="搜索页面、项目或操作…" autocomplete="off" />
          <div class="cmdk-list" id="cmdkList"></div>
          <div class="cmdk-foot"><span>↑↓ 选择</span><span>↵ 打开</span><span>esc 关闭</span></div>
        </div>`;
      document.body.appendChild(mask);
      mask.addEventListener('click', (e) => { if (e.target === mask) closePalette(); });
      const input = mask.querySelector('#cmdkInput');
      input.addEventListener('input', () => renderPalette(input.value));
      input.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
        else if (e.key === 'Enter') { e.preventDefault(); go(); }
        else if (e.key === 'Escape') { closePalette(); }
      });
    }
    renderPalette('');
    mask.classList.add('show');
    cmdkState.open = true;
    setTimeout(() => mask.querySelector('#cmdkInput').focus(), 10);
  }

  function closePalette() {
    const mask = document.querySelector('.cmdk');
    if (mask) mask.classList.remove('show');
    cmdkState.open = false;
  }

  function renderPalette(q) {
    const list = document.getElementById('cmdkList');
    const term = (q || '').trim().toLowerCase();
    const items = PAGES.filter((p) => !term || (p.label + p.group + p.keys).toLowerCase().includes(term));
    cmdkState.items = items;
    cmdkState.index = 0;
    if (!items.length) {
      list.innerHTML = '<div class="cmdk-item" style="color:var(--faint)">没有匹配的页面</div>';
      return;
    }
    list.innerHTML = items.map((p, i) =>
      `<div class="cmdk-item ${i === 0 ? 'on' : ''}" data-href="${link(p.href)}">
        <span>${p.label}</span><span class="g">${p.group}</span>
      </div>`).join('');
    list.querySelectorAll('.cmdk-item').forEach((el) => {
      el.addEventListener('click', () => { location.href = el.dataset.href; });
    });
  }

  function move(delta) {
    const list = document.getElementById('cmdkList');
    const nodes = list.querySelectorAll('.cmdk-item[data-href]');
    if (!nodes.length) return;
    cmdkState.index = (cmdkState.index + delta + nodes.length) % nodes.length;
    nodes.forEach((n, i) => n.classList.toggle('on', i === cmdkState.index));
    nodes[cmdkState.index].scrollIntoView({ block: 'nearest' });
  }

  function go() {
    const list = document.getElementById('cmdkList');
    const nodes = list.querySelectorAll('.cmdk-item[data-href]');
    if (nodes[cmdkState.index]) location.href = nodes[cmdkState.index].dataset.href;
  }

  /* ---------------- 交互 ---------------- */
  function toast(msg) {
    let el = document.querySelector('.toast');
    if (!el) { el = document.createElement('div'); el.className = 'toast'; document.body.appendChild(el); }
    el.textContent = msg;
    requestAnimationFrame(() => el.classList.add('show'));
    clearTimeout(el._t);
    el._t = setTimeout(() => el.classList.remove('show'), 1800);
  }

  function bind(scope) {
    (scope || document).querySelectorAll('[data-toast]').forEach((el) => {
      if (el._bound) return;
      el._bound = true;
      el.addEventListener('click', (e) => {
        e.preventDefault();
        toast(el.dataset.toast);
      });
    });
    (scope || document).querySelectorAll('[data-modal]').forEach((el) => {
      if (el._bound) return;
      el._bound = true;
      el.addEventListener('click', (e) => {
        e.preventDefault();
        const m = document.querySelector(el.dataset.modal);
        if (m) m.classList.add('show');
      });
    });
    (scope || document).querySelectorAll('[data-cmdk]').forEach((el) => {
      if (el._bound) return;
      el._bound = true;
      el.addEventListener('click', (e) => { e.preventDefault(); palette(); });
    });
    (scope || document).querySelectorAll('[data-share]').forEach((el) => {
      if (el._bound) return;
      el._bound = true;
      el.addEventListener('click', (e) => { e.preventDefault(); share(); });
    });
    (scope || document).querySelectorAll('.modal-mask').forEach((m) => {
      if (m._bound) return;
      m._bound = true;
      m.addEventListener('click', (e) => {
        if (e.target === m || e.target.dataset.close !== undefined) m.classList.remove('show');
      });
    });
  }

  let goPending = 0;
  document.addEventListener('keydown', (e) => {
    const tag = (e.target.tagName || '').toLowerCase();
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || e.target.isContentEditable) return;

    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      cmdkState.open ? closePalette() : palette();
      return;
    }
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      toast('已保存（⌘S）');
      return;
    }
    if (e.key === '?') { e.preventDefault(); shortcuts(); return; }
    if (e.key === 'g') { goPending = Date.now(); return; }
    if (goPending && Date.now() - goPending < 950) {
      const map = { w: 'workspace/workbench.html', b: 'issues/board.html', f: 'flows/flows.html', p: 'projects/list.html', s: 'settings/settings.html' };
      if (map[e.key]) { location.href = link(map[e.key]); }
      goPending = 0;
      return;
    }
    if (e.key === 'Escape') {
      closePalette();
      const drawer = document.querySelector('.qd.show');
      if (drawer) drawer.classList.remove('show');
      document.querySelectorAll('.modal-mask.show').forEach((m) => m.classList.remove('show'));
    }
  });

  /* ---------------- 分享 ---------------- */
  function share() {
    let mask = document.getElementById('shareMask');
    if (!mask) {
      mask = document.createElement('div');
      mask.className = 'modal-mask';
      mask.id = 'shareMask';
      mask.innerHTML = `
        <div class="share-box">
          <div class="share-h"><b>分享这个项目</b><span class="x" data-close>✕</span></div>
          <div class="share-b">
            <div class="form-row">
              <div class="label">评审链接</div>
              <div class="share-link">
                <input class="input" id="shareUrl" readonly value="https://stonemark.local/r/8f3a-2c" />
                <button class="btn sm" id="shareCopy">复制</button>
              </div>
            </div>
            <div class="share-row">
              <div class="form-row"><div class="label">对方可以</div>
                <select class="select"><option>查看（只读）</option><option>查看并评论</option><option>查看、评论并验收</option></select>
              </div>
              <div class="form-row"><div class="label">有效期</div>
                <select class="select"><option>7 天</option><option>30 天</option><option>永久</option></select>
              </div>
            </div>
            <div class="share-note">链接打开后只能看到这个项目的当前版本和问题列表，不能改原型，也看不到别的项目。在线评论和多人协作会在后续版本开放，现在可以先发给同事预览。</div>
          </div>
          <div class="share-f">
            <a class="btn sm ghost" href="${link('share/viewer.html')}" target="_blank">预览对方看到的样子</a>
            <div class="grow"></div>
            <button class="btn" data-close>关闭</button>
            <button class="btn primary" id="shareDone">完成</button>
          </div>
        </div>`;
      document.body.appendChild(mask);
      mask.addEventListener('click', (e) => { if (e.target === mask || e.target.dataset.close !== undefined) mask.classList.remove('show'); });
      mask.querySelector('#shareCopy').addEventListener('click', () => {
        const input = mask.querySelector('#shareUrl');
        input.select();
        try { navigator.clipboard.writeText(input.value); } catch (_) {}
        toast('链接已复制');
      });
      mask.querySelector('#shareDone').addEventListener('click', () => mask.classList.remove('show'));
    }
    mask.classList.add('show');
    bind(mask);
  }

  /* ---------------- 快捷键说明 ---------------- */
  function shortcuts() {
    let mask = document.getElementById('keysMask');
    if (!mask) {
      mask = document.createElement('div');
      mask.className = 'modal-mask';
      mask.id = 'keysMask';
      mask.innerHTML = `
        <div class="keys">
          <div class="keys-h"><b>键盘快捷键</b><span class="x" data-close>✕</span></div>
          <div class="keys-b">
            <div class="grp">全局</div>
            <div class="krow">搜索页面与操作<span class="k"><kbd>⌘</kbd><kbd>K</kbd></span></div>
            <div class="krow">打开这个说明<span class="k"><kbd>?</kbd></span></div>
            <div class="krow">关闭弹窗或抽屉<span class="k"><kbd>esc</kbd></span></div>
            <div class="grp">跳转（先按 g）</div>
            <div class="krow">工作台<span class="k"><kbd>g</kbd><kbd>w</kbd></span></div>
            <div class="krow">问题看板<span class="k"><kbd>g</kbd><kbd>b</kbd></span></div>
            <div class="krow">流程<span class="k"><kbd>g</kbd><kbd>f</kbd></span></div>
            <div class="krow">项目<span class="k"><kbd>g</kbd><kbd>p</kbd></span></div>
            <div class="krow">设置<span class="k"><kbd>g</kbd><kbd>s</kbd></span></div>
            <div class="grp">标注</div>
            <div class="krow">保存当前标注<span class="k"><kbd>⌘</kbd><kbd>S</kbd></span></div>
          </div>
        </div>`;
      document.body.appendChild(mask);
      mask.addEventListener('click', (e) => { if (e.target === mask || e.target.dataset.close !== undefined) mask.classList.remove('show'); });
    }
    mask.classList.add('show');
    bind(mask);
  }

  window.App = {
    root, link, shell, tabs, demo, queue, board, toast, bind, palette, share, shortcuts,
    issues: ISSUES, passed: PASSED,
    mount(opts = {}) {
      const params = new URLSearchParams(location.search);
      const kind = params.get('page') || opts.page || 'detail';

      const shellEl = document.getElementById('shell');
      if (shellEl) shellEl.innerHTML = shell(opts.nav);
      const tabsEl = document.getElementById('tabs');
      if (tabsEl) tabsEl.innerHTML = tabs(kind, opts.mode || 'browse');
      const demoEl = document.getElementById('demo');
      if (demoEl) demoEl.innerHTML = demo({ kind, pins: opts.pins && kind === 'detail' });
      const queueEl = document.getElementById('queue');
      if (queueEl) queueEl.innerHTML = queue(opts.mode === 'annotate' ? 'annotate' : 'browse');
      const boardEl = document.getElementById('board');
      if (boardEl) boardEl.innerHTML = board();
      bind();
    }
  };

  document.addEventListener('DOMContentLoaded', () => {
    bind();
    if (location.search.indexOf('cmdk') >= 0) setTimeout(palette, 250);
    if (location.search.indexOf('share=1') >= 0) setTimeout(share, 250);
    if (location.search.indexOf('keys=1') >= 0) setTimeout(shortcuts, 250);
  });
})();
