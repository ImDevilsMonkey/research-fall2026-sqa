import argparse
import re
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common import pipeline as P

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "task3"))
from run_fastcheck import repo_files, runnable_repos, prepare_repo

FIELDS = ["FilePath", "Found", "Location", "ObservedConsequence"]
DETAIL_FIELDS = ["FilePath", "Function", "SharedState", "ReadLine", "AwaitLine", "WriteLine", "DynamicResult", "InterleavingsExplored", "Consequence", "Schedule"]
REPORTED = ("state", "duplicate", "crash", "hang")
HERE = Path(__file__).resolve().parent


def run_repo(repo, repo_dir, work, opts):
    out = Path(work) / "task4" / (repo + ".jsonl")
    done = Path(work) / "task4" / (repo + ".done")
    if done.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    files, excluded = repo_files(repo_dir, opts.get("include_tests", False))
    lst = Path(work) / "task4" / (repo + ".files.json")
    lst.write_text(json.dumps([str(f) for f in files]), encoding="utf-8")
    (Path(work) / "task4" / (repo + ".excluded.json")).write_text(json.dumps(excluded), encoding="utf-8")
    sandbox = Path(work) / "sandbox" / ("t4_" + repo)
    sandbox.mkdir(parents=True, exist_ok=True)
    cmd = [P.tool("node"), "--max-old-space-size=2560", P.HARNESS / "task4.js", "--repo", repo_dir, "--files", lst, "--out", out, "--jobs", str(opts.get("jobs", 2)), "--num-runs", str(opts.get("num_runs", 40)), "--sandbox", sandbox]
    log = Path(work) / "logs" / repo / "task4.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    env = P.base_env()
    ext_dir, pkg = P.find_extension_root(repo_dir)
    if ext_dir is not None:
        env["FCH_EXT_ROOT"] = str(ext_dir)
        src_entry = P.source_entry(ext_dir, pkg)
        if src_entry is not None and opts.get("activate", True):
            cmd += ["--activate", src_entry]
    timeout = max(900, 10 * len(files))
    code, timed_out, secs = P.run(cmd, sandbox, timeout, log, env)
    if code == 0:
        done.write_text("%.1f" % secs)
    return out


def fn_name(c):
    return ((c.get("className") + ".") if c.get("className") else "") + str(c.get("name"))


BARE_AWAIT = re.compile(r"\bawait\s+\(?\s*(this\.)?[A-Za-z_$][\w$]*(\.[A-Za-z_$][\w$]*)*\s*\)?\s*(;|\)|$)")


def source_line(data_root, repo, rel, line):
    if not data_root or not line:
        return ""
    try:
        with open(Path(data_root) / repo / rel, encoding="utf-8", errors="replace") as f:
            for i, text in enumerate(f, 1):
                if i == int(line):
                    return text
    except Exception:
        return ""
    return ""


def is_wait_on_shared_promise(data_root, repo, rel, cons):
    if cons.get("type") not in ("duplicate", "skipped"):
        return False
    text = source_line(data_root, repo, rel, cons.get("line"))
    return bool(text) and bool(BARE_AWAIT.search(text))


def rows_for_record(repo, rec, data_root=None):
    path = repo + "/" + rec["rel"]
    found = []
    details = []
    status = rec.get("status")
    if status == "no-candidate":
        details.append({"FilePath": path, "Function": "", "DynamicResult": "no async function with a read-await-write window on shared state (%d async functions)" % rec.get("asyncFunctions", 0)})
    elif status == "error":
        details.append({"FilePath": path, "Function": "", "DynamicResult": "not analyzed: " + rec.get("reason", "")})
    for r in rec.get("results") or []:
        c = r.get("candidate") or {}
        win = (c.get("windows") or [{}])[0]
        d = {
            "FilePath": path,
            "Function": fn_name(c),
            "SharedState": ", ".join(c.get("keys") or []),
            "ReadLine": win.get("readLine", ""),
            "AwaitLine": win.get("awaitLine", ""),
            "WriteLine": win.get("writeLine", ""),
            "InterleavingsExplored": r.get("numRuns", ""),
        }
        phase = r.get("phase")
        waits = [x for x in (r.get("consequences") or []) if is_wait_on_shared_promise(data_root, repo, rec["rel"], x)]
        cons = [x for x in (r.get("consequences") or []) if x.get("type") in REPORTED and x not in waits]
        if phase == "done" and cons:
            for x in cons:
                found.append({"FilePath": path, "Found": "Y", "Location": str(x.get("line") or win.get("writeLine") or c.get("line")), "ObservedConsequence": x["text"]})
            d.update(DynamicResult="race confirmed by fast-check scheduler", Consequence=" | ".join(x["text"] for x in cons), Schedule=r.get("schedule", ""))
        elif phase == "done" and waits:
            d.update(DynamicResult="extra executions are waits on a shared in-flight promise (synchronisation, not a race), not reported", Consequence=" | ".join(x["text"] for x in waits))
        elif phase == "done" and (r.get("consequences") or r.get("skippedOnly")):
            d.update(DynamicResult="behaviour differs only by skipped work (re-entrancy guard), not reported", Consequence=r.get("skippedOnly") or " | ".join(x["text"] for x in r["consequences"]))
        elif phase == "done" and r.get("tooManySkips"):
            d.update(DynamicResult="inconclusive: generated runs were all skipped (sequential calls hang or target unreachable)")
        elif phase == "done" and r.get("harnessError"):
            d.update(DynamicResult="inconclusive: " + r["harnessError"])
        elif phase == "done":
            d.update(DynamicResult="no race observed in explored interleavings")
        elif phase == "hang":
            d.update(DynamicResult="inconclusive: exploration exceeded the hard time limit")
        else:
            err = r.get("error") or {}
            if not isinstance(err, dict):
                err = {"name": "", "message": str(err)}
            d.update(DynamicResult="not executed (%s): %s" % (phase, (err.get("name", "") + ": " + str(err.get("message", ""))).split("\n")[0][:160]))
        details.append(d)
    if not found:
        return [{"FilePath": path, "Found": "N", "Location": "NA", "ObservedConsequence": "NA"}], details
    seen = set()
    uniq = []
    for f in found:
        k = (f["Location"], f["ObservedConsequence"])
        if k not in seen:
            seen.add(k)
            uniq.append(f)
    return uniq, details


