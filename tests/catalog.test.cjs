const {test}=require('node:test')
const assert=require('node:assert/strict')
const data=JSON.parse(require('node:fs').readFileSync('site/catalog.js','utf8').replace(/^const catalog = /,''))
test('public checkpoints have pinned revisions, hardware evidence and separate popularity signals',()=>{
 assert.ok(data.items.some(m=>m.hardware['950DT']))
 assert.equal(new Set(data.items.map(m=>m.repo)).size,data.items.length)
 for(const [i,m] of data.items.entries()){
  assert.match(m.sha,/^[0-9a-f]{40}$/)
  assert.match(m.repo,/^[\w.-]+\/[\w.-]+$/)
  assert.ok(Number.isFinite(m.downloads)&&m.downloads>=0)
  if(i){
   const prev=data.items[i-1]
   assert.ok((prev.rank||9999)<=(m.rank||9999))
   if(!prev.rank)assert.ok(prev.downloads>=m.downloads)
  }
 }
})
