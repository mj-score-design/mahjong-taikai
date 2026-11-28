"""ローカル検証用の簡易サーバー（Supabase の代わり）
- 静的ファイルを配信し、/rest/v1/rpc/<関数名> をローカル PostgreSQL の本物の関数に（anon 権限で）つなぐ
- 本番と同じ SQL・同じ権限で、複数端末・圏外・同時入力などの画面テストができる
使い方（postgres ユーザーで）: python3 tests/localstack.py <port> <db>
"""
import json, os, re, subprocess, sys
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8124
DB = sys.argv[2] if len(sys.argv) > 2 else "mjlocal"
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))


def psql(sql, j=None):
    cmd = ["psql", "-X", "-q", "-At", "-d", DB, "-v", "ON_ERROR_STOP=1", "-v", "VERBOSITY=verbose"]
    if j is not None:
        cmd += ["-v", f"j={j}"]
    return subprocess.run(cmd, input=sql, capture_output=True, text=True)


# 関数の引数名と型
sig = {}
out = psql("""select p.proname, array_to_json(p.proargnames), array_to_json(p.proargtypes::regtype[]::text[])
              from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'""").stdout
for line in out.strip().splitlines():
    name, names, types = line.split("|")
    sig[name] = list(zip(json.loads(names or "[]"), json.loads(types or "[]")))


def pgrst_status(code):
    """PostgREST の SQLSTATE → HTTP ステータス対応（本番と同じ動きを再現）"""
    if code == "P0001": return 400
    if code.startswith("P0"): return 500
    if code == "28P01": return 403
    if code.startswith("28"): return 403
    if code == "42501": return 401
    if code in ("42883", "42P01"): return 404
    if code.startswith("08"): return 503
    if code.startswith(("09", "55", "57", "58", "F0", "HV", "XX")): return 500
    if code.startswith("23"): return 409 if code in ("23505", "23503") else 400
    if code.startswith("25"): return 500
    if code.startswith("53"): return 503
    if code.startswith("54"): return 413
    return 400


def call(fn, body):
    if fn not in sig:
        return 404, {"message": f"function {fn} not found", "code": "PGRST202"}
    parts = []
    for pname, ptype in sig[fn]:
        if pname not in body:
            continue
        if ptype == "jsonb":
            expr = f"(:'j'::jsonb->'{pname}')"
            expr = f"(case when jsonb_typeof({expr}) = 'null' then null else {expr} end)"
        elif ptype.endswith("[]"):
            expr = f"(select array_agg(x) from jsonb_array_elements_text(:'j'::jsonb->'{pname}') x)"
        else:
            expr = f"(:'j'::jsonb->>'{pname}')::{ptype}"
        parts.append(f"{pname} => {expr}")
    sql = f"set role anon;\nselect coalesce(to_json(public.{fn}({', '.join(parts)}))::text, 'null');\n"
    r = psql(sql, json.dumps(body, ensure_ascii=False))
    if r.returncode != 0:
        m = re.search(r"ERROR:\s+([0-9A-Z]{5}):\s+(.*)", r.stderr)
        code, msg = (m.group(1), m.group(2).strip()) if m else ("XX000", r.stderr.strip())
        return pgrst_status(code), {"message": msg, "code": code}
    return 200, json.loads(r.stdout.strip().splitlines()[-1])


class H(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def log_message(self, *a):
        pass

    def do_POST(self):
        m = re.match(r"^/rest/v1/rpc/(\w+)$", self.path)
        if not m:
            self.send_error(404)
            return
        n = int(self.headers.get("Content-Length") or 0)
        body = json.loads(self.rfile.read(n) or b"{}")
        status, payload = call(m.group(1), body)
        data = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            html = open(os.path.join(ROOT, "index.html"), encoding="utf-8").read()
            html = html.replace("connect-src 'self' https://*.supabase.co", "connect-src 'self'")
            data = html.encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        if path == "/src/config.js":
            data = f"export const SUPABASE_URL = 'http://localhost:{PORT}';\nexport const SUPABASE_KEY = 'local';\n".encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/javascript")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        super().do_GET()


ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
