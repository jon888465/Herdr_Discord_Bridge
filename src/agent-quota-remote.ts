/** Fixed remote program. Open each directory relative to its pinned parent. */
const program = String.raw`
import datetime, heapq, json, math, os, re, stat, time

directory = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
budget = 4096
files = []
now = time.time()
newest = None
result = {}

def inspect(fd):
    global newest, result
    size = os.fstat(fd).st_size
    start = max(0, size - 262144)
    os.lseek(fd, start, os.SEEK_SET)
    data = os.read(fd, min(size, 262144)).splitlines()
    for line in data[bool(start):]:
        if b'"rate_limits"' not in line:
            continue
        try:
            event = json.loads(line)
            payload = event["payload"]
            if event["type"] != "event_msg" or payload["type"] != "token_count":
                continue
            stamp = datetime.datetime.fromisoformat(event["timestamp"].replace("Z", "+00:00"))
            if stamp.tzinfo is None:
                continue
            at = stamp.timestamp()
            if at > now or newest is not None and at < newest:
                continue
            limits = {}
            for key in ("primary", "secondary"):
                raw = payload["rate_limits"].get(key)
                if not isinstance(raw, dict):
                    continue
                allowed = {k: raw[k] for k in ("used_percent", "window_minutes", "resets_at")
                           if type(raw.get(k)) in (int, float) and math.isfinite(raw[k])}
                if "used_percent" in allowed and allowed.get("window_minutes", 0) > 0:
                    limits[key] = allowed
            if limits:
                newest = at
                result = {"timestamp": stamp.isoformat(), "rate_limits": limits}
        except (AttributeError, KeyError, TypeError, ValueError, OverflowError, RecursionError):
            continue

def visit(fd, path, depth):
    global budget
    children = []
    with os.scandir(fd) as entries:
        for item in entries:
            if not budget:
                break
            budget -= 1
            try:
                if depth < 3 and re.fullmatch(r"[0-9]{2,4}", item.name) and item.is_dir(follow_symlinks=False):
                    children.append(item.name)
                if re.fullmatch(r"rollout-.*[.]jsonl", item.name) and item.is_file(follow_symlinks=False):
                    files.append((item.stat(follow_symlinks=False).st_mtime, path + (item.name,)))
            except OSError:
                continue
    for name in sorted(children, reverse=True):
        if not budget:
            break
        try:
            child = os.open(name, directory, dir_fd=fd)
            try:
                visit(child, path + (name,), depth + 1)
            finally:
                os.close(child)
        except OSError:
            continue

def open_path(root, parts, flags):
    fd = os.dup(root)
    try:
        for part in parts[:-1]:
            child = os.open(part, directory, dir_fd=fd)
            os.close(fd)
            fd = child
        return os.open(parts[-1], flags, dir_fd=fd)
    finally:
        os.close(fd)

try:
    home = os.path.expanduser("~")
    base = os.environ.get("CODEX_HOME") or os.path.join(home, ".codex")
    parts = os.path.abspath(os.path.join(base, "sessions")).split("/")[1:]
    root = os.open("/", directory)
    try:
        sessions = open_path(root, parts, directory)
    finally:
        os.close(root)
    try:
        visit(sessions, (), 0)
        for _, path in heapq.nlargest(32, files):
            try:
                fd = open_path(sessions, path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                try:
                    if stat.S_ISREG(os.fstat(fd).st_mode):
                        inspect(fd)
                finally:
                    os.close(fd)
            except OSError:
                continue
    finally:
        os.close(sessions)
except FileNotFoundError:
    pass

encoded = json.dumps(result, allow_nan=False)
if len(encoded) > 4095:
    raise SystemExit(1)
print(encoded)
`;

// sshRemoteExec rejects control characters in argv.
export const remoteQuotaCommand = [
  "python3",
  "-I",
  "-c",
  `exec(${JSON.stringify(program)})`,
];
