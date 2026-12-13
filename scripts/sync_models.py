"""Build the public checkpoint index. No credentials or private data sources."""
import json
import re
import sys
from pathlib import Path
from datetime import datetime, timezone
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from concurrent.futures import ThreadPoolExecutor
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parents[1]
MATRIX = "https://docs.vllm.ai/projects/ascend/en/main/user_guide/support_matrix/supported_models.html"
RANKS = "https://openrouter.ai/rankings"
# Reviewed publisher namespaces. Add family mappings explicitly, never fuzzy-match weights.
PUBLISHERS = {
    "DeepSeek": "deepseek-ai", "GLM": "zai-org", "Kimi": "moonshotai",
    "MiniMax": "MiniMaxAI", "Hy4": "tencent", "Step": "stepfun-ai", "Qwen": "Qwen",
}
FAMILIES = {
    "Qwen3-Dense": ["Qwen3-"+n+"B" for n in ("0.6","1.7","4","8","14","32")],
    "Qwen3.5-Dense": ["Qwen3.5-4B", "Qwen3.5-9B"],
    "Qwen3-VL": ["Qwen3-VL-4B-Instruct","Qwen3-VL-8B-Instruct"],
    "Qwen3-VL-30B-A3B": ["Qwen3-VL-30B-A3B-Instruct"],
}
AUTHORS = {"zai-org":"z-ai","deepseek-ai":"deepseek","MiniMaxAI":"minimax","moonshotai":"moonshotai","tencent":"tencent","Qwen":"qwen","stepfun-ai":"stepfun"}
def get(url, filename):
    if "--cached" in sys.argv:
        return (ROOT/"private"/filename).read_bytes()
    with urlopen(Request(url,headers={"User-Agent":"InferFlow-catalog/1.0"}),timeout=35) as r:
        return r.read()

def supported(html):
    entries = {}
    for row in BeautifulSoup(html,"html.parser").select("table tbody tr"):
        cells=[x.get_text(" ",strip=True) for x in row.select("td")]
        if len(cells)<3 or cells[1] not in ("✅","🔵"):
            continue
        model=cells[0].removesuffix(" (Experimental)")
        if not re.fullmatch(r"[\w.-]+",model) or re.search("Embedding|Reranker|ASR|OCR|Reward",model,re.I):
            continue
        author=next((v for k,v in PUBLISHERS.items() if model.startswith(k)),None)
        if not author:
            continue
        hardware=next((v for v in cells[2:5] if re.search("950DT|950PR|A2|A3|300I Duo",v)),"")
        for card in ("950DT","950PR","A2","A3","300I Duo"):
            if card in hardware:
                entries.setdefault((author,model),{})[card]=cells[1]=="✅"
    return entries

def norm(name):
    return re.sub(r"[- ]","",name.lower())

def weekly(html):
    soup=BeautifulSoup(html,"html.parser")
    date=re.search(r"Usage data through ([A-Za-z]+ \d+, \d{4})",soup.get_text(" ",strip=True))
    if not date:
        raise ValueError("Missing weekly usage date")
    ranks={}
    for tr in soup.select_one("table").select("tbody tr"):
        rank,name,author,tokens,*_= [x.get_text(strip=True) for x in tr.select("td,th")]
        if "tokens" in tokens:
            ranks[(author.lower(),norm(name))]=(int(rank),tokens.split()[0])
    if not ranks:
        raise ValueError("Missing weekly leaderboard")
    return datetime.strptime(date[1],"%b %d, %Y").date().isoformat(),ranks

def checkpoint(item):
    repo,model,hardware,ranks=item
    try:
        meta=json.loads(get("https://huggingface.co/api/models/"+repo,repo.replace("/","_")+".json"))
    except HTTPError as err:
        if err.code in (401,403,404):
            print("Skipping inaccessible repository",repo)
            return
        raise
    if meta.get("id","").lower()!=repo.lower() or meta.get("private",True) or meta.get("gated",True):
        return
    if not any(x["rfilename"].endswith(".safetensors") for x in meta["siblings"]):
        return
    if not re.fullmatch("[0-9a-f]{40}",meta["sha"]):
        return
    author,name=repo.split("/")
    rank,tokens=ranks.get((AUTHORS[author],norm(name)),(None,None))
    license_id=next((s[8:] for s in meta["tags"] if s.startswith("license:")),"unknown")
    return dict(repo=repo,family=model,hardware=hardware,license=license_id,
                downloads=int(meta["downloads"]),sha=meta["sha"],rank=rank,tokens=tokens)

def sync():
    matrix=supported(get(MATRIX,"models.html"))
    through,ranks=weekly(get(RANKS,"ranks.html"))
    tasks=[(author+"/"+name,model,hw,ranks) for (author,model),hw in matrix.items()
           for name in FAMILIES.get(model,[model])]
    with ThreadPoolExecutor(max_workers=4) as pool:
        records=[r for r in pool.map(checkpoint,tasks) if r]
    if len(records)<15 or not any("950DT" in r["hardware"] for r in records):
        raise ValueError("Incomplete source data, retaining previous snapshot")
    records.sort(key=lambda r:(r["rank"] or 9999,-r["downloads"],r["repo"]))
    snapshot=dict(asOf=datetime.now(timezone.utc).date().isoformat(),through=through,items=records)
    (ROOT/"site/catalog.js").write_text("const catalog = "+json.dumps(snapshot,ensure_ascii=False,indent=2)+"\n",encoding="utf8")
    print(snapshot["asOf"],through,len(records),[(r["repo"],r["rank"]) for r in records if r["rank"]])

if __name__=="__main__":
    sync()
