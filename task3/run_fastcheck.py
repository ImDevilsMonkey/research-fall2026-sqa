import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common import pipeline as P
from common.categorize import classify_error, environment_reason

FIELDS = ["FilePath", "TestCaseName", "FunctionName", "Status", "ExpectedValue", "ProvidedValue", "ErrorMessage", "FailureCategory", "InputParamater"]
SKIP_FIELDS = ["FilePath", "Reason", "FunctionConsidered"]
HERE = Path(__file__).resolve().parent


def repo_files(repo_dir, include_tests):
    files = []
    excluded = []
    for f in P.ts_source_files(repo_dir):
        rel = f.relative_to(repo_dir).as_posix()
        if not include_tests and P.is_test_file(rel):
            excluded.append(rel)
        else:
            files.append(f)
    return files, excluded


def run_repo(repo, repo_dir, work, opts):
    out = Path(work) / "task3" / (repo + ".jsonl")
    done = Path(work) / "task3" / (repo + ".done")
    if done.exists():
        return out
    out.parent.mkdir(parents=True, exist_ok=True)
    files, excluded = repo_files(repo_dir, opts.get("include_tests", False))
    lst = Path(work) / "task3" / (repo + ".files.json")
    lst.write_text(json.dumps([str(f) for f in files]), encoding="utf-8")
    (Path(work) / "task3" / (repo + ".excluded.json")).write_text(json.dumps(excluded), encoding="utf-8")
    sandbox = Path(work) / "sandbox" / ("t3_" + repo)
    sandbox.mkdir(parents=True, exist_ok=True)
    cmd = [P.tool("node"), "--max-old-space-size=2560", P.HARNESS / "task3.js", "--repo", repo_dir, "--files", lst, "--out", out, "--jobs", str(opts.get("jobs", 2)), "--num-runs", str(opts.get("num_runs", 100)), "--sandbox", sandbox]
    log = Path(work) / "logs" / repo / "task3.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    env = P.base_env()
    ext_dir, pkg = P.find_extension_root(repo_dir)
    if ext_dir is not None:
        env["FCH_EXT_ROOT"] = str(ext_dir)
        src_entry = P.source_entry(ext_dir, pkg)
        if src_entry is not None and opts.get("activate", True):
            cmd += ["--activate", src_entry]
    timeout = max(900, 20 * len(files))
    code, timed_out, secs = P.run(cmd, sandbox, timeout, log, env)
    if code == 0:
        done.write_text("%.1f" % secs)
    return out


def describe_expected(cand, res):
    ret = cand.get("retText") or "any"
    if res.get("checkedReturn"):
        return "completes without exception and returns %s" % ret
    return "completes without exception (declared return %s)" % ret


def test_name(cand):
    owner = (cand.get("className") + ".") if cand.get("className") else ""
    return "fc_prop_%s%s_robustness" % (owner, cand.get("name"))


def function_name(cand):
    return ((cand.get("className") + ".") if cand.get("className") else "") + str(cand.get("name"))


def rows_for_record(repo, rec):
    path = repo + "/" + rec["rel"]
    cand = rec.get("candidate") or {}
    res = rec.get("result") or {}
    if rec["status"] != "tested":
        return [], [{"FilePath": path, "Reason": rec.get("reason", ""), "FunctionConsidered": function_name(cand) if cand else ""}]
    phase = res.get("phase")
    failed = phase != "done" or bool(res.get("failed"))
    if failed and phase == "done":
        env = environment_reason(res, rec.get("isModule", True))
        if env:
            return [], [{"FilePath": path, "Reason": env, "FunctionConsidered": function_name(cand)}]
    expected = describe_expected(cand, res)
    base = {"FilePath": path, "TestCaseName": test_name(cand), "FunctionName": function_name(cand)}
    params = cand.get("params") or []
    if not failed:
        sample = res.get("sample") or {}
        provided = "%s (%s)" % (sample.get("out", "undefined"), sample.get("type", "undefined")) if sample else "completed without exception"
        row = dict(base, Status="Passed", ExpectedValue=expected, ProvidedValue=provided, ErrorMessage="NA", FailureCategory="NA")
        if not params:
            return [dict(row, InputParamater="(no parameters)")], []
        return [dict(row, InputParamater="%s: %s" % (p["name"], p["typeText"])) for p in params], []
    if phase == "hang":
        kind, err, origin = "hang", {"name": "Timeout", "message": "test did not finish within the hard time limit; worker terminated"}, "unknown"
        provided = "no result (execution did not terminate)"
        counter = []
    elif phase == "oom":
        kind, err, origin = "oom", res.get("error") or {"name": "OutOfMemory", "message": "worker ran out of memory"}, "unknown"
        provided = "no result (out of memory)"
        counter = []
    else:
        kind = res.get("failureKind") or "exception"
        err = res.get("error") or {}
        origin = (res.get("frame") or {}).get("origin", "unknown")
        counter = res.get("counterexample") or []
        if kind == "contract":
            msg = err.get("message", "")
            provided = msg.split(" but function returned ", 1)[1] if " but function returned " in msg else msg
        elif kind == "timeout":
            provided = "pending promise (never settled)"
        else:
            provided = "throws %s" % (err.get("name") or "Error")
    message = ("%s: %s" % (err.get("name", "Error"), err.get("message", ""))).split("\n")[0][:300]
    category = classify_error(kind, err.get("name"), err.get("message"), origin)
    row = dict(base, Status="Failed", ExpectedValue=expected, ProvidedValue=provided, ErrorMessage=message, FailureCategory=category)
    if not params:
        return [dict(row, InputParamater="(no parameters)")], []
    out = []
    for i, p in enumerate(params):
        val = (" = " + counter[i]) if i < len(counter) else ""
        out.append(dict(row, InputParamater="%s: %s%s" % (p["name"], p["typeText"], val)))
    return out, []