def aggregate(work, repos, out_dir, data_root=None):
    if data_root is None:
        data_root = Path(work) / "repos"
    rows = []
    details = []
    stats = {"files": 0, "files_with_candidates": 0, "candidates_tested": 0, "files_with_races": 0, "races": 0}
    for repo in sorted(repos, key=str.lower):
        f = Path(work) / "task4" / (repo + ".jsonl")
        if not f.exists():
            continue
        for line in f.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            rec = json.loads(line)
            stats["files"] += 1
            if rec.get("results"):
                stats["files_with_candidates"] += 1
                stats["candidates_tested"] += len(rec["results"])
            r, d = rows_for_record(repo, rec, data_root)
            if r[0]["Found"] == "Y":
                stats["files_with_races"] += 1
                stats["races"] += len(r)
            rows += r
            details += d
    rows.sort(key=lambda r: (r["FilePath"].lower(), r["Found"]))
    P.write_csv(Path(out_dir) / "task4_race_results.csv", rows, FIELDS)
    P.write_csv(Path(out_dir) / "task4_race_details.csv", details, DETAIL_FIELDS)
    (Path(out_dir) / "task4_summary.json").write_text(json.dumps(stats, indent=1), encoding="utf-8")
    return stats


def main(argv=None):
    ap = argparse.ArgumentParser(description="Task-4: detect race conditions with fast-check schedulers in the runnable repositories")
    ap.add_argument("--dataset", required=True, help="dataset zip file or folder (same value used for Task-2)")
    ap.add_argument("--work", default=str(P.ROOT / "work"))
    ap.add_argument("--out", default=str(HERE / "output"))
    ap.add_argument("--repos", nargs="*")
    ap.add_argument("--jobs", type=int, default=2)
    ap.add_argument("--parallel-repos", type=int, default=1)
    ap.add_argument("--num-runs", type=int, default=40, help="interleavings explored per candidate function")
    ap.add_argument("--include-tests", action="store_true")
    ap.add_argument("--clean", action="store_true")
    args = ap.parse_args(argv)
    work = Path(args.work).resolve()
    if not P.ensure_harness():
        P.log("could not install harness dependencies")
        return 1
    rows = runnable_repos(work)
    if not rows:
        P.log("no runnable repositories found; run task2/find_runnable.py first")
        return 1
    if args.repos:
        rows = [r for r in rows if r["Repository"] in set(args.repos)]
    data_root = P.materialize(args.dataset, [r["Repository"] for r in rows], work)
    P.register_paths((data_root, ""), (work, "work/"))
    opts = {"jobs": args.jobs, "num_runs": args.num_runs, "include_tests": args.include_tests}

    def job(row):
        repo_dir, ok = prepare_repo(row, data_root, work)
        if not ok:
            return row["Repository"], "dependencies could not be installed"
        run_repo(row["Repository"], repo_dir, work, opts)
        if args.clean:
            P.remove_node_modules(repo_dir)
        return row["Repository"], "done"

    with ThreadPoolExecutor(max_workers=max(1, args.parallel_repos)) as ex:
        futs = [ex.submit(job, r) for r in rows]
        for i, f in enumerate(P.progress(as_completed(futs), len(futs), "repositories"), 1):
            repo, status = f.result()
            P.log("[%d/%d] %s %s" % (i, len(rows), repo, status))
    stats = aggregate(work, [r["Repository"] for r in runnable_repos(work)], args.out, data_root)
    P.log("task4: %s" % stats)
    return 0


if __name__ == "__main__":
    sys.exit(main())
