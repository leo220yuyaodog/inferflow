'use strict'
const $ = (id) => document.getElementById(id)
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';')
const online = document.documentElement.dataset.mode === 'server'
const repo = 'https://github.com/leo220yuyaodog/inferflow'
const tabs = ['实验台', '方案库', '配平计算', '实验记录', '知识库']
const steps = ['资源环境', '部署配置', '压测验收', '调优假设']
const labels = {}
let S = { Plans: [], Jobs: [] },
  info = {},
  p = structuredClone(initial),
  view = 0,
  step = 0,
  current = '',
  timer,
  busy = false,
  search = '',
  cloudRows = [],
  version = 0
const storeKey = 'inferflow.v1'
const job = (id) => S.Jobs.find((x) => x.ID === id)
const mode = (q) => modes[q.Mode] + (q.Mode === 'api' ? '' : q.P ? ' · ' + q.P + 'P' + q.D + 'D' : ' · 混部')
const stamp = () => new Date().toLocaleString('zh-CN', { hour12: false })
const tag = (t, cls = '') => `<span class="tag ${cls}">${esc(t)}</span>`
const button = (t, fn, cls = '') => `<button class="${cls}" onclick="${esc(fn)}">${esc(t)}</button>`
const heading = (title, sub, extra = '') =>
  `<div class="row heading"><div><h1>${title}</h1><div class="sub">${sub}</div></div><div class="row right">${extra}</div></div>`
