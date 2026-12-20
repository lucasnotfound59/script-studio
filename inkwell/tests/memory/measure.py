"""Sample only our synthetic test process and its embedding helper on macOS."""
from resources import memory, children
from pathlib import Path
import subprocess
import os
import json
import time
import sys

for size in (sys.argv[1:] or [100000,1000000]):
    n=int(size) if str(size).isdigit() else size
    if n not in (100000, 1000000, "quality", "quality-jitless"):
        raise ValueError("unknown benchmark")
    if n == "quality-jitless":
        subprocess.run(["node","--input-type=module","-e",
            """import {rolldown} from 'rolldown'
const bundle=await rolldown({input:'tests/memory/quality.ts',platform:'node',external:[/^node:/]})
await bundle.write({file:'.runtime/rag/quality.mjs',format:'esm',codeSplitting:false})
await bundle.close()"""],check=True)
    cmd = (["node", *(["--jitless",".runtime/rag/quality.mjs"] if n == "quality-jitless" else ["tests/memory/quality.ts"])]
           if isinstance(n,str) else ["node","tests/memory/scale.ts",str(n)])
    target = str(n).replace("quality","quality-holdout") if os.environ.get("HOLDOUT") == "1" else str(n)
    result = Path(".runtime/rag/measure-" + target + ".json")
    with Path(".runtime/rag/vectors-" + target + ".log").open("a") as log:
        with subprocess.Popen(cmd,stdout=log,stderr=log,
              env={**os.environ,"WITH_VECTORS":"1"}) as proc:
            peak_rss = peak_physical = helper_physical = helper_rss = 0
            start = time.perf_counter()
            while proc.poll() is None:
                main = memory(proc.pid)
                helpers = [memory(p) for p in children(proc.pid)]
                if helpers:
                    helper_physical = max(helper_physical, sum(v[1] for v in helpers))
                    helper_rss = max(helper_rss, sum(v[0] for v in helpers))
                peak_physical = max(peak_physical, main[1]+sum(v[1] for v in helpers))
                peak_rss = max(peak_rss, main[0]+sum(v[0] for v in helpers))
                time.sleep(0.25)
            stats = dict(peakRSS=peak_rss, peakPhysical=peak_physical, helperRSS=helper_rss, helperPhysical=helper_physical,
                         seconds=time.perf_counter()-start, exit=proc.returncode)
            print(n,stats,flush=True)
            result.write_text(json.dumps(stats,indent=2))
            if proc.returncode:
                raise RuntimeError(log.name)
