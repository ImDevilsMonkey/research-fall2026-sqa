import argparse
import shutil
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "task2"))
sys.path.insert(0, str(ROOT / "task3"))
sys.path.insert(0, str(ROOT / "task4"))

from common import pipeline as P
import find_runnable as T2
import run_fastcheck as T3
import run_race as T4


def main(argv=None):
    ap = argparse.ArgumentParser(description="Run Task-2, Task-3 and Task-4 repository by repository, deleting node_modules after each one")
    ap.add_argument("--dataset", required=True, help="dataset zip file or folder")
    ap.add_argument("--work", default=str(ROOT / "work"))
    ap.add_argument("--threshold", type=float, default=0.05)
    ap.add_argument("--parallel-repos", type=int, default=2)
    ap.add_argument("--jobs", type=int, default=2, help="test workers per repository")
    ap.add_argument("--num-runs", type=int, default=100, help="fast-check runs per Task-3 property")
    ap.add_argument("--race-runs", type=int, default=40, help="interleavings per Task-4 candidate")
    ap.add_argument("--repos", nargs="*")
    ap.add_argument("--keep-deps", action="store_true", help="keep node_modules after processing")
    ap.add_argument("--min-free-gb", type=float, default=4.0)
    args = ap.parse_args(argv)
    work = Path(args.work).resolve()
    work.mkdir(parents=True, exist_ok=True)
    if not P.ensure_harness():
        P.log("could not install harness dependencies")
        return 1
    counts = P.scan_dataset(args.dataset)
    cls = P.classify(counts, args.threshold)
    P.write_csv(ROOT / "task2" / "output" / "ts_classification.csv", cls, ["Repository", "TotalFiles", "TypeScriptFiles", "TypeScriptPercent", "IsTypeScriptRepo"])
    ts_repos = [r["Repository"] for r in cls if r["IsTypeScriptRepo"] == "Yes"]
    if args.repos:
        ts_repos = [r for r in ts_repos if r in set(args.repos)]
    pct = {r["Repository"]: r["TypeScriptPercent"] for r in cls}
    data_root = Path(P.materialize(args.dataset, ts_repos, work))
    P.register_paths((data_root, ""), (work, "work/"))
    opts3 = {"jobs": args.jobs, "num_runs": args.num_runs}
    opts4 = {"jobs": args.jobs, "num_runs": args.race_runs}
    P.log("%d TypeScript repositories to process" % len(ts_repos))

    def job(repo):
        while shutil.disk_usage(str(work)).free / 1e9 < args.min_free_gb:
            P.log("low disk space, waiting before %s" % repo)
            import time
            time.sleep(30)
        row = T2.evaluate(repo, data_root, work, pct[repo], True)
        repo_dir = data_root / repo
        if row["Runnable"] == "Yes":
            ok_dir, ok = T3.prepare_repo(row, data_root, work)
            if ok:
                T3.run_repo(repo, repo_dir, work, opts3)
                T4.run_repo(repo, repo_dir, work, opts4)
        if not args.keep_deps:
            P.remove_node_modules(repo_dir)
        return repo, row["Runnable"]

    with ThreadPoolExecutor(max_workers=max(1, args.parallel_repos)) as ex:
        futs = {ex.submit(job, r): r for r in ts_repos}
        for i, f in enumerate(P.progress(as_completed(futs), len(futs), "repositories"), 1):
            try:
                repo, runnable = f.result()
                P.log("[%d/%d] %s runnable=%s" % (i, len(ts_repos), repo, runnable))
            except Exception as e:
                P.log("[%d/%d] %s failed: %r" % (i, len(ts_repos), futs[f], e))
    rows = [P.read_json(work / "state" / "task2" / (r + ".json")) for r in sorted(pct)]
    rows = sorted((r for r in rows if r), key=lambda r: r["Repository"].lower())
    P.write_csv(ROOT / "task2" / "output" / "execution_results.csv", rows, T2.FIELDS)
    T2.write_runnable_md(ROOT / "RUNNABLE.md", rows)
    runnable = [r["Repository"] for r in rows if r["Runnable"] == "Yes"]
    s3 = T3.aggregate(work, runnable, ROOT / "task3" / "output")
    s4 = T4.aggregate(work, runnable, ROOT / "task4" / "output", data_root)
    P.log("runnable %d of %d" % (len(runnable), len(rows)))
    P.log("task3 %s" % s3)
    P.log("task4 %s" % s4)
    return 0


if __name__ == "__main__":
    sys.exit(main())
