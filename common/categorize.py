import re

BROWSER_GLOBALS = re.compile(r"\b(document|window|navigator|acquireVsCodeApi|HTMLElement|HTMLInputElement|localStorage|sessionStorage|requestAnimationFrame|location|getComputedStyle|MutationObserver|ResizeObserver|IntersectionObserver|customElements|Element|DOMParser|self|webviewApi|vscode|tsvscode|monaco|\$|jQuery|React|ReactDOM|Event|CustomEvent|KeyboardEvent|MouseEvent|XMLHttpRequest|Worker|indexedDB|alert|confirm|history|screen)\s+is not defined")

VSCODE_API_PRECONDITION = re.compile(r"Illegal (argument|value)|line or character must be non-negative|Scheme is missing|\[UriError\]")


def classify_error(kind, name, message, origin):
    name = name or "Error"
    msg = message or ""
    if kind == "contract":
        return "Return type contract violation"
    if kind == "timeout":
        return "Hang (returned promise never settles)"
    if kind == "hang":
        return "Hang (synchronous timeout, possible infinite loop or catastrophic regex backtracking)"
    if kind == "oom":
        return "Resource exhaustion (out of memory)"
    if kind == "unhandled":
        return "Unhandled promise rejection or asynchronous exception"
    if origin == "vscode-api-stub" and VSCODE_API_PRECONDITION.search(msg):
        return "VS Code API precondition violation (unvalidated argument)"
    if name == "RangeError":
        if "Maximum call stack" in msg:
            return "Unbounded recursion (stack overflow)"
        return "Invalid numeric or length argument (RangeError)"
    if name == "TypeError":
        if re.search(r"Cannot (read|set) propert(y|ies) of (undefined|null)|Cannot destructure|of undefined|of null|undefined is not an object|null is not an object", msg):
            return "Null or undefined dereference"
        if re.search(r"is not a function|is not a constructor|is not callable", msg):
            return "Call on value of unexpected type"
        if re.search(r"is not iterable|Spread syntax|not async iterable", msg):
            return "Iteration over non-iterable value"
        if re.search(r"Cannot convert|Cannot mix BigInt|BigInt|toPrimitive|Symbol", msg):
            return "Implicit type conversion error"
        if re.search(r"ERR_INVALID_ARG|argument|must be (of type|a string|one of)|null bytes", msg, re.I):
            return "Invalid argument passed to Node.js API"
        if re.search(r"read.only|Cannot assign|Cannot add property|not extensible|Cannot redefine|frozen", msg):
            return "Write to read-only value"
        return "Type error"
    if name == "SyntaxError":
        if re.search(r"JSON|Unexpected token|Unexpected end of", msg):
            return "Unhandled JSON or text parse error"
        if re.search(r"regular expression|Invalid regexp|Unterminated character class|Nothing to repeat", msg, re.I):
            return "Unescaped input used as regular expression"
        return "Unhandled parse error"
    if name == "URIError":
        return "Malformed URI handling"
    if name == "ReferenceError":
        return "Undefined reference"
    if name in ("NonErrorThrow", "undefined"):
        return "Non-Error value thrown"
    if origin == "dependency":
        return "Exception raised inside a dependency (unvalidated input)"
    return "Explicit exception on generated input (missing input validation)"


def environment_reason(rec_result, is_module=True):
    res = rec_result or {}
    err = res.get("error") or {}
    msg = "%s: %s" % (err.get("name", ""), err.get("message", ""))
    if not is_module and err.get("name") == "ReferenceError":
        return "inconclusive: script file uses globals defined by other webview scripts (" + msg.split("\n")[0][:80] + ")"
    if res.get("instanceMode", "").startswith("prototype") and err.get("name") == "TypeError" and re.search(r"of (undefined|null)|is not a function|is not iterable", err.get("message", "")):
        return "inconclusive: constructor could not run, so instance fields were never initialized (" + msg.split("\n")[0][:80] + ")"
    if BROWSER_GLOBALS.search(msg):
        return "inconclusive: code needs a browser or webview DOM (" + msg.split("\n")[0][:80] + ")"
    if re.search(r"must be called before|has not been initiali[sz]ed|not (yet )?initiali[sz]ed|before using|has not been activated|not activated|was not registered", msg, re.I):
        return "inconclusive: function depends on state the extension sets up elsewhere (" + msg.split("\n")[0][:80] + ")"
    if "[sandbox]" in msg:
        return "inconclusive: blocked side effect (" + msg.split("\n")[0][:80] + ")"
    return None
