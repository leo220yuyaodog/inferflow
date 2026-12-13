'use strict'
const modes={ascend:'vLLM Ascend',adapter:'集群适配器',api:'已有 API',demo:'本地演练',docker:'SGLang · NVIDIA'}
const actions={check:'环境巡检',prepare:'准备资源',deploy:'部署',bench:'压测',all:'全流程',stop:'停止',manual:'录入',sample:'示例'}
const initial={
 Project:'昇腾推理验证',Name:'单机基线',Mode:'ascend',Profile:'default',Image:'quay.io/ascend/vllm-ascend:v0.34.0rc1',
 Model:'Qwen/Qwen2.5-0.5B-Instruct',Revision:'main',Source:'hf',
 Region:'',Node:'',Chip:'Ascend 910B',Runtime:'',Slots:8,Devices:'0,1,2,3,4,5,6,7',Hourly:0,
 P:1,D:1,PT:1,DT:1,Memory:85,Length:8192,Transfer:'mooncake',Batch:8192,Seqs:128,Cache:false,
 Levels:[1,4,8],Rate:0,Count:12,Tokens:32,Warmup:1,Repeat:1,Prompt:'请解释大模型中的 KV Cache。',Unique:true,
 First:2000,Step:20,Fixed:false,Base:'',Hypothesis:'',Decision:'',PQ:0,DQ:0,Owner:'',Dataset:'通用问答'
}
function planFrom(x){
 if(!x||!Object.hasOwn(modes,x.Mode)||!Array.isArray(x.Levels))throw Error('请选择 InferFlow 方案或实验 JSON')
 const p={}
 for(const [k,v] of Object.entries(initial)){
  const a=x[k]??v
  if(k==='Levels')p[k]=a.map(Number)
  else if(typeof a!==typeof v || typeof a==='number'&&!Number.isFinite(a))throw Error('字段格式不符 '+k)
  else p[k]=a
 }
 return p
}
function shape(p){
 let ids=p.Devices.split(',').map(s=>s.trim())
 const need=p.P*p.PT+p.D*p.DT,workers=[]
 if(p.Mode==='api')return {need:0,workers:[],ids:[]}
 if(![p.P,p.D,p.PT,p.DT].every(n=>Number.isInteger(n)&&n>=0&&n<=16)||!p.D||!p.PT||!p.DT||(!p.P&&p.D!==1))throw Error('检查实例数和 TP，混部只允许一个实例')
 if(p.Mode==='ascend'){
  if(!ids.every(s=>/^(0|[1-9]\d*)$/.test(s)&&+s<=4095)||new Set(ids).size!==ids.length)throw Error('设备 ID 应为不重复的非负整数')
  if(ids.length<need||ids.length>p.Slots||p.Slots>256)throw Error('需 '+need+' 个设备，已指定 '+ids.length+' 个，配额 '+p.Slots)
  if(p.Batch<p.Seqs||p.Seqs<1||p.Batch>1048576||p.Seqs>65536)throw Error('批次 token 预算需不小于最大序列数')
  if(p.Transfer!=='mooncake')throw Error('昇腾 PD 使用 Mooncake')
 }else ids=Array.from({length:need},(_,i)=>String(i))
 let offset=0
 for(let i=0;i<p.P+p.D;i++){
  const pre=i<p.P,tp=pre?p.PT:p.DT
  workers.push({role:p.P?(pre?'P'+(i+1):'D'+(i-p.P+1)):'混部',ids:ids.slice(offset,offset+tp),port:p.P?19000+i:18980})
  offset+=tp
 }
 return {workers,need,ids}
}
function validate(p){
 shape(p)
 if(!p.Project.trim()||!p.Name.trim()||!p.Model.trim()||!p.Prompt.trim())throw Error('请填写项目、方案、模型和提示词')
 if(!p.Levels.length||p.Levels.length>12||p.Levels.some(v=>!Number.isInteger(v)||v<1||v>4096||v>p.Count))throw Error('请填 1–12 档并发，每档不超过请求数和 4096')
 for(const [key,min,max] of [['Count',1,100000],['Tokens',1,65536],['Repeat',1,4096],['Rate',0,10000],['Warmup',0,100],['Length',256,1048576],['Memory',10,98]]){
  if(!Number.isInteger(p[key])||p[key]<min||p[key]>max)throw Error(key+' 超出范围 '+min+'–'+max)
 }
 if([p.First,p.Step,p.Hourly,p.PQ,p.DQ].some(v=>v<0))throw Error('成本、容量和延迟目标不能为负')
 if(['ascend','docker'].includes(p.Mode)&&(!/^[\w][\w.-]*\/[\w][\w.-]*$/.test(p.Model)||!p.Image||!/^\w[\w.-]*$/.test(p.Revision)))throw Error('镜像、组织/模型和权重版本不能为空，版本需为提交号或简单标签')
 if(p.Mode==='ascend'&&p.Tokens>=p.Length)throw Error('请为输入留出上下文空间')
 return p
}
function balance(p,d,l,a,b,g){
 if(![p,d,l,a,b,g].every(x=>Number.isFinite(x)&&x>0)||![l,a,b,g].every(Number.isInteger))throw Error('请检查容量、长度、设备数和组数')
 const q=d/l,n=Math.ceil(q*g/p)
 if(!Number.isSafeInteger(n)||n<1||n>100000)throw Error('请检查容量单位')
 return {q,n,rows:[n-1,n,n+1].filter(x=>x>0).map(x=>{
  const rate=Math.min(x*p,g*q),cards=a*x+b*g
  return {x,rate,cards,tps:rate*l/cards,side:x*p<g*q?'P':x*p===g*q?'平衡':'D'}
 })}
}
function verdict(p,r){
 if(r.Failed||!r.OK)return '有失败'
 if(!p.First&&!p.Step)return '未考核'
 if(p.First&&!r.First||p.Step&&!r.Step)return '缺指标'
 return (!p.First||r.First<p.First)&&(!p.Step||r.Step<p.Step)?'达标':'未达标'
}
function best(j){
 return (j.Results||[]).filter(r=>verdict(j.Plan,r)==='达标').sort((a,b)=>b.RPS-a.RPS)[0]
}
function diff(a,b){
 return Object.keys(initial).filter(k=>!['Base','Owner','Hypothesis','Name','Project'].includes(k)&&String(a[k])!==String(b[k]))
}
function jobFrom(j){
 const Plan=validate(planFrom(j.Plan))
 if(!Array.isArray(j.Results)||j.Results.length>100||!/^\d{1,30}$/.test(j.ID))throw Error('实验 ID 或结果无效')
 const Results=j.Results.map(item=>{
  const r={}
  for(const k of ['Concurrency','OK','Failed','RPS','TPS','First','TTFT','Step','P50','P95','P99','Seconds']){
   const n=Number(item[k]??0)
   if(!Number.isFinite(n)||n<0)throw Error('实验指标无效')
   r[k]=n
  }
  if(!r.Concurrency||!(r.OK+r.Failed))throw Error('请填写并发和请求数')
  return r
 })
 const copy={ID:String(j.ID),Plan,Results,Logs:(Array.isArray(j.Logs)?j.Logs:[]).slice(-100).map(String)}
 for(const k of ['Start','End','Action','Status','Note','Conclusion','Verdict','Next'])copy[k]=String(j[k]??'')
 return copy
}
if(typeof module!=='undefined')module.exports={initial,shape,validate,planFrom,jobFrom,balance,verdict,best,diff}
