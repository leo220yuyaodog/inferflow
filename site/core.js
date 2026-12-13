'use strict'
const modes = {
  ssh: '多机 SSH · 昇腾',
  ascend: 'vLLM Ascend',
  adapter: '集群适配器',
  api: '已有 API',
  demo: '本地演练',
  docker: 'SGLang · NVIDIA',
}
const actions = {
  connect: 'SSH 连接测试',
  check: '环境巡检',
  prepare: '准备资源',
  deploy: '部署',
  bench: '压测',
  all: '全流程',
  stop: '停止',
  manual: '录入',
  sample: '示例',
}
const initial = {
  PHosts: '',
  DHosts: '',
  LoadHost: '',
  Project: '昇腾推理验证',
  Name: '单机基线',
  Mode: 'ascend',
  Profile: 'default',
  Image: 'quay.io/ascend/vllm-ascend:v0.34.0rc1',
  Model: 'Qwen/Qwen2.5-0.5B-Instruct',
  Revision: 'main',
  Source: 'hf',
  Region: '',
  Node: '',
  Chip: 'Ascend 910B',
  Runtime: '',
  Slots: 8,
  Devices: '0,1,2,3,4,5,6,7',
  Hourly: 0,
  P: 1,
  D: 1,
  PT: 1,
  DT: 1,
  Memory: 85,
  Length: 8192,
  Transfer: 'mooncake',
  Batch: 8192,
  Seqs: 128,
  Cache: false,
  Levels: [1, 4, 8],
  Rate: 0,
  Count: 12,
  Tokens: 32,
  Warmup: 1,
  Repeat: 1,
  Prompt: '请解释大模型中的 KV Cache。',
  Unique: true,
  First: 2000,
  Step: 20,
  Fixed: false,
  Base: '',
  Hypothesis: '',
  Decision: '',
  PQ: 0,
  DQ: 0,
  Owner: '',
  Dataset: '通用问答',
}
function planFrom(x) {
  if (!x || !Object.hasOwn(modes, x.Mode) || !Array.isArray(x.Levels))
    throw Error('请选择 InferFlow 方案或实验 JSON')
  const p = {}
  for (const [k, v] of Object.entries(initial)) {
    const a = x[k] ?? v
    if (k === 'Levels') p[k] = a.map(Number)
    else if (typeof a !== typeof v || (typeof a === 'number' && !Number.isFinite(a)))
      throw Error('字段格式不符 ' + k)
    else p[k] = a
  }
  return p
}
function splitIPs(s) {
  return s.split(/[,，\s]+/).filter(Boolean)
}
function nodeMap(p) {
  const ps = splitIPs(p.PHosts),
    ds = splitIPs(p.DHosts)
  if (ps.length !== p.P || ds.length !== p.D)
    throw Error('需要 ' + p.P + ' 个 P 地址和 ' + p.D + ' 个 D 地址。请补齐节点或调整部署配比。')
  const ips = ps.concat(ds)
  for (const ip of [...ips, p.LoadHost]) {
    const octets = ip.split('.')
    if (
      octets.length !== 4 ||
      !octets.every((v) => /^(0|[1-9]\d{0,2})$/.test(v) && +v <= 255) ||
      !(
        octets[0] === '10' ||
        (octets[0] === '172' && +octets[1] >= 16 && +octets[1] <= 31) ||
        (octets[0] === '192' && octets[1] === '168')
      )
    )
      throw Error('请填写完整的内网 IPv4 地址，包括压测机。登录账户和密钥只在控制机配置。')
  }
  if (new Set(ips).size !== ips.length) throw Error('同一地址不能重复分配 P/D 实例')
  if (!p.P && ds[0] !== p.LoadHost) throw Error('混部时压测地址必须等于混部节点')
  return ips
}
function shape(p) {
  let ids = p.Devices.split(',').map((s) => s.trim())
  const need = p.P * p.PT + p.D * p.DT,
    workers = []
  if (p.Mode === 'api') return { need: 0, workers: [], ids: [] }
  if (
    ![p.P, p.D, p.PT, p.DT].every((n) => Number.isInteger(n) && n >= 0 && n <= 16) ||
    !p.D ||
    !p.PT ||
    !p.DT ||
    (!p.P && p.D !== 1)
  )
    throw Error('检查实例数和 TP，混部只允许一个实例')
  const remote = p.Mode === 'ssh'
  const ips = remote ? nodeMap(p) : []
  if (p.Mode === 'ascend' || remote) {
    if (!ids.every((s) => /^(0|[1-9]\d*)$/.test(s) && +s <= 4095) || new Set(ids).size !== ids.length)
      throw Error('设备 ID 应为不重复的非负整数')
    const required = remote ? Math.max(p.P ? p.PT : 0, p.DT) : need
    if (ids.length < required || ids.length > p.Slots || p.Slots > 256)
      throw Error(
        (remote ? '每台最多' : '') +
          '需 ' +
          required +
          ' 个设备，已指定 ' +
          ids.length +
          ' 个，配额 ' +
          p.Slots,
      )
    if (p.Batch < p.Seqs || p.Seqs < 1 || p.Batch > 1048576 || p.Seqs > 65536)
      throw Error('批次 token 预算需不小于最大序列数')
    if (p.Transfer !== 'mooncake') throw Error('昇腾 PD 使用 Mooncake')
  } else ids = Array.from({ length: need }, (_, i) => String(i))
  let offset = 0
  for (let i = 0; i < p.P + p.D; i++) {
    const pre = i < p.P,
      tp = pre ? p.PT : p.DT
    if (remote) offset = 0
    workers.push({
      ip: ips[i],
      role: p.P ? (pre ? 'P' + (i + 1) : 'D' + (i - p.P + 1)) : '混部',
      ids: ids.slice(offset, offset + tp),
      port: p.P ? 19000 + i : 18980,
    })
    offset += tp
  }
  return { workers, need, ids }
}
function validate(p) {
  shape(p)
  if (!p.Project.trim() || !p.Name.trim() || !p.Model.trim() || !p.Prompt.trim())
    throw Error('请填写项目、方案、模型和提示词')
  if (
    !p.Levels.length ||
    p.Levels.length > 12 ||
    p.Levels.some((v) => !Number.isInteger(v) || v < 1 || v > 4096 || v > p.Count)
  )
    throw Error('请填 1–12 档并发，每档不超过请求数和 4096')
  for (const [key, min, max] of [
    ['Count', 1, 100000],
    ['Tokens', 1, 65536],
    ['Repeat', 1, 4096],
    ['Rate', 0, 10000],
    ['Warmup', 0, 100],
    ['Length', 256, 1048576],
    ['Memory', 10, 98],
  ]) {
    if (!Number.isInteger(p[key]) || p[key] < min || p[key] > max)
      throw Error(key + ' 超出范围 ' + min + '–' + max)
  }
  if ([p.First, p.Step, p.Hourly, p.PQ, p.DQ].some((v) => v < 0)) throw Error('成本、容量和延迟目标不能为负')
  if (
    ['ascend', 'docker', 'ssh'].includes(p.Mode) &&
    (!/^[\w][\w.-]*\/[\w][\w.-]*$/.test(p.Model) || !p.Image || !/^\w[\w.-]*$/.test(p.Revision))
  )
    throw Error('镜像、组织/模型和权重版本不能为空，版本需为提交号或简单标签')
  if (['ascend', 'ssh'].includes(p.Mode) && p.Tokens >= p.Length) throw Error('请为输入留出上下文空间')
  if (p.Mode === 'ssh' && (p.PT > 8 || p.DT > 8)) throw Error('内置执行器每实例 TP 上限为 8')
  return p
}
function balance(p, d, l, a, b, g) {
  if (![p, d, l, a, b, g].every((x) => Number.isFinite(x) && x > 0) || ![l, a, b, g].every(Number.isInteger))
    throw Error('请检查容量、长度、设备数和组数')
  const q = d / l,
    n = Math.ceil((q * g) / p)
  if (!Number.isSafeInteger(n) || n < 1 || n > 100000) throw Error('请检查容量单位')
  return {
    q,
    n,
    rows: [n - 1, n, n + 1]
      .filter((x) => x > 0)
      .map((x) => {
        const rate = Math.min(x * p, g * q),
          cards = a * x + b * g
        return {
          x,
          rate,
          cards,
          tps: (rate * l) / cards,
          side: x * p < g * q ? 'P' : x * p === g * q ? '平衡' : 'D',
        }
      }),
  }
}
function verdict(p, r) {
  if (r.Failed || !r.OK) return '有失败'
  if (!p.First && !p.Step) return '未考核'
  if ((p.First && !r.First) || (p.Step && !r.Step)) return '缺指标'
  return (!p.First || r.First < p.First) && (!p.Step || r.Step < p.Step) ? '达标' : '未达标'
}
function best(j) {
  return (j.Results || []).filter((r) => verdict(j.Plan, r) === '达标').sort((a, b) => b.RPS - a.RPS)[0]
}
function diff(a, b) {
  return Object.keys(initial).filter(
    (k) => !['Base', 'Owner', 'Hypothesis', 'Name', 'Project'].includes(k) && String(a[k]) !== String(b[k]),
  )
}
function jobFrom(j) {
  const Plan = validate(planFrom(j.Plan))
  if (!Array.isArray(j.Results) || j.Results.length > 100 || !/^\d{1,30}$/.test(j.ID))
    throw Error('实验 ID 或结果无效')
  const Results = j.Results.map((item) => {
    const r = {}
    for (const k of [
      'Concurrency',
      'OK',
      'Failed',
      'RPS',
      'TPS',
      'First',
      'TTFT',
      'Step',
      'P50',
      'P95',
      'P99',
      'Seconds',
      'MeanInput',
      'MeanOutput',
      'InputTPS',
      'Step95',
      'CachedPct',
    ]) {
      if (k === 'CachedPct' && item[k] == null) continue
      const n = Number(item[k] ?? 0)
      if (!Number.isFinite(n) || n < 0) throw Error('实验指标无效')
      r[k] = n
    }
    if (!r.Concurrency || !(r.OK + r.Failed)) throw Error('请填写并发和请求数')
    return r
  })
  const copy = {
    ID: String(j.ID),
    Plan,
    Results,
    Logs: (Array.isArray(j.Logs) ? j.Logs : []).slice(-100).map(String),
  }
  for (const k of ['Start', 'End', 'Action', 'Status', 'Note', 'Conclusion', 'Verdict', 'Next'])
    copy[k] = String(j[k] ?? '')
  return copy
}
// Choose one experiment at a time. Never start load or change a service automatically.
function recommend(j) {
  const p = j.Plan,
    rows = [...(j.Results || [])].sort((a, b) => a.Concurrency - b.Concurrency)
  if (!rows.length) return null
  if (rows.some((r) => r.Failed))
    return {
      why: '存在失败请求，先排查服务、超时与固定输出校验。',
      test: '保留原始输入和输出设置，用单请求复现。',
      patch: { Levels: [1], Count: 1, Warmup: 0 },
    }
  if (rows.some((r) => verdict(p, r) === '缺指标'))
    return {
      why: '指标不足，无法可靠判断容量。',
      test: '检查接口是否返回 usage；单 token 测试应关闭 TPOT 考核。',
    }
  if (!p.Step && !p.First) return { why: '尚未设置 SLO。', test: '先确定验收目标，再比较各档吞吐。' }
  const bad = rows.find((r) => verdict(p, r) === '未达标')
  if (!bad) {
    const peak = best(j)
    return {
      why: '已测各档均达标，仍需检查结果是否稳定。',
      test: '保持负载不变，复测吞吐最高的达标档。',
      patch: { Levels: [peak.Concurrency] },
    }
  }
  const lo =
    rows.filter((r) => r.Concurrency < bad.Concurrency && verdict(p, r) === '达标').pop()?.Concurrency || 0
  const mid = Math.floor((lo + bad.Concurrency) / 2)
  const reasons = []
  if (p.First && bad.First >= p.First) reasons.push('TTFT 超标，核对输入长度、缓存命中率及 P 侧排队')
  if (p.Step && bad.Step >= p.Step) reasons.push('TPOT 超标，核对 D 侧批量与 KV 占用')
  const why = '并发 ' + bad.Concurrency + ' 时' + reasons.join('。') + '。'
  if (mid > lo)
    return { why, test: '其他条件不变，补测并发 ' + mid + '，缩小达标边界。', patch: { Levels: [mid] } }
  return { why, test: '先检查服务日志和设备负载，再只改变一个服务参数做对照。' }
}
if (typeof module !== 'undefined')
  module.exports = { initial, shape, validate, planFrom, jobFrom, balance, verdict, best, diff, recommend }
