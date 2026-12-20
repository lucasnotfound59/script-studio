"""Validate and export only synthetic benchmarks, with no device identifiers or work files."""
from pathlib import Path
from statistics import median
import csv
import json
import math
import subprocess

root = Path(__file__).resolve().parents[2]
base = root / ".runtime/rag"
target = root / "docs/results"
target.mkdir(parents=True,exist_ok=True)


def read(stem):
    value = (base / (stem + ".json")).read_text()
    assert str(Path.home()) not in value and str(root) not in value
    return json.loads(value)


def save(name, data):
    (target / name).write_text(json.dumps(data, ensure_ascii=False, indent=2)+"\n")


def stats(points):
    ranks=[r["rank"] or 100 for r in points]
    latency=sorted(r["ms"] for r in points)
    return dict(n=len(points),top1=ranks.count(1),top5=sum(r<=5 for r in ranks),top10=sum(r<=10 for r in ranks),
                median=median(latency),p95=latency[math.ceil(.95*len(points))-1])


source = json.loads(subprocess.check_output(["node","--input-type=module","-e",
    """import { cases, holdout, distractors } from './tests/memory/queries.ts'
process.stdout.write(JSON.stringify({cases,holdout,distractors}))"""],cwd=root))
samples=[]
scorebook={}
runs={}
methods=["fulltext1024","semantic1024","hybrid1024","semantic512","hybrid512"]
for code,stem in (("开发题","quality-jitless"),("独立题","quality-holdout-jitless")):
    data=read(stem)
    assert data["backend"]=="Metal"
    cases=source["holdout" if code=="独立题" else "cases"]
    assert len(cases)==data["questions"]
    all_docs=[c[2] for c in cases]+source["distractors"]
    if code=="独立题":
        all_docs+=[c[2] for c in source["cases"]]
    assert len(all_docs)==data["documents"]
    files={"正文/第%03d章.md"%((i*41+13)%len(all_docs)+1):text for i,text in enumerate(all_docs)}
    assert len(files)==len(all_docs)
    for i,(task,q,text) in enumerate(cases):
        a=dict(group=code,number=i+1,task=task,q=q,evidence=text,methods={})
        for name in methods:
            row=data[name]["rows"][i]
            assert (row["task"],row["q"])==(task,q) and files[row["expected"]]==text
            assert len(row["returned"])<=10 and set(row["returned"])<=files.keys()
            expected=row["returned"].index(row["expected"])+1 if row["expected"] in row["returned"] else None
            assert row["rank"]==expected
            a["expected"]=row["expected"]
            a["methods"][name]=dict(rank=expected,ms=row["ms"],returned=row["returned"])
        samples.append(a)
    scorebook[code]={name:stats(data[name]["rows"]) for name in methods}
    for name in methods:
        for key in ["n","top1","top5","top10"]:
            assert data[name]["stats"][key]==scorebook[code][name][key]
    runs[code]={"documents":data["documents"],"backend":data["backend"],
                "modelLoadMs":data["loadMs"],"norm1024":data["vectors1024"]["norm"],
                "norm512":data["vectors512"]["norm"],"resources":read("measure-"+stem)}
scorebook["合计"]={name:stats([q["methods"][name] for q in samples]) for name in methods}
save("retrieval.json",dict(runs=runs,results=scorebook,queries=samples))
with (target/"检索逐题.csv").open("w",encoding="utf-8-sig",newline="") as file:
    rows=csv.writer(file)
    rows.writerow(["题集","序号","方向","问题","依据原文","应命中文件","通道","名次（未进前十为空）","命中前五","命中前十","耗时毫秒"])
    for q in samples:
        for name,m in q["methods"].items():
            rank=m["rank"] or 100
            rows.writerow([q["group"],q["number"],q["task"],q["q"],q["evidence"],q["expected"],name,m["rank"],
                           int(rank<=5),int(rank<=10),round(m["ms"],4)])

performance={"index":{},"packaged":{}}
for count in ["100000","1000000"]:
    record=read("scale-"+count)
    assert record["han"]>=int(count) and record["backend"]=="Metal" and record["newEmbeddings"]==record["uniqueVectors"]>0
    performance["index"][count]={**record,"resources":read("measure-"+count)}
for label,stem in (("候选版","candidate5-metrics"),("安装版一","first-installed-metrics"),("安装版二","packaged-metrics")):
    if not (base/(stem+".json")).exists():
        continue
    data=read(stem)
    for count,m in data.items():
        # Older sample formats used a fixed field indicating an offline test.
        # Actual call behavior is checked separately by the desktop integration test.
        m.pop("modelCalls",None)
        for channel in ("fulltext","hybrid","context"):
            x=m[channel]
            assert len(x["ms"])==x["n"]==30
            assert median(x["ms"])==x["median"]
            assert sorted(x["ms"])[28]==x["p95"]
        if label=="安装版二":
            assert m["singleEdit"]["prior"]==m["singleEdit"]["sameIdDigestVector"]+m["singleEdit"]["newHashes"]
    performance["packaged"][label]=data
if (base/"default-timers.json").exists():
    performance["timers"]=read("default-timers")
save("performance.json",performance)
payload=json.dumps({"queries":samples,"performance":performance},ensure_ascii=False,separators=(",",":")).replace("<","\\u003c")
html=Path(__file__).with_name("report.html").read_text()
assert html.count("TEST_DATA")==1
output=root/"output"
output.mkdir(exist_ok=True)
(output/"Inkwell-检索实测.html").write_text(html.replace("TEST_DATA",payload))
print("PASS",len(samples),"questions with five methods each, source mapping and ranks checked")
for name,row in scorebook["合计"].items():
    print(name,row)
