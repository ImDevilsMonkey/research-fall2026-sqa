import csv
import fnmatch
import re
import json
import os
import shutil
import signal
import subprocess
import sys
import time
import zipfile
from pathlib import Path

from tqdm import tqdm

ROOT = Path(__file__).resolve().parent.parent
HARNESS = ROOT / "harness"
TS_EXT = (".ts", ".tsx", ".mts", ".cts")
SKIP_DIRS = {".git", "node_modules"}
IS_WIN = os.name == "nt"


def is_ts_related(name):
    low = name.lower()
    return low.endswith(TS_EXT) or (low.startswith("tsconfig") and low.endswith(".json"))


def scan_dataset(source):
    source = Path(source)
    counts = {}
    if source.is_file() and zipfile.is_zipfile(source):
        with zipfile.ZipFile(source) as z:
            for info in z.infolist():
                parts = info.filename.split("/")
                repo = parts[0]
                if not repo:
                    continue
                counts.setdefault(repo, [0, 0])
                if info.is_dir() or any(p in SKIP_DIRS for p in parts[1:-1]):
                    continue
                counts[repo][0] += 1
                if is_ts_related(parts[-1]):
                    counts[repo][1] += 1
    else:
        for repo_dir in sorted(p for p in source.iterdir() if p.is_dir()):
            total = 0
            ts = 0
            for dirpath, dirnames, filenames in os.walk(repo_dir):
                dirnames[:] = [d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".fch")]
                for f in filenames:
                    total += 1
                    if is_ts_related(f):
                        ts += 1
            counts[repo_dir.name] = [total, ts]
    return counts


def classify(counts, threshold):
    rows = []
    for repo in sorted(counts, key=str.lower):
        total, ts = counts[repo]
        pct = (100.0 * ts / total) if total else 0.0
        rows.append({
            "Repository": repo,
            "TotalFiles": total,
            "TypeScriptFiles": ts,
            "TypeScriptPercent": round(pct, 2),
            "IsTypeScriptRepo": "Yes" if total and ts / total >= threshold else "No",
        })
    return rows


def long_path(p):
    s = str(Path(p).resolve())
    if IS_WIN and not s.startswith("\\\\?\\"):
        return "\\\\?\\" + s
    return s


def materialize(source, repos, work_dir):
    source = Path(source)
    if source.is_dir():
        return source
    dest = Path(work_dir) / "repos"
    dest.mkdir(parents=True, exist_ok=True)
    wanted = set(repos)
    pending = [r for r in wanted if not (dest / r / ".fch_extracted").exists()]
    if not pending:
        return dest
    pending = set(pending)
    with zipfile.ZipFile(source) as z:
        for info in z.infolist():
            parts = info.filename.split("/")
            if parts[0] not in pending or info.is_dir():
                continue
            if any(p in SKIP_DIRS for p in parts[1:-1]):
                continue
            target = dest.joinpath(*parts)
            os.makedirs(long_path(target.parent), exist_ok=True)
            with z.open(info) as src, open(long_path(target), "wb") as out:
                shutil.copyfileobj(src, out)
    for r in pending:
        (dest / r).mkdir(parents=True, exist_ok=True)
        (dest / r / ".fch_extracted").write_text("ok")
    return dest


def read_json(path):
    try:
        with open(path, encoding="utf-8-sig") as f:
            return json.load(f)
    except Exception:
        return None


def find_extension_root(repo_dir):
    repo_dir = Path(repo_dir)
    candidates = []
    for dirpath, dirnames, filenames in os.walk(repo_dir):
        rel = Path(dirpath).relative_to(repo_dir)
        depth = len(rel.parts)
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and d not in ("test", "tests", "out", "dist", "build", "testdata", "fixtures") and not d.startswith("."))
        if depth >= 3:
            dirnames[:] = []
        if "package.json" in filenames:
            pkg = read_json(Path(dirpath) / "package.json")
            if isinstance(pkg, dict) and isinstance(pkg.get("engines"), dict) and "vscode" in pkg["engines"]:
                candidates.append((depth, str(rel), Path(dirpath), pkg))
    if candidates:
        candidates.sort(key=lambda c: (c[0], c[1]))
        return candidates[0][2], candidates[0][3]
    pkg = read_json(repo_dir / "package.json")
    if isinstance(pkg, dict):
        return repo_dir, pkg
    return None, None


def workspace_globs(pkg):
    ws = pkg.get("workspaces") if isinstance(pkg, dict) else None
    if isinstance(ws, dict):
        ws = ws.get("packages")
    return ws if isinstance(ws, list) else []