function toast(t) {
  clearTimeout(timer)
  $('toast').textContent = t
  $('toast').hidden = false
  timer = setTimeout(() => ($('toast').hidden = true), 4500)
}
function modal(html) {
  $('content').innerHTML = html
  $('modal').showModal()
}
function download(obj, name) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([JSON.stringify(obj, null, 2)], { type: 'application/json' }))
  a.download = name + '.json'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 3000)
}
function field(k, l, opts, wide = false, hint = '') {
  labels[k] = l
  const v = p[k],
    bool = typeof v === 'boolean',
    numeric = typeof v === 'number'
  if (bool) opts = { true: '开启', false: '关闭', ...opts }
  const attr = `id="${k}" data-key="${k}"`
  let html = opts
    ? `<select ${attr}>${Object.entries(opts)
        .map(
          ([key, t]) =>
            `<option value="${esc(key)}" ${String(v) === key ? 'selected' : ''}>${esc(t)}</option>`,
        )
        .join('')}</select>`
    : ['Prompt', 'Hypothesis', 'Decision', 'PHosts', 'DHosts'].includes(k)
      ? `<textarea ${attr} rows="3">${esc(v)}</textarea>`
      : `<input ${attr} type="${numeric ? 'number' : 'text'}" step="any" value="${esc(v)}" placeholder="${esc(hint)}">`
  return `<label class="${wide ? 'full' : ''}">${l}${html}</label>`
}
function grid(...args) {
  return '<div class="grid">' + args.join('') + '</div>'
}
function chipButtons(names, fn, active) {
  return (
    '<div class="row spaced">' +
    names.map((t, i) => button(t, fn + '(' + i + ')', i === active ? 'selected' : '')).join('') +
    '</div>'
  )
}
function changeStep(i) {
  step = i
  editor()
  preview()
}
function ratio(i) {
  ;[p.P, p.D] = [
    [0, 1],
    [1, 1],
    [1, 2],
    [2, 1],
    [3, 1],
    [6, 1],
  ][i]
  editor()
  preview()
}
function preset(i) {
  const [levels, count, rate, tokens] = [
    [[1], 1, 0, 8],
    [[1, 4, 8, 16], 32, 0, 64],
    [[8], 40, 5, 64],
    [[1, 8], 16, 0, 1],
    [[1, 4], 8, 0, 1024],
  ][i]
  Object.assign(p, {
    Levels: levels,
    Count: count,
    Rate: rate,
    Tokens: tokens,
    Fixed: i === 4,
    Step: i === 3 ? 0 : 20,
  })
  editor()
  preview()
}
function chipOf(q) {
  return /950DT/i.test(q.Chip)?'950DT':/950PR/i.test(q.Chip)?'950PR':/A3|910C/i.test(q.Chip)?'A3':/A2|910B/i.test(q.Chip)?'A2':/300I/i.test(q.Chip)?'300I Duo':''
}
function openModels(){
  modal(`<h2>昇腾开放权重模型</h2>
  <p class="sub">矩阵同步于 ${catalog.asOf}。优先按 <a target="_blank" href="https://openrouter.ai/rankings">OpenRouter 周榜</a> 前十精确型号排序（截至 ${catalog.through}），其余按 Hugging Face 近 30 天下载量排列。</p>
  <div class="grid" oninput="modelRows()">
  <label>搜索型号<input type="search" id="modelQuery" placeholder="GLM / Qwen"></label>
  <label>硬件<select id="modelChip"><option value="">全部硬件</option>${['950DT','A2','A3','300I Duo'].map(c=>`<option ${c===chipOf(p)?'selected':''}>${c}</option>`).join('')}</select></label>
  <label>排序<select id="modelSort"><option>综合热度</option><option>下载量</option><option>名称</option></select></label>
  <label class="full"><input style="display:inline;width:auto" type="checkbox" id="experimental"> 包含实验性支持</label></div>
  <div class="box">支持状态来自 <a target="_blank" href="https://docs.vllm.ai/projects/ascend/en/main/user_guide/support_matrix/supported_models.html">vLLM Ascend 官方矩阵</a>，可能仅覆盖模型家族。公开权重仍需核对授权、精度、转换要求、显存和镜像。选择后仅填入 HF 仓库与版本。</div>
  <div id="matches"></div>`)
  if(location.hash==='#models')$('modelChip').value='950DT'
  modelRows()
}
function modelRows(){
  const card=$('modelChip').value,key=$('modelQuery').value.toLowerCase().trim()
  const list=catalog.items.filter(m=>m.repo.toLowerCase().includes(key)&&
    Object.entries(m.hardware).some(([h,stable])=>(!card||card===h)&&(stable||$('experimental').checked)))
  if($('modelSort').selectedIndex===1)list.sort((a,b)=>b.downloads-a.downloads)
  if($('modelSort').selectedIndex===2)list.sort((a,b)=>a.repo.localeCompare(b.repo))
  $('matches').innerHTML='<h3>'+list.length+' 个公开权重仓库</h3>'+list.map(m=>`<section>
    <div class="row"><a target="_blank" href="https://huggingface.co/${esc(m.repo)}"><b>${esc(m.repo)}</b> ↗</a>
    ${button('选用','chooseModel('+catalog.items.indexOf(m)+')','right small')}</div>
    <p>${Object.entries(m.hardware).map(([h,ok])=>tag(h+(ok?'':' 实验性'),ok?'ok':'warn')).join(' ')} ${tag(m.license==='other'?'自定义许可':m.license)}</p>
    <small>${m.rank?'周榜 #'+m.rank+' · '+esc(m.tokens)+' tokens　':''}30 天下载 ${m.downloads.toLocaleString('zh-CN')}<br>矩阵条目 ${esc(m.family)} · 版本 ${m.sha.slice(0,8)}</small></section>`).join('')
}
function chooseModel(i){
  const m=catalog.items[i],card=chipOf(p)
  if(['api','adapter','docker'].includes(p.Mode))return alert('请先选择 vLLM Ascend、多机 SSH 或本地演练。已有服务的模型 ID 由服务方定义。')
  if(card&&!m.hardware[card]&&!confirm('当前机型缺少正式支持记录。仍要将权重填入方案吗？'))return
  Object.assign(p,{Model:m.repo,Revision:m.sha,Source:'hf'})
  $('modal').close()
  changeStep(1)
  toast('已锁定 HF 权重版本，请核对部署参数')
}
function openCluster() {
  if (p.Mode !== 'ssh') {
    p.Mode = 'ssh'
    p.Transfer = 'mooncake'
    p.Chip = 'Ascend 950DT'
    if (p.Image === initial.Image || p.Image.startsWith('lmsysorg/')) p.Image = info.Ascend || ''
  }
  changeStep(0)
  $('PHosts').focus()
}
function inferRatio() {
  p.P = splitIPs(p.PHosts).length
  p.D = splitIPs(p.DHosts).length
  editor()
  preview()
}
function clusterFields() {
  return `<h3>多机 SSH · 节点分配</h3>
  <p class="sub">每台机器一个实例。按角色粘贴内网 IPv4，每行一个。混部只填一个 D 地址。</p>
  <div class="grid two">${field('PHosts', 'Prefill 节点 IP')}${field('DHosts', 'Decode / 混部节点 IP')}${field('LoadHost', '代理与压测机 IP · 可以复用 P 或 D', null, true, '例如 10.0.0.13')}</div>
  <div class="row spaced">${button('按地址设置 P/D 配比', 'inferRatio()')}${online ? button('测试 SSH', "run('connect')") + button('环境联检', "run('check')") : ' '}</div>
  ${field('Image', '已验证的昇腾镜像 · 须与节点配置一致', null, true, '仓库/镜像:版本')}
  <div class="box">${online ? '控制机白名单　' + esc(info.SSH?.join('、') || '未设置 FLOW_SSH_NODES') : '公开站只做规划。先导出 JSON，再到可访问节点的控制机导入，执行 SSH 联检、部署和压测。'}
  <p>密钥、用户名、端口、跳板机在控制机的 SSH 配置中管理。请使用现场验证过的镜像，单独核对数据网卡和组网参数。</p>
  <a target="_blank" href="${repo}/blob/main/docs/ssh.md">首次接入指南 ↗</a>
  ${online ? '' : '　<a target="_blank" rel="noreferrer" href="http://127.0.0.1:8787/#ssh">打开私有执行端 ↗</a>'}</div>
  ${grid(field('Chip', '机型'), field('Slots', '每机可用逻辑设备'), field('Hourly', '集群总价 · 元 / 时'), field('Devices', '每台机器的本地设备 ID · 按 TP 从头分配', null, true), field('Region', '区域'), field('Runtime', '驱动 / CANN'))}`
}
function editor() {
  const asc = p.Mode === 'ascend' || p.Mode === 'ssh',
    api = p.Mode === 'api',
    adapter = p.Mode === 'adapter'
  $('steps').innerHTML = steps
    .map(
      (s, i) =>
        `<button class="${step === i ? 'active' : ''}" onclick="changeStep(${i})"><span>0${i + 1}</span>${s}</button>`,
    )
    .join('')
  let panels = [
    grid(field('Project', '项目'), field('Name', '方案名称'), field('Mode', '执行环境', modes)) +
      `<h3>资源清单</h3>${grid(field('Region', '云区域', null, false, '可选'), field('Node', '节点标签', null, false, '用于记录'), field('Chip', '加速卡型号'), field('Slots', '可用逻辑设备数'), field('Hourly', '整机单价 · 元 / 时'), field('Runtime', '驱动 / CANN 版本', null, false, '待核对'), field('Devices', '逻辑设备 ID · 按分配顺序排列', null, true))}
 <div class="box">${asc ? '按逻辑设备计算，双 Die 机型请先核对编号。云标签仅供归档，部署目标是运行执行端的本机。' : '资源信息用于复盘，具体设备由所选执行环境决定。'}</div>
 <div class="row">${button('导入 ECS 清单', "pick('cloud')")}${online ? button('查询华为云 ECS', 'queryCloud()') + (asc ? button('本机巡检', "run('check')") : '') : ''}</div>
 <details><summary>如何核对资源与环境？</summary><p>从华为云导出 ListServersDetails 的 JSON，选择节点后按 npu-smi info 核对设备。填写驱动、CANN、镜像版本并核对 HCCN 连通性。部署前确认端口和空闲设备。</p><a target="_blank" href="https://docs.vllm.ai/projects/ascend/en/latest/getting_started/installation.html">查看昇腾容器安装说明 ↗</a></details>`,
    api
      ? grid(field('Model', 'API 模型 ID', null, true)) +
        '<p>使用私有执行端预设的 FLOW_API 和 FLOW_TOKEN。不会启动或停止外部服务。</p>'
      : `<h2>模型与镜像</h2>${grid(field('Image', '容器镜像', null, true), field('Model', '模型仓库', null, true), field('Revision', '权重版本'), asc ? field('Source', '下载源', { hf: 'Hugging Face', modelscope: 'ModelScope' }) : '', adapter ? field('Profile', '集群配置 ID') : '')}
 <h3>实例配比</h3>${chipButtons(['混部', '1P1D', '1P2D', '2P1D', '3P1D', '6P1D'], 'ratio', ['0,1', '1,1', '1,2', '2,1', '3,1', '6,1'].indexOf([p.P, p.D].join()))}
 ${grid(field('P', 'Prefill 实例'), field('D', 'Decode 实例'), field('Transfer', 'KV 传输', asc ? { mooncake: 'Mooncake V1' } : { mooncake_tcp: 'Mooncake TCP', mooncake: 'Mooncake', nixl: 'NIXL' }), field('PT', 'P 每实例 TP'), field('DT', 'D / 混部 TP'), field('Memory', '显存使用率 %'), field('Length', '上下文上限'), asc || adapter ? field('Batch', '批次 token 预算') + field('Seqs', '最大并发序列') + field('Cache', '前缀缓存') : '')}
 <div class="box">${asc ? '混部先验证单机服务。PD 需预装 Mooncake、配置网卡和代理脚本。建议固定镜像摘要和权重提交号。' : adapter ? '多机、EP 和特定集群参数由管理员在集群适配器中定义。' : '演练阶段只模拟流式响应，性能数据不能用于选型。'}</div>`,
    `<h2>请求负载</h2>${chipButtons(['冒烟', '阶梯并发', '固定速率', '短输出探测', '长输出探测'], 'preset')}
 ${grid(field('Levels', '并发档位 · 逗号分隔'), field('Count', '每档请求数'), field('Rate', '目标 RPS · 0 不限'), field('Warmup', '预热请求数'), field('Tokens', '最大输出 tokens'), field('Fixed', '输出策略', { true: '固定并校验', false: '自然结束' }), field('Dataset', '负载标签'), field('Repeat', '文本重复次数'), field('Unique', '请求前缀', { true: '逐请求变化', false: '相同文本' }), field('Prompt', '提示词', null, true))}
 <h3>验收目标</h3>${grid(field('First', 'TTFT P50 < ms'), field('Step', 'TPOT P50 < ms'))}
 <p class="sub">0 表示不考核。固定长度依赖 ignore_eos 与 usage。探测仅改变输出长度，不能代替隔离测试。不同前缀不保证零缓存命中。</p>`,
    grid(
      field('Owner', '负责人'),
      field('PQ', '单 P 达标 req/s'),
      field('DQ', '单 D 组达标 req/s'),
      field(
        'Base',
        '对照实验',
        { '': '无基线', ...Object.fromEntries(S.Jobs.map((j) => [j.ID, j.Start + ' · ' + j.Plan.Name])) },
        true,
      ),
      field('Hypothesis', '本轮改动、原因与预期', null, true),
      field('Decision', '验收条件与回退方案', null, true),
    ) +
      '<div class="box">建议每次只改变一个变量。实验结束后，在记录里补充现象、结论与下一步。保存后可从知识库复用这套配置。</div>',
  ]
  if (p.Mode === 'ssh')
    panels[0] =
      grid(field('Project', '项目'), field('Name', '方案名称'), field('Mode', '执行环境', modes)) +
      clusterFields()
  if(!api&&!adapter)panels[1]=button('从昇腾模型库选用','openModels()')+'<p></p>'+panels[1]
  $('fields').innerHTML = panels[step]
  $('foot').innerHTML =
    (step ? button('上一步', 'changeStep(' + (step - 1) + ')') : '') +
    `<span class="sub">${step + 1} / 4</span><div class="right">${step < 3 ? button('下一步 · ' + steps[step + 1], 'changeStep(' + (step + 1) + ')', 'primary') : button('保存方案', 'savePlan()', 'primary')}</div>`
}
$('fields').oninput = (e) => {
  const el = e.target,
    k = el.dataset.key
  if (!k) return
  p[k] =
    k === 'Levels'
      ? el.value.split(/[,，\s]+/).map(Number)
      : typeof initial[k] === 'boolean'
        ? el.value === 'true'
        : typeof initial[k] === 'number'
          ? Number(el.value)
          : el.value
  if (k === 'Devices') p.Devices = p.Devices.replace(/，/g, ',').replace(/\s/g, '')
  if(k==='Model'&&catalog.items.some(m=>m.sha===p.Revision&&m.repo!==p.Model))p.Revision=$('Revision').value='main'
  if (k === 'Mode') {
    if (p.Mode === 'ssh') {
      p.Mode = 'ascend'
      openCluster()
      return
    }
    if (p.Mode === 'docker') {
      p.Image = info.Image || 'lmsysorg/sglang:latest'
      p.Transfer = 'mooncake_tcp'
    }
    if (p.Mode === 'ascend') {
      p.Image = info.Ascend || initial.Image
      p.Transfer = 'mooncake'
    }
    editor()
  }
  if (k === 'Source') p.Revision = $('Revision').value = p.Source === 'hf' ? 'main' : 'master'
  preview()
}
function diagram(q) {
  const box = (x, y, w, h, t, col) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="7" stroke="${col}" fill="${col}" fill-opacity=".12"/><text x="${x + w / 2}" y="${y + h / 2 + 5}" font-size="14" text-anchor="middle" fill="${col}">${t}</text>`
  const stack = (x, n, tp, label, color) =>
    Array.from({ length: Math.min(3, n) }, (_, i) => {
      const y = 75 - (Math.min(3, n) - 1) * 22 + i * 44
      return box(x, y, 114, 34, (i === 2 && n > 3 ? '+' + (n - 2) : label + (i + 1)) + ' · TP ' + tp, color)
    }).join('')
  const single = !q.P || q.Mode === 'api'
  return `<svg viewBox="0 0 390 172" role="img" aria-label="服务拓扑预览">
 <defs><pattern id="dot" width="12" height="12" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".9" fill="#ffffff25"/></pattern></defs>
 <rect width="390" height="172" fill="url(#dot)"/>
 ${
   single
     ? box(94, 61, 202, 50, q.Mode === 'api' ? 'OpenAI API' : '混部 · TP ' + q.DT, '#8ee4d0')
     : stack(9, q.P, q.PT, 'P', '#ffc4a5') +
       stack(267, q.D, q.DT, 'D', '#82e2cf') +
       '<path d="M123 92H255m-7 -5 7 5-7 5" stroke="#cad9eb" fill="none" stroke-width="1.6"/><text x="193" y="80" text-anchor="middle" fill="#cbd6eb">KV Cache</text>'
 }
 </svg>`
}
function changed(q) {
  let b = job(q.Base)
  if (!b) return '选择一条历史实验作为基线，即可比较配置。'
  return (
    diff(b.Plan, q)
      .map((k) =>
        esc((labels[k] || k) + '　' + String(b.Plan[k]).slice(0, 50) + ' → ' + String(q[k]).slice(0, 50)),
      )
      .join('<br>') || '与基线配置一致'
  )
}
function preview() {
  let map,
    error = ''
  try {
    map = shape(p)
    validate(p)
  } catch (e) {
    error = e.message
  }
  $('primary').textContent = online ? (p.Mode === 'api' ? '启动压测' : '一键运行') : '导出执行方案'
  $('sub').textContent = online
    ? '在私有环境执行，结果自动写入实验记录。'
    : '在浏览器里规划、校验与复盘。导出方案后可在私有执行端运行。'
  $('summary').innerHTML =
    `<section class="dark"><div class="row"><h2>服务拓扑</h2><span class="tag right">${esc(mode(p))}</span></div>
 ${map ? diagram(p) : ''}
 <div class="metrics">${[
   ['逻辑设备', map?.need || '—'],
   ['并发档位', p.Levels.length],
   ['计量请求', p.Levels.length * p.Count],
 ]
   .map(([a, b]) => `<div><small>${a}</small><b>${b}</b></div>`)
   .join('')}</div>
 ${p.PQ && p.DQ && p.P && p.Mode !== 'api' ? '<p>理论上限 ' + Math.min(p.PQ * p.P, p.DQ * p.D).toFixed(2) + ' req/s</p>' : ''}</section>`
  $('inspect').innerHTML =
    p.Mode === 'ssh' && map
      ? `<section><h2>远程任务清单</h2><div class="scroll"><table><tr><th>角色</th><th>节点</th><th>设备 ID</th><th>端口</th></tr>${map.workers.map((w) => `<tr><td>${w.role}</td><td>${esc(w.ip)}</td><td>${w.ids.join(', ')}</td><td>${w.port}</td></tr>`).join('')}<tr><td>路由 / 压测</td><td>${esc(p.LoadHost)}</td><td>—</td><td>18980</td></tr></table></div><p>SSH 联检 → 各机准备权重 → 并行拉起模型 → 代理探测 → 远程压测 → 指标回传</p></section>`
      : map?.workers.length
        ? `<section><h2>设备分配预览</h2><div class="scroll"><table><tr><th>实例</th><th>逻辑设备 ID</th><th>服务端口</th></tr>${map.workers.map((w) => `<tr><td>${w.role}</td><td>${w.ids.join(', ')}</td><td>${w.port}</td></tr>`).join('')}</table></div><p class="sub">${p.Mode === 'ascend' ? '仅分配已列出的设备。请核对实际可用数量与空闲情况。' : '按 TP 估算，实际映射以执行环境为准。'}</p></section>`
        : ''
  $('changes').innerHTML =
    '<h2>对照实验</h2>' +
    changed(p) +
    '<div class="bottom">' +
    button('编辑调优假设', 'changeStep(3)') +
    '</div>'
  controls(error)
  const model=catalog.items.find(m=>m.repo===p.Model)
  if(model&&['ascend','ssh'].includes(p.Mode)&&!model.hardware[chipOf(p)])
    $('execute').insertAdjacentHTML('afterbegin','<div class="box warn">当前硬件在该模型矩阵中缺少正式支持记录，请先核实。</div>')
}
function controls(error = '') {
  let j = S.Jobs[0],
    svc = S.Service
  $('execute').innerHTML =
    '<h2>' +
    (online ? '执行控制' : '方案检查') +
    '</h2>' +
    (error
      ? `<div class="box warn">${esc(error)}</div>`
      : `<div class="box ok">表单校验通过 · ${esc(p.Model)}</div>`) +
    (online
      ? `${svc ? `<div class="box">已登记服务 · ${esc(svc.Name)}<p class="row">${button('载入服务', 'loadPlan(S.Service)')}${button('停止服务', "run('stop')", 'red')}</p></div>` : ''}
 <div class="row">${p.Mode === 'api' ? '' : button('准备资源', "run('prepare')") + button('启动服务', "run('deploy')")}${button('仅压测', "run('bench')")}</div>
 <p class="sub">${p.Mode === 'demo' ? '模拟数据不代表设备性能。' : p.Mode === 'api' ? '只请求管理员指定的接口。' : '一键运行会同步资源、启动服务并压测。完成后保留服务，变更部署前请先停止。'}</p>
 ${j ? `<div class="row">${tag(actions[j.Action] + ' · ' + j.Status)}${button('查看记录', 'inspectJob(0)')}${info.Busy ? button('取消任务', "run('cancel')", 'red') : ''}</div><pre>${esc((j.Logs || []).slice(-4).join('\n'))}</pre>` : ''}`
      : `<p>静态版不会连接云主机，也不会上传方案。可导入执行结果或手动记录实测数据。</p>
 <div class="row">${button('录入测点', 'manual()')}${button('查看示例复盘', 'example()')}</div><p><a href="${repo}/releases" target="_blank">下载私有执行端 ↗</a></p>`)
  $('primary').disabled = online && !!info.Busy
}
function loadPlan(q) {
  p = planFrom(q)
  step = 0
  tab(0)
  scrollTo(0, 0)
}
function tab(n) {
  view = n
  search = ''
  $('work').hidden = n !== 0
  $('other').hidden = n === 0
  $('tabs').innerHTML = tabs.map((s, i) => button(s, 'tab(' + i + ')', i === n ? 'active' : '')).join('')
  if (!n) {
    editor()
    preview()
  } else render()
}
function primaryAction() {
  try {
    validate(p)
    if (online) run(p.Mode === 'api' ? 'bench' : 'all')
    else download(p, p.Name)
  } catch (e) {
    toast(e.message)
  }
}
function persist(next) {
  try {
    localStorage.setItem(storeKey, JSON.stringify(next))
  } catch {
    throw Error('浏览器存储不可用或已满，请导出备份')
  }
  S = next
}
async function refresh() {
  const v = ++version
  try {
    let r = await fetch('/api', { cache: 'no-store' })
    if (!r.ok) throw Error()
    const x = await r.json()
    if (v !== version) return
    x.State.Plans ??= []
    x.State.Jobs ??= []
    const first = !info.State,
      changed = JSON.stringify(x) !== JSON.stringify(info)
    info = x
    S = x.State
    S.Plans ??= []
    S.Jobs ??= []
    $('status').textContent = info.Busy ? '● 执行中' : '● 私有执行端'
    if (first) {
      if (info.Ascend) p.Image = info.Ascend
      else p.Mode = 'demo'
      tab(0)
      if(location.hash==='#ssh')openCluster()
    } else if (changed) {
      if (view === 0) preview()
      else if (
        view === 2 ||
        $('review')?.dataset.dirty === 'yes' ||
        document.activeElement?.matches('input,textarea,select')
      )
        return
      else render()
    }
  } catch {
    $('status').textContent = '连接中断 · 重试中'
  }
}
async function post(Action, extra = {}) {
  if (!online || busy) return false
  busy = true
  try {
    let r = await fetch('/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ Action, Plan: p, ...extra }),
    })
    if (!r.ok) throw Error(await r.text())
    await refresh()
    return true
  } catch (e) {
    toast(e.message)
    return false
  } finally {
    busy = false
  }
}
async function run(a) {
  try {
    if (a === 'connect') nodeMap(p)
    else if (!['stop', 'cancel'].includes(a)) validate(p)
  } catch (e) {
    return toast(e.message)
  }
  if (a === 'stop' && !confirm('停止本执行端登记的服务？')) return
  if (
    p.Mode === 'ssh' &&
    ['all', 'prepare', 'deploy', 'bench'].includes(a) &&
    !confirm(
      actions[a] +
        ' · ' +
        mode(p) +
        '\n工作节点 ' +
        nodeMap(p).join('、') +
        '\n压测机 ' +
        p.LoadHost +
        '\n模型 ' +
        p.Model +
        '\n请确认设备分配和负载。',
    )
  )
    return
  if (await post(a)) {
    current = ''
    toast('已提交 · ' + (actions[a] || '取消'))
  }
}
async function savePlan() {
  try {
    validate(p)
    const keep = S.Plans.filter((q) => q.Name !== p.Name || q.Project !== p.Project)
    if (keep.length < S.Plans.length && !confirm('覆盖当前项目的同名方案？历史实验仍保留。')) return
    if (online) {
      if (!(await post('save'))) return
    } else persist({ ...S, Plans: [structuredClone(p), ...keep] })
    toast('已保存，可在方案库载入')
  } catch (e) {
    toast(e.message)
  }
}
async function removePlan(i) {
  if (!confirm('删除此方案？')) return
  if (online) await post('delete', { Plan: S.Plans[i] })
  else persist({ ...S, Plans: S.Plans.filter((_, n) => n !== i) })
  render()
}
function pick(type = 'plan') {
  let f = $('file')
  f.value = ''
  f.onchange = async () => {
    try {
      const file = f.files[0]
      if (!file) return
      if (file.size > 4e6) throw Error('仅支持 4 MB 以内的 JSON')
      let o = JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
      if (type === 'cloud') return chooseCloud(o)
      if (o.Plan && o.Results && !online) {
        const j = jobFrom(o)
        if (job(j.ID) && !confirm('已有相同实验 ID，替换当前记录吗？')) return
        persist({ ...S, Jobs: [j, ...S.Jobs.filter((x) => x.ID !== j.ID)] })
        inspectJob(0)
      } else {
        loadPlan(planFrom(o.Plan || o))
        toast('已载入方案，请核对后保存')
      }
    } catch (e) {
      toast(e.message)
    }
  }
  f.click()
}
async function queryCloud() {
  try {
    let r = await fetch('/cloud', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    if (!r.ok) throw Error(await r.text())
    chooseCloud(await r.json())
  } catch (e) {
    toast(e.message)
  }
}
function chooseCloud(o) {
  const a = o.Servers || o.servers
  if (!Array.isArray(a) || !a.length) throw Error('未找到 ECS 列表，请导入 ListServersDetails JSON')
  cloudRows = a.slice(0, 100).map((x) => ({
    name: String(x.name || x.Name || ''),
    flavor: x.flavor?.id || x.Flavor?.ID,
    status: x.Status || x.status,
    region: String(o.Region || p.Region),
  }))
  modal(
    '<h2>选择资源标签</h2><p>最多显示 100 台。不会切换部署主机。</p>' +
      cloudRows
        .map(
          (x, i) =>
            '<p>' + button([x.name, x.flavor, x.status].join(' · '), 'selectCloud(' + i + ')') + '</p>',
        )
        .join(''),
  )
}
function selectCloud(i) {
  const x = cloudRows[i]
  p.Node = x.name
  p.Region = x.region
  $('modal').close()
  cloudRows = []
  editor()
  preview()
}
function render() {
  if (view === 1) {
    $('other').innerHTML =
      heading(
        '方案库',
        '按项目保存，导出 JSON 后可在其他终端复用。',
        button('导入方案', 'pick()') + button('新建方案', 'loadPlan(initial)', 'primary'),
      ) +
      '<div class="grid cards">' +
      S.Plans.map(
        (q, i) =>
          `<section>${tag(q.Project)}<h2>${esc(q.Name)}</h2><p>${esc(mode(q))}</p><div class="box">${esc(q.Model)}<br>并发 ${q.Levels.join(' → ')} · 每档 ${q.Count} 次</div><div class="row">${button('载入', 'loadPlan(S.Plans[' + i + '])', 'primary')}${button('导出', 'download(S.Plans[' + i + '],"plan")')}${button('删除', 'removePlan(' + i + ')')}</div></section>`,
      ).join('') +
      '</div>' +
      (!S.Plans.length ? '<section>暂无方案。可从实验台保存配置，或导入团队分享的方案。</section>' : '')
  } else if (view === 2) calculator()
  else if (view === 3) records()
  else if (view === 4) library()
}
function calculator() {
  let entries = [
    ['qp', '单 P 达标 req/s', p.PQ || 8],
    ['qd', '单 D 组输出 tok/s', p.DQ ? p.DQ * 1024 : 24000],
    ['len', '固定输出 tokens', 1024],
    ['pc', '单 P 设备数', p.PT],
    ['dc', '单 D 组设备数', p.DT],
    ['groups', 'D 组数', p.D],
  ]
  $('other').innerHTML =
    heading('PD 配平计算', '用同一负载和 SLO 下的隔离测点，估算相邻配比。默认数字仅供演算。') +
    `<div class="split"><section><h2>输入达标能力</h2><div class="grid" oninput="calc()">${entries.map(([k, l, v]) => `<label>${l}<input id="${k}" type="number" step="any" value="${v}"></label>`).join('')}</div><div id="answer"></div></section>
 <section><h2>验证顺序</h2><p>1　固定输入分布、输出长度、缓存策略与验收目标。</p><p>2　分别测出 P 的达标请求速率，以及 D 组在 TPOT 约束下的输出吞吐。</p><p>3　用输出吞吐除以固定长度，得到 D 组请求速率。再除以单 P 请求速率，向上取整。</p><p>4　联测相邻配比，比较达标 req/s、每设备吞吐和成本。</p><div class="box warn">这里只做线性容量估算，未计入传输损耗、排队和跨机通信。EP 组设备数不一定等于 TP。</div></section></div>`
  calc()
}
function calc() {
  let [a, b, l, c, d, g] = ['qp', 'qd', 'len', 'pc', 'dc', 'groups'].map((k) => +$(k).value)
  try {
    const { n, q, rows } = balance(a, b, l, c, d, g)
    $('answer').innerHTML =
      `<div class="box ok">单 D 组 ${q.toFixed(2)} req/s　·　建议验证 ${n}P${g}D</div>
  <div class="scroll"><table><tr><th>配比</th><th>设备</th><th>理论 req/s</th><th>瓶颈</th><th>tok/s/设备</th></tr>${rows.map((r) => `<tr><td>${r.x}P${g}D</td><td>${r.cards}</td><td>${r.rate.toFixed(2)}</td><td>${r.side}</td><td>${r.tps.toFixed(2)}</td></tr>`).join('')}</table></div>` +
      '<p>' +
      button('带回配比和 QPS', 'applyRatio(' + [n, g, a, q].join(',') + ')', 'primary') +
      '</p><small>带回后请单独核对 TP、设备和组网方式。</small>'
  } catch (e) {
    $('answer').textContent = e.message
  }
}
function applyRatio(P, D, PQ, DQ) {
  loadPlan({ ...p, P, D, PQ, DQ })
}
function inspectJob(i) {
  current = S.Jobs[i].ID
  tab(3)
  scrollTo(0, 0)
}
function derive(i) {
  let j = S.Jobs[i]
  loadPlan({ ...j.Plan, Base: j.ID, Hypothesis: j.Next || '', Name: j.Plan.Name + ' · 迭代' })
}
function applyTest() {
  const j = job(current),
    a = recommend(j)
  loadPlan({ ...j.Plan, ...a.patch, Base: j.ID, Hypothesis: a.test, Name: j.Plan.Name + ' · 复测' })
  changeStep(2)
}
function evidence(j) {
  const a = recommend(j)
  if (!a) return ''
  const rows = j.Results.map(
    (r) =>
      '<tr>' +
      [
        r.Concurrency,
        r.MeanInput || '—',
        r.MeanOutput || '—',
        r.InputTPS || '—',
        r.CachedPct == null ? '—' : r.CachedPct + '%',
        r.Step95 || '—',
        r.Seconds || '—',
      ]
        .map((v) => '<td>' + v + '</td>')
        .join('') +
      '</tr>',
  ).join('')
  return (
    '<details><summary>输入、缓存与长尾延迟</summary><div class="scroll"><table><tr><th>并发</th><th>平均输入</th><th>平均输出</th><th>输入 tok/s</th><th>缓存占比</th><th>TPOT P95</th><th>用时 s</th></tr>' +
    rows +
    '</table></div><small>长度按 token 计。缓存占比为接口报告的缓存 token 数除以输入总量，缺失值显示为 —。</small></details>' +
    '<div class="box"><b>下一轮建议</b><p>' +
    esc(a.why) +
    ' ' +
    esc(a.test) +
    '</p>' +
    (a.patch ? button('生成复测方案', 'applyTest()') : '') +
    '</div>'
  )
}
function table(j) {
  if (!j.Results?.length) return ''
  const max = Math.max(1, ...j.Results.map((r) => r.RPS)),
    q = j.Plan,
    devices = q.P * q.PT + q.D * q.DT
  const cost = (r) => (q.Hourly && r.TPS ? ((q.Hourly * 1e6) / (3600 * r.TPS)).toFixed(2) : '—')
  return `<h2>${esc(q.Name)} · ${esc(mode(q))}</h2><div class="scroll"><table><tr>${['并发', '成功 / 失败', 'req/s', '输出 tok/s', '每设备 tok/s', '元/百万输出', 'TTFT P50', 'TTFT P95', 'TPOT P50', 'E2E P50', 'P95', 'P99', 'SLO'].map((x) => '<th>' + x + '</th>').join('')}</tr>
 ${j.Results.map((r) => `<tr>${[r.Concurrency, r.OK + ' / ' + r.Failed, r.RPS + '<div class="line" style="width:' + (r.RPS / max) * 100 + '%"></div>', r.TPS || '—', r.TPS && devices && ['docker', 'ascend'].includes(q.Mode) ? (r.TPS / devices).toFixed(1) : '—', cost(r), r.First || '—', r.TTFT || '—', r.Step || '—', r.P50 || '—', r.P95 || '—', r.P99 || '—', tag(verdict(q, r), verdict(q, r) === '达标' ? 'ok' : 'warn')].map((x) => '<td>' + x + '</td>').join('')}</tr>`).join('')}</table></div><small>延迟单位 ms · TTFT / TPOT P50 严格低于 ${q.First} / ${q.Step} ms，0 不考核。成本按整机单价估算。</small>`
}
function example() {
  const x = {
    ID: '1001',
    Start: '演示数据',
    Action: 'sample',
    Status: '示例',
    Plan: {
      ...initial,
      Project: '教学示例',
      Name: '并发扫描',
      Mode: 'demo',
      Count: 100,
      Levels: [4, 16, 32],
    },
    Results: [
      [4, 3.8, 110, 10],
      [16, 12.2, 220, 14],
      [32, 15.1, 650, 26],
    ].map(([Concurrency, RPS, First, Step]) => ({
      Concurrency,
      RPS,
      First,
      Step,
      OK: 100,
      TPS: Math.round(RPS * 32),
    })),
    Note: '并发 32 的吞吐较高，但 TPOT 超标。',
    Verdict: '待验证',
    Conclusion: '本轮达标档位中，并发 16 的吞吐最高。',
    Next: '固定模型与输入，补测 20、24、28 并发。',
  }
  if (!job(x.ID)) persist({ ...S, Jobs: [jobFrom(x), ...S.Jobs] })
  inspectJob(S.Jobs.findIndex((j) => j.ID === x.ID))
}
function manual() {
  try {
    validate(p)
  } catch (e) {
    return toast(e.message)
  }
  const fields = [
    ['Concurrency', '并发', p.Levels[0]],
    ['OK', '成功', p.Count],
    ['Failed', '失败', 0],
    ['RPS', '请求 / 秒'],
    ['TPS', '输出 tok/s'],
    ['First', 'TTFT P50 ms'],
    ['Step', 'TPOT P50 ms'],
    ['P95', 'E2E P95 ms'],
  ]
  modal(
    '<h2>录入外部测点</h2><p>按当前方案记录一次测量。未采集的指标可留空。</p><form id="measure"><div class="grid two">' +
      fields
        .map(
          ([k, t, v]) =>
            `<label>${t}<input name="${k}" type="number" min="0" step="any" value="${v ?? ''}" ${k === 'RPS' ? 'required' : ''}></label>`,
        )
        .join('') +
      '</div><p><button class="primary">归档测点</button></p><div id="measureErr" class="red"></div></form>',
  )
  $('measure').onsubmit = (e) => {
    e.preventDefault()
    try {
      const r = Object.fromEntries(new FormData(e.target))
      const q = { ...p, Levels: [+r.Concurrency], Count: +r.OK + +r.Failed }
      const j = jobFrom({
        Plan: q,
        ID: String(Date.now()),
        Start: stamp(),
        Results: [r],
        Status: '手工录入',
        Action: 'manual',
      })
      persist({ ...S, Jobs: [j, ...S.Jobs] })
      $('modal').close()
      inspectJob(0)
    } catch (err) {
      $('measureErr').textContent = err.message
    }
  }
}
function records() {
  const j = job(current) || S.Jobs[0]
  const title = heading(
    '实验记录',
    '每轮保存参数、性能与交接结论。' + (online ? '' : '浏览器数据仅保存在当前设备，请及时导出。'),
    online ? '' : button('导入实验', 'pick()') + button('查看示例', 'example()'),
  )
  if (!j) {
    $('other').innerHTML = title + '<section>暂无实验。可到实验台运行任务或录入测点。</section>'
    return
  }
  current = j.ID
  const q = j.Plan,
    b = job(q.Base),
    r = best(j),
    i = S.Jobs.indexOf(j)
  const exampleWarning =
    j.Action === 'sample' || q.Mode === 'demo'
      ? '<p class="box warn">模拟或教学数据，不代表真实硬件能力。</p>'
      : ''
  const summary = r
    ? '已测达标档位中，并发 ' + r.Concurrency + ' 的吞吐最高，达到 ' + r.RPS + ' req/s。'
    : '本轮尚无达标测点，请检查失败数、指标完整性及验收目标。'
  $('other').innerHTML =
    title +
    `<div class="spaced"><select aria-label="选择实验" onchange="inspectJob(+this.value)">${S.Jobs.map((x, k) => `<option value="${k}" ${j === x ? 'selected' : ''}>${esc([x.Start, x.Plan.Project, x.Plan.Name, actions[x.Action], x.Status].join('　'))}</option>`).join('')}</select></div>
 <section><div class="row">${tag(j.Status)}${esc(q.Project + ' / ' + q.Name)}<div class="row right">${button('导出实验', 'download(job(current),"experiment")')}${button('载入配置', 'loadPlan(job(current).Plan)')}${button('以此为基线', 'derive(' + i + ')', 'primary')}</div></div>
 ${exampleWarning}<p>${esc(q.Hypothesis || '未填写假设')}</p><p class="sub">${esc(q.Decision)}</p>
 ${j.Results?.length ? '<div class="box">' + summary + '</div>' : ''}
 ${table(j)}
 ${j.Status === '运行中' ? '' : evidence(j)}
 ${b ? '<div class="box">对照 ' + esc(b.Start) + '<br>' + changed(q) + '</div>' + table(b) : ''}
 <details><summary>配置快照</summary><pre>${esc(JSON.stringify(q, null, 2))}</pre></details>
 ${j.Logs?.length ? '<details ' + (j.Status === '完成' ? '' : 'open') + '><summary>执行日志</summary><pre>' + esc(j.Logs.join('\n')) + '</pre></details>' : ''}</section>
 <section id="review"><h2>调优复盘</h2>
 <div class="grid two" oninput="document.getElementById('review').dataset.dirty='yes'">
 <label>观察到的现象<textarea id="note" rows="3">${esc(j.Note)}</textarea></label>
 <label>原因、有效改动与适用范围<textarea id="conclusion" rows="3">${esc(j.Conclusion)}</textarea></label>
 <label>下一步与交接<textarea id="next">${esc(j.Next)}</textarea></label>
 <label>结论状态<select id="verdict">${['待验证', '采纳', '回退'].map((t) => '<option ' + (j.Verdict === t ? 'selected' : '') + '>' + t + '</option>').join('')}</select></label></div>
 <p>${button('保存到知识库', 'annotate()', 'primary')}</p></section>`
}
async function annotate() {
  const x = {
    ID: current,
    Note: $('note').value,
    Conclusion: $('conclusion').value,
    Next: $('next').value,
    Verdict: $('verdict').value,
  }
  if (!x.Note && !x.Conclusion && !x.Next) return toast('请至少填写一项复盘内容')
  if (online) {
    if (!(await post('note', x))) return
  } else persist({ ...S, Jobs: S.Jobs.map((j) => (j.ID === current ? { ...j, ...x } : j)) })
  tab(4)
  toast('复盘已保存，后续可从知识库派生实验')
}
function library() {
  $('other').innerHTML =
    heading('调优知识库', '保留有效改动、失败原因和下一步，复用时带上实验基线。') +
    `<p><input type="search" placeholder="搜索项目、模型、参数或现象" value="${esc(search)}" oninput="search=this.value;findNotes()"></p><div id="notes" class="grid two cards"></div>`
  findNotes()
}
function findNotes() {
  $('notes').innerHTML =
    S.Jobs.map((j, i) => {
      if (
        !(j.Note || j.Conclusion || j.Next) ||
        !JSON.stringify([j.Plan, j.Note, j.Conclusion, j.Next, j.Verdict])
          .toLowerCase()
          .includes(search.toLowerCase())
      )
        return ''
      return `<section>${tag(j.Verdict || '待验证', j.Verdict === '采纳' ? 'ok' : '')} ${tag(j.Plan.Project)}<h2>${esc(j.Plan.Name)}</h2><div class="sub">${esc(j.Plan.Model + ' · ' + mode(j.Plan) + ' · ' + j.Start)}</div><p>${esc(j.Note)}</p><div class="box">${esc(j.Conclusion || '待补充原因')}</div><p>下一步　${esc(j.Next || '待定')}</p><div class="row">${button('查看证据', 'inspectJob(' + i + ')')}${button('复用配置', 'derive(' + i + ')', 'primary')}</div></section>`
    }).join('') || '<section>暂无匹配记录。在实验记录里保存复盘后，可在这里搜索并复用。</section>'
}
$('context').innerHTML =
  `<span>${online ? '私有工作区　/　执行与归档' : '浏览器工作区　/　数据仅保存在本机'}</span><a class="right" href="${repo}#readme" target="_blank">使用指南 ↗</a>`
$('status').textContent = online ? '连接中' : '● 静态版'
if (!online) {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey) || 'null')
    if (raw) S = { Plans: raw.Plans.map(planFrom), Jobs: raw.Jobs.map(jobFrom) }
  } catch {
    toast('浏览器本地数据读取失败')
  }
}
tab(0)
if(location.hash==='#models') openModels()
window.addEventListener('hashchange',()=>{if(location.hash==='#models'&&!$('modal').open)openModels()})
if(!online&&location.hash==='#ssh')openCluster()
window.addEventListener('hashchange',()=>{if(location.hash==='#ssh'){tab(0);openCluster()}})
if (online) {
  refresh()
  setInterval(refresh, 3000)
}
document.documentElement.dataset.ready = 'yes'