def aggregate(work, repos, out_dir):
    rows = []
    skipped = []
    stats = {"files": 0, "tested": 0, "passed": 0, "failed": 0, "skipped": 0, "excluded_tests": 0}
    for repo in sorted(repos, key=str.lower):
        f = Path(work) / "task3" / (repo + ".jsonl")
        if not f.exists():
            continue
        exc = Path(work) / "task3" / (repo + ".excluded.json")
        if exc.exists():
            for rel in json.loads(exc.read_text(encoding="utf-8")):
                skipped.append({"FilePath": repo + "/" + rel, "Reason": "test file (test code is not shipped in the extension)", "FunctionConsidered": ""})
                stats["excluded_tests"] += 1
        for line in f.read_text(encoding="utf-8").splitlines():
            if not line.strip():
                continue
            rec = json.loads(line)
            stats["files"] += 1
            r, s = rows_for_record(repo, rec)
            if r:
                stats["tested"] += 1
                if r[0]["Status"] == "Passed":
                    stats["passed"] += 1
                else:
                    stats["failed"] += 1
            if s:
                stats["skipped"] += 1
            rows += r
            skipped += s
    rows.sort(key=lambda r: (r["FilePath"].lower(), r["InputParamater"]))
    skipped.sort(key=lambda r: r["FilePath"].lower())
    P.write_csv(Path(out_dir) / "task3_fastcheck_results.csv", rows, FIELDS)
    P.write_csv(Path(out_dir) / "task3_files_not_tested.csv", skipped, SKIP_FIELDS)
    (Path(out_dir) / "task3_summary.json").write_text(json.dumps(stats, indent=1), encoding="utf-8")
    return stats


def runnable_repos(work):
    out = []
    for f in sorted((Path(work) / "state" / "task2").glob("*.json")):
        r = P.read_json(f)
        if r and r.get("Runnable") == "Yes":
            out.append(r)
    return out


def prepare_repo(row, data_root, work):
    repo_dir = Path(data_root) / row["Repository"]
    ext_dir, pkg = P.find_extension_root(repo_dir)
    if ext_dir is None:
        return repo_dir, False
    inst = P.install_dependencies(ext_dir, repo_dir, pkg, Path(work) / "logs" / row["Repository"])
    return repo_dir, inst["ok"]


def main(argv=None):
    ap = argparse.ArgumentParser(description="Task-3: fast-check property tests for one function in every TypeScript file of the runnable repositories")
    ap.add_argument("--dataset", required=True, help="dataset zip file or folder (same value used for Task-2)")
    ap.add_argument("--work", default=str(P.ROOT / "work"))
    ap.add_argument("--out", default=str(HERE / "output"))
    ap.add_argument("--repos", nargs="*")
    ap.add_argument("--jobs", type=int, default=2, help="parallel test workers per repository")
    ap.add_argument("--parallel-repos", type=int, default=1)
    ap.add_argument("--num-runs", type=int, default=100)
    ap.add_argument("--include-tests", action="store_true", help="also test files under test folders")
    ap.add_argument("--clean", action="store_true", help="delete node_modules after testing a repository")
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
    stats = aggregate(work, [r["Repository"] for r in runnable_repos(work)], args.out)
    P.log("task3: %s" % stats)
    return 0


if __name__ == "__main__":
    sys.exit(main())