def find_install_root(ext_dir, repo_dir):
    ext_dir = Path(ext_dir)
    repo_dir = Path(repo_dir)
    cur = ext_dir.parent
    while True:
        try:
            cur.relative_to(repo_dir)
        except ValueError:
            break
        pkg = read_json(cur / "package.json")
        if (cur / "pnpm-workspace.yaml").exists() and pkg is not None:
            return cur
        if pkg is not None:
            rel = ext_dir.relative_to(cur).as_posix()
            for g in workspace_globs(pkg):
                g = str(g).strip().lstrip("./").rstrip("/")
                if fnmatch.fnmatchcase(rel, g) or (g.endswith("/**") and (rel + "/").startswith(g[:-2])):
                    return cur
        if cur == repo_dir:
            break
        cur = cur.parent
    return ext_dir


def detect_package_manager(install_root, pkg):
    install_root = Path(install_root)
    pm_field = ""
    root_pkg = read_json(install_root / "package.json") or {}
    for p in (root_pkg, pkg or {}):
        if isinstance(p, dict) and isinstance(p.get("packageManager"), str):
            pm_field = p["packageManager"]
            break
    if pm_field.startswith("pnpm") or (install_root / "pnpm-lock.yaml").exists():
        return "pnpm"
    if pm_field.startswith("yarn@") and not pm_field.startswith("yarn@1"):
        return "yarn-berry"
    if (install_root / "yarn.lock").exists() and not (install_root / "package-lock.json").exists():
        return "yarn"
    return "npm"


def tool(name):
    found = shutil.which(name)
    return found


def base_env():
    env = dict(os.environ)
    env.update({
        "CI": "true",
        "HUSKY": "0",
        "ADBLOCK": "1",
        "DISABLE_OPENCOLLECTIVE": "1",
        "ELECTRON_SKIP_BINARY_DOWNLOAD": "1",
        "PUPPETEER_SKIP_DOWNLOAD": "1",
        "PUPPETEER_SKIP_CHROMIUM_DOWNLOAD": "1",
        "PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD": "1",
        "COREPACK_ENABLE_DOWNLOAD_PROMPT": "0",
        "COREPACK_ENABLE_STRICT": "0",
        "YARN_ENABLE_IMMUTABLE_INSTALLS": "false",
        "YARN_ENABLE_SCRIPTS": "false",
        "npm_config_yes": "true",
        "npm_config_fund": "false",
        "npm_config_audit": "false",
        "npm_config_update_notifier": "false",
        "npm_config_registry": "https://registry.npmjs.org/",
        "YARN_REGISTRY": "https://registry.yarnpkg.com",
        "npm_config_engine_strict": "false",
        "npm_config_fetch_retries": "1",
        "npm_config_fetch_retry_mintimeout": "2000",
        "npm_config_fetch_retry_maxtimeout": "8000",
        "npm_config_fetch_timeout": "120000",
        "NODE_OPTIONS": "--max-old-space-size=4096",
    })
    return env


def kill_tree(proc):
    try:
        if IS_WIN:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(proc.pid)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        else:
            os.killpg(proc.pid, signal.SIGKILL)
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass


def run(cmd, cwd, timeout, log_path=None, env=None):
    start = time.time()
    kwargs = {}
    if IS_WIN:
        kwargs["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP
    else:
        kwargs["start_new_session"] = True
    log = open(log_path, "ab") if log_path else subprocess.DEVNULL
    if log_path:
        log.write(("\n$ " + " ".join(str(c) for c in cmd) + "\n").encode())
        log.flush()
    try:
        proc = subprocess.Popen([str(c) for c in cmd], cwd=str(cwd), stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env or base_env(), **kwargs)
    except OSError as e:
        if log_path:
            log.write(("failed to start: %s\n" % e).encode())
            log.close()
        return 127, False, 0.0
    timed_out = False
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        timed_out = True
        kill_tree(proc)
        try:
            proc.wait(timeout=30)
        except Exception:
            pass
    if log_path:
        log.write(("\n[exit %s%s after %.1fs]\n" % (proc.returncode, " TIMEOUT" if timed_out else "", time.time() - start)).encode())
        log.close()
    return (proc.returncode if not timed_out else -9), timed_out, time.time() - start


def run_capture(cmd, cwd, timeout, env=None):
    kwargs = {}
    if not IS_WIN:
        kwargs["start_new_session"] = True
    try:
        proc = subprocess.Popen([str(c) for c in cmd], cwd=str(cwd), stdout=subprocess.PIPE, stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, env=env or base_env(), **kwargs)
    except OSError as e:
        return 127, "", str(e), False
    try:
        out, err = proc.communicate(timeout=timeout)
        return proc.returncode, out.decode("utf-8", "replace"), err.decode("utf-8", "replace"), False
    except subprocess.TimeoutExpired:
        kill_tree(proc)
        try:
            out, err = proc.communicate(timeout=30)
        except Exception:
            out, err = b"", b""
        return -9, out.decode("utf-8", "replace"), err.decode("utf-8", "replace"), True


def tail(path, n=6):
    try:
        with open(path, "rb") as f:
            f.seek(0, 2)
            size = f.tell()
            f.seek(max(0, size - 20000))
            lines = f.read().decode("utf-8", "replace").splitlines()
    except Exception:
        return ""
    keep = []
    for line in lines:
        s = line.strip()
        if not s or s.startswith("[exit") or s.startswith("$ "):
            continue
        if "error" in s.lower() or "ERR" in s or "fail" in s.lower() or "cannot" in s.lower():
            keep.append(s)
    out = keep[-n:] if keep else [l.strip() for l in lines if l.strip() and not l.startswith("[exit")][-n:]
    return " | ".join(out)[:400]


def yarn_berry(install_root):
    rc = Path(install_root) / ".yarnrc.yml"
    if rc.exists():
        for line in rc.read_text(encoding="utf-8", errors="replace").splitlines():
            if line.strip().startswith("yarnPath:"):
                p = Path(install_root) / line.split(":", 1)[1].strip().strip("'\"")
                if p.exists():
                    return [tool("node"), p]
    return [tool("npm"), "exec", "--yes", "--package=@yarnpkg/cli-dist@4", "--", "yarn"]


def pnpm_cmd():
    if tool("pnpm"):
        return [tool("pnpm")]
    return [tool("npm"), "exec", "--yes", "--package=pnpm@9", "--", "pnpm"]


KNOWN_HOSTS = ("registry.npmjs.org", "registry.yarnpkg.com", "github.com", "codeload.github.com", "registry.npmmirror.com.invalid")


def lockfile_uses_other_registry(install_root):
    for name in ("package-lock.json", "yarn.lock", "npm-shrinkwrap.json"):
        p = Path(install_root) / name
        if not p.exists():
            continue
        try:
            text = p.read_text(encoding="utf-8", errors="replace")
        except Exception:
            continue
        for host in set(re.findall(r'"?resolved"?:?\s*"?(?:git\+)?https?://([^/"\s]+)/', text)):
            if host not in KNOWN_HOSTS:
                return True
    return False


def install_commands(pm, install_root):
    npm = tool("npm")
    common = ["--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps", "--loglevel=error"]
    npm_cmd = [npm, "install"] + common
    npm_ci = [npm, "ci"] + common
    npm_fresh = [npm, "install", "--no-package-lock", "--replace-registry-host=always", "--force"] + common
    has_lock = (Path(install_root) / "package-lock.json").exists() or (Path(install_root) / "npm-shrinkwrap.json").exists()
    if pm == "pnpm":
        return [("pnpm", pnpm_cmd() + ["install", "--ignore-scripts", "--no-frozen-lockfile", "--reporter=append-only"]), ("npm", npm_cmd), ("npm", npm_fresh)]
    if pm == "yarn-berry":
        return [("yarn-berry", yarn_berry(install_root) + ["install", "--mode=skip-build"]), ("npm", npm_cmd), ("npm", npm_fresh)]
    if pm == "yarn":
        cmds = []
        if tool("yarn"):
            cmds.append(("yarn", [tool("yarn"), "install", "--ignore-scripts", "--ignore-engines", "--non-interactive", "--network-timeout", "600000"]))
        cmds.append(("npm", npm_cmd))
        cmds.append(("npm", npm_fresh))
        return cmds
    if lockfile_uses_other_registry(install_root):
        return [("npm", npm_fresh), ("npm", npm_cmd)]
    if has_lock:
        return [("npm", npm_ci), ("npm", npm_cmd), ("npm", npm_fresh)]
    return [("npm", npm_cmd), ("npm", npm_fresh)]


def run_script_command(pm, script, cwd=None):
    if pm == "pnpm":
        return pnpm_cmd() + ["run", script]
    if pm == "yarn-berry":
        root = Path(cwd) if cwd else Path.cwd()
        for cand in [root] + list(root.parents)[:4]:
            if (cand / ".yarnrc.yml").exists():
                return yarn_berry(cand) + ["run", script]
        return yarn_berry(root) + ["run", script]
    if pm == "yarn" and tool("yarn"):
        return [tool("yarn"), "run", script]
    return [tool("npm"), "run", script]


def has_node_modules(path):
    nm = Path(path) / "node_modules"
    try:
        return nm.is_dir() and any(nm.iterdir())
    except Exception:
        return False


def ensure_vscode_types(ext_dir, pkg, log_path, timeout):
    deps = {}
    for k in ("dependencies", "devDependencies"):
        if isinstance(pkg.get(k), dict):
            deps.update(pkg[k])
    nm = Path(ext_dir) / "node_modules"
    if "@types/vscode" in deps or (nm / "@types" / "vscode").exists():
        return
    if (nm / "vscode" / "vscode.d.ts").exists():
        return
    if "vscode" not in deps and not (nm / "vscode").exists():
        return
    engine = str((pkg.get("engines") or {}).get("vscode", "")).lstrip("^~>= ")
    parts = engine.split(".")
    spec = "@types/vscode"
    if len(parts) >= 2 and parts[0].isdigit() and parts[1].isdigit():
        spec = "@types/vscode@~%s.%s.0" % (parts[0], parts[1])
    for s in (spec, "@types/vscode"):
        code, _, _ = run([tool("npm"), "install", "--no-save", "--ignore-scripts", "--no-audit", "--no-fund", "--legacy-peer-deps", "--loglevel=error", s], ext_dir, timeout, log_path)
        if code == 0:
            return


MARKER = ".fch_installed"


def install_dependencies(ext_dir, repo_dir, pkg, log_dir, timeout=900):
    install_root = find_install_root(ext_dir, repo_dir)
    pm = detect_package_manager(install_root, pkg)
    log_path = Path(log_dir) / "install.log"
    marker = Path(install_root) / "node_modules" / MARKER
    if marker.exists():
        return {"pm": marker.read_text().strip() or pm, "install_root": install_root, "ok": True, "detail": "already installed"}
    if (Path(install_root) / "node_modules").exists():
        shutil.rmtree(Path(install_root) / "node_modules", ignore_errors=True)
    ok = False
    used = pm
    for label, cmd in install_commands(pm, install_root):
        code, timed_out, _ = run(cmd, install_root, timeout, log_path)
        if code == 0:
            ok = True
            used = label
            break
    if ok:
        post = (pkg.get("scripts") or {}).get("postinstall") if install_root == Path(ext_dir) else None
        if post and "husky" not in post:
            run(run_script_command(used, "postinstall", install_root), install_root, 600, log_path)
        ensure_vscode_types(ext_dir, pkg, log_path, 600)
        try:
            (Path(install_root) / "node_modules").mkdir(exist_ok=True)
            marker.write_text(used)
        except Exception:
            pass
    return {"pm": used, "install_root": install_root, "ok": ok, "detail": "" if ok else tail(log_path)}


BUILD_SCRIPTS = ("compile", "build", "vscode:prepublish", "esbuild", "webpack", "compile-tsc", "build:extension", "compile:extension", "bundle", "package:extension", "compile-web")


def local_tsc(cwd):
    cur = Path(cwd)
    for _ in range(6):
        cand = cur / "node_modules" / "typescript" / "bin" / "tsc"
        if cand.exists():
            return cand
        if cur.parent == cur:
            break
        cur = cur.parent
    return HARNESS / "node_modules" / "typescript" / "bin" / "tsc"


WATCH_FLAGS = ("--watch", "-watch", "-w", "watch", "serve", "--serve", "dev")


def is_watch_script(cmd):
    tokens = str(cmd).replace("&&", " ").replace(";", " ").split()
    return any(t in WATCH_FLAGS or t.startswith("--watch") or t.endswith(":watch") or t == "watch" for t in tokens)


def direct_type_packages(pkg):
    names = []
    for k in ("dependencies", "devDependencies"):
        d = pkg.get(k)
        if isinstance(d, dict):
            names += [n[len("@types/"):] for n in d if n.startswith("@types/")]
    if "vscode" not in names:
        names.append("vscode")
    return sorted(set(names))


def tsconfig_candidates(ext_dir):
    ext_dir = Path(ext_dir)
    if (ext_dir / "tsconfig.json").exists():
        return ["tsconfig.json"]
    out = []
    for sub in sorted(ext_dir.iterdir()):
        if sub.is_dir() and sub.name not in SKIP_DIRS and sub.name not in ("test", "tests", "out", "dist") and not sub.name.startswith(".") and (sub / "tsconfig.json").exists():
            out.append(sub.name + "/tsconfig.json")
    return out[:3]


def build_project(ext_dir, pkg, pm, log_dir, entry_resolver=None, timeout=600):
    scripts = pkg.get("scripts") or {}
    log_path = Path(log_dir) / "build.log"
    attempts = []
    for s in BUILD_SCRIPTS:
        if s in scripts and not is_watch_script(scripts[s]):
            attempts.append(("%s run %s" % (pm.split("-")[0], s), [run_script_command(pm, s, ext_dir)]))
    configs = tsconfig_candidates(ext_dir)
    if configs:
        tsc = local_tsc(ext_dir)
        attempts.append(("tsc -p " + " -p ".join(configs), [[tool("node"), tsc, "-p", c] for c in configs]))
        types = ",".join(direct_type_packages(pkg))
        attempts.append(("tsc -p " + " -p ".join(configs) + " --skipLibCheck --types " + types, [[tool("node"), tsc, "-p", c, "--skipLibCheck", "--types", types] for c in configs]))
    if not attempts:
        return {"ok": False, "status": "Failed", "command": "", "detail": "no build script or tsconfig.json"}
    start = time.time() - 2

    def entry_ready():
        e = entry_resolver() if entry_resolver else None
        return e is None or Path(e).is_file()

    first = ""
    passed = None
    for label, cmds in attempts:
        all_ok = True
        for cmd in cmds:
            code, timed_out, _ = run(cmd, ext_dir, timeout, log_path)
            if code != 0:
                all_ok = False
                if not first:
                    first = ("timeout after %ss" % timeout) if timed_out else tail(log_path)
                break
        if all_ok:
            if entry_ready():
                return {"ok": True, "status": "Passed", "command": label, "detail": ""}
            if passed is None:
                passed = label
    if passed is not None:
        return {"ok": True, "status": "Passed", "command": passed, "detail": ""}
    entry = entry_resolver() if entry_resolver else None
    if entry is not None and Path(entry).is_file() and Path(entry).stat().st_mtime >= start:
        return {"ok": True, "status": "Passed with type errors", "command": attempts[-1][0], "detail": first}
    return {"ok": False, "status": "Failed", "command": attempts[0][0], "detail": first}


def resolve_entry(ext_dir, pkg):
    main = pkg.get("main") or pkg.get("browser")
    if not isinstance(main, str) or not main.strip():
        return None
    base = (Path(ext_dir) / main).resolve()
    for cand in (base, Path(str(base) + ".js"), Path(str(base) + ".cjs"), base / "index.js"):
        if cand.is_file():
            return cand
    return base


def source_entry(ext_dir, pkg):
    ext_dir = Path(ext_dir)
    main = pkg.get("main") if isinstance(pkg, dict) else None
    if not isinstance(main, str) or not main.strip():
        return None
    rel = main.strip().lstrip("./").replace("\\", "/")
    for ext in (".js", ".cjs", ".mjs"):
        if rel.endswith(ext):
            rel = rel[: -len(ext)]
    parts = rel.split("/")
    cands = []
    cfg = read_json(ext_dir / "tsconfig.json") or {}
    opts = cfg.get("compilerOptions") or {}
    out_dir = str(opts.get("outDir", "")).strip("./").replace("\\", "/")
    root_dir = str(opts.get("rootDir", "")).strip("./").replace("\\", "/")
    if out_dir and rel.startswith(out_dir + "/"):
        rest = rel[len(out_dir) + 1:]
        cands += [(root_dir + "/" + rest) if root_dir else rest, "src/" + rest]
    if len(parts) > 1:
        cands += ["src/" + "/".join(parts[1:]), "/".join(parts[1:]), "src/" + parts[-1]]
    cands += [rel, "src/" + parts[-1], "src/extension", "src/main", "extension", "client/src/extension"]
    for c in cands:
        for suffix in (".ts", ".tsx", "/index.ts"):
            p = ext_dir / (c + suffix)
            if c and p.is_file() and not p.name.endswith(".d.ts"):
                return p
    return None


def load_check(entry, ext_dir, timeout=90):
    if entry is None:
        return {"loaded": False, "error": "package.json has no main/browser entry"}
    if not Path(entry).is_file():
        return {"loaded": False, "error": "entry point not produced by build: %s" % Path(entry).name}
    sandbox = Path(ext_dir) / ".fch_sandbox"
    sandbox.mkdir(exist_ok=True)
    env = base_env()
    env["FCH_SANDBOX"] = str(sandbox)
    env["FCH_EXT_ROOT"] = str(ext_dir)
    code, out, err, timed_out = run_capture([tool("node"), HARNESS / "loadcheck.js", entry, ext_dir], sandbox, timeout, env)
    for line in out.splitlines():
        if line.startswith("@@LOADCHECK@@"):
            try:
                return json.loads(line[len("@@LOADCHECK@@"):])
            except Exception:
                pass
    msg = "load check timed out" if timed_out else ((err.strip().splitlines() or ["load check crashed"])[-1])[:300]
    return {"loaded": False, "error": msg}


def remove_node_modules(repo_dir):
    for dirpath, dirnames, filenames in os.walk(repo_dir):
        if "node_modules" in dirnames:
            shutil.rmtree(long_path(Path(dirpath) / "node_modules"), ignore_errors=True)
            dirnames.remove("node_modules")
        dirnames[:] = [d for d in dirnames if d != ".git"]


PATH_PREFIXES = []
LOCAL_PATH = re.compile(r"(?:/root|/home/[^/\s'\"]+|/Users/[^/\s'\"]+|[A-Za-z]:\\Users\\[^\\\s'\"]+)(?:[/\\][^\s'\",)]*)*")


def register_paths(*pairs):
    for p, repl in pairs:
        if not p:
            continue
        base = str(Path(p).resolve())
        for variant in {base, base.replace("\\", "/")}:
            PATH_PREFIXES.append((variant.rstrip("/\\") + "/", repl))
            PATH_PREFIXES.append((variant.rstrip("/\\") + "\\", repl))
    PATH_PREFIXES.sort(key=lambda x: -len(x[0]))


def scrub(value):
    if not isinstance(value, str):
        return value
    for prefix, repl in PATH_PREFIXES:
        value = value.replace(prefix, repl)
    return LOCAL_PATH.sub("<local path>", value)


def write_csv(path, rows, fields):
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", newline="", encoding="utf-8", errors="backslashreplace") as f:
        w = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
        w.writeheader()
        for r in rows:
            w.writerow({k: scrub(v) for k, v in r.items()})


def read_csv(path):
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


TEST_DIRS = {"test", "tests", "__tests__", "__mocks__", "__fixtures__", "fixtures", "testdata", "test-data", "e2e", "spec", "specs", "testfixtures", "test-fixtures", "integrationtests", "integration-tests", "mocks", "__snapshots__", "test-utils", "testutils", "unittests", "unit-tests"}
TEST_NAME = re.compile(r"([._-](test|tests|spec|specs|e2e))\.(ts|tsx|mts|cts)$", re.I)


def is_test_file(rel):
    parts = rel.replace("\\", "/").split("/")
    if any(p.lower() in TEST_DIRS for p in parts[:-1]):
        return True
    name = parts[-1].lower()
    return bool(TEST_NAME.search(name)) or name in ("runtest.ts", "runtests.ts", "testrunner.ts")


def ts_source_files(repo_dir):
    out = []
    repo_dir = Path(repo_dir)
    for dirpath, dirnames, filenames in os.walk(repo_dir):
        dirnames[:] = sorted(d for d in dirnames if d not in SKIP_DIRS and not d.startswith(".fch"))
        for f in sorted(filenames):
            low = f.lower()
            if low.endswith(TS_EXT) and not low.endswith(".d.ts") and not low.endswith(".d.mts") and not low.endswith(".d.cts"):
                out.append(Path(dirpath) / f)
    return out


def ensure_harness():
    if (HARNESS / "node_modules" / "fast-check").exists() and (HARNESS / "node_modules" / "esbuild").exists() and (HARNESS / "node_modules" / "typescript").exists():
        return True
    code, _, _ = run([tool("npm"), "install", "--no-audit", "--no-fund"], HARNESS, 600)
    return code == 0


register_paths((ROOT, ""), (HARNESS, "harness/"))


def log(msg):
    tqdm.write("[%s] %s" % (time.strftime("%H:%M:%S"), msg))


def progress(iterable, total, desc):
    return tqdm(iterable, total=total, desc=desc, unit="repo", dynamic_ncols=True, file=sys.stderr)
