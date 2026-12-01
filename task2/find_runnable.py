import argparse
import json
import sys
from concurrent.futures import ThreadPoolExecutor, as_completed
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from common import pipeline as P

FIELDS = [
    "Repository",
    "TypeScriptPercent",
    "ExtensionRoot",
    "PackageManager",
    "InstallStatus",
    "BuildCommand",
    "BuildStatus",
    "EntryPoint",
    "EntryLoads",
    "ActivateExported",
    "ActivationResult",
    "Runnable",
    "FailureStage",
    "FailureReason",
]


def evaluate(repo, data_root, work, ts_pct, keep_deps):
    state_file = work / "state" / "task2" / (repo + ".json")
    cached = P.read_json(state_file)
    if cached:
        return cached
    repo_dir = data_root / repo
    log_dir = work / "logs" / repo
    log_dir.mkdir(parents=True, exist_ok=True)
    row = {k: "" for k in FIELDS}
    row.update({"Repository": repo, "TypeScriptPercent": ts_pct, "Runnable": "No"})
    ext_dir, pkg = P.find_extension_root(repo_dir)
    if ext_dir is None:
        row.update({"FailureStage": "setup", "FailureReason": "no package.json found"})
        return save(state_file, row)
    row["ExtensionRoot"] = ext_dir.relative_to(repo_dir).as_posix() or "."
    inst = P.install_dependencies(ext_dir, repo_dir, pkg, log_dir)
    row["PackageManager"] = inst["pm"]
    row["InstallStatus"] = "Passed" if inst["ok"] else "Failed"
    if not inst["ok"]:
        row.update({"FailureStage": "install", "FailureReason": inst["detail"]})
        if not keep_deps:
            P.remove_node_modules(repo_dir)
        return save(state_file, row)
    b = P.build_project(ext_dir, pkg, inst["pm"], log_dir, lambda: P.resolve_entry(ext_dir, pkg))
    row["BuildCommand"] = b["command"]
    row["BuildStatus"] = b["status"]
    if not b["ok"]:
        row.update({"FailureStage": "build", "FailureReason": b["detail"]})
        if not keep_deps:
            P.remove_node_modules(repo_dir)
        return save(state_file, row)
    entry = P.resolve_entry(ext_dir, pkg)
    row["EntryPoint"] = entry.relative_to(repo_dir).as_posix() if entry is not None and str(entry).startswith(str(repo_dir)) else (str(entry) if entry else "")
    lc = P.load_check(entry, ext_dir)
    row["EntryLoads"] = "Yes" if lc.get("loaded") else "No"
    row["ActivateExported"] = "Yes" if lc.get("hasActivate") else "No"
    if lc.get("hasActivate"):
        row["ActivationResult"] = "activated" if lc.get("activated") else ("error: " + (lc.get("activateError") or ""))[:200]
    is_extension = isinstance(pkg.get("engines"), dict) and "vscode" in pkg["engines"]
    if not lc.get("loaded"):
        row.update({"FailureStage": "load", "FailureReason": lc.get("error", "")})
    elif is_extension and not lc.get("hasActivate"):
        row.update({"FailureStage": "load", "FailureReason": "entry module does not export activate()"})
    else:
        row["Runnable"] = "Yes"
    if not keep_deps and row["Runnable"] != "Yes":
        P.remove_node_modules(repo_dir)
    return save(state_file, row)


def save(state_file, row):
    state_file.parent.mkdir(parents=True, exist_ok=True)
    state_file.write_text(json.dumps(row, indent=1), encoding="utf-8")
    return row


def write_runnable_md(path, rows):
    runnable = sorted((r for r in rows if r["Runnable"] == "Yes"), key=lambda r: r["Repository"].lower())
    lines = ["# Runnable Repositories", "", "Repositories with at least 5% TypeScript-related files whose dependencies installed, whose TypeScript build succeeded, and whose compiled extension entry point loaded and exported `activate()`.", "", "Total: %d" % len(runnable), ""]
    lines += ["| # | Repository | Build command | Entry point |", "|---|---|---|---|"]
    for i, r in enumerate(runnable, 1):
        lines.append("| %d | %s | `%s` | `%s` |" % (i, r["Repository"], r["BuildCommand"], r["EntryPoint"]))
    Path(path).write_text("\n".join(lines) + "\n", encoding="utf-8")


def main(argv=None):
    ap = argparse.ArgumentParser(description="Task-2: find TypeScript VS Code extension repositories and check which ones are runnable")
    ap.add_argument("--dataset", required=True, help="dataset zip file or folder that holds one folder per repository")
    ap.add_argument("--work", default=str(P.ROOT / "work"), help="working folder for extracted repositories, logs and state")
    ap.add_argument("--out", default=str(Path(__file__).resolve().parent / "output"), help="folder for CSV results")
    ap.add_argument("--threshold", type=float, default=0.05, help="minimum share of TypeScript-related files")
    ap.add_argument("--jobs", type=int, default=2, help="repositories processed in parallel")
    ap.add_argument("--repos", nargs="*", help="only process these repositories")
    ap.add_argument("--classify-only", action="store_true", help="only write the TypeScript classification")
    ap.add_argument("--clean", action="store_true", help="delete node_modules of repositories that are not runnable")
    args = ap.parse_args(argv)

    work = Path(args.work).resolve()
    out = Path(args.out).resolve()
    work.mkdir(parents=True, exist_ok=True)
    P.log("scanning dataset %s" % args.dataset)
    counts = P.scan_dataset(args.dataset)
    cls = P.classify(counts, args.threshold)
    P.write_csv(out / "ts_classification.csv", cls, ["Repository", "TotalFiles", "TypeScriptFiles", "TypeScriptPercent", "IsTypeScriptRepo"])
    ts_repos = [r["Repository"] for r in cls if r["IsTypeScriptRepo"] == "Yes"]
    P.log("%d repositories, %d with >= %.0f%% TypeScript-related files" % (len(cls), len(ts_repos), args.threshold * 100))
    if args.classify_only:
        return 0
    if args.repos:
        ts_repos = [r for r in ts_repos if r in set(args.repos)]
    if not P.ensure_harness():
        P.log("could not install harness dependencies in %s" % P.HARNESS)
        return 1
    data_root = P.materialize(args.dataset, ts_repos, work)
    P.register_paths((data_root, ""), (work, "work/"))
    pct = {r["Repository"]: r["TypeScriptPercent"] for r in cls}
    rows = []
    with ThreadPoolExecutor(max_workers=max(1, args.jobs)) as ex:
        futs = {ex.submit(evaluate, r, Path(data_root), work, pct[r], not args.clean): r for r in ts_repos}
        for i, f in enumerate(P.progress(as_completed(futs), len(futs), "repositories"), 1):
            r = futs[f]
            try:
                row = f.result()
            except Exception as e:
                row = {k: "" for k in FIELDS}
                row.update({"Repository": r, "Runnable": "No", "FailureStage": "harness", "FailureReason": repr(e)[:300]})
            rows.append(row)
            P.log("[%d/%d] %s -> %s %s" % (i, len(ts_repos), r, "RUNNABLE" if row["Runnable"] == "Yes" else "not runnable", row.get("FailureStage", "")))
    if not args.repos:
        all_rows = rows
    else:
        all_rows = []
        for r in sorted(pct):
            st = P.read_json(work / "state" / "task2" / (r + ".json"))
            if st:
                all_rows.append(st)
    all_rows.sort(key=lambda r: r["Repository"].lower())
    P.write_csv(out / "execution_results.csv", all_rows, FIELDS)
    write_runnable_md(P.ROOT / "RUNNABLE.md", all_rows)
    P.log("runnable: %d of %d" % (sum(1 for r in all_rows if r["Runnable"] == "Yes"), len(all_rows)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
