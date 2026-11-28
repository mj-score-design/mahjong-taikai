"""画面サイズ別の表示チェック（横はみ出し・重なり・画面外のボタン）
  BASE=http://localhost:8124/ RPC_URL=http://localhost:8124 python3 tests/viewports.py [出力先]
"""
import sys, os, re, json, urllib.request
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://localhost:8124/")
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/vp"
os.makedirs(OUT, exist_ok=True)
SIZES = [(320, 568), (360, 640), (375, 667), (390, 664), (414, 896), (430, 932), (768, 1024)]
problems = []


def rpc(fn, args):
    url = os.environ.get("RPC_URL", "http://localhost:8124")
    req = urllib.request.Request(f"{url}/rest/v1/rpc/{fn}", data=json.dumps(args).encode(),
                                 headers={"apikey": "local", "Content-Type": "application/json"}, method="POST")
    return json.loads(urllib.request.urlopen(req, timeout=20).read() or "null")


rules = {"startPoints": 25000, "returnPoints": 30000, "uma": [30, 10, -10, -30], "oka": True, "chipPt": 2}
tid = rpc("create_tournament", {"p_name": "画面サイズ確認用のとても長い大会名ですがはみ出しませんか", "p_held_on": "2026-12-01",
                                "p_rules": rules, "p_admin_pass": "vp-admin-pass", "p_code": "1234"})
names = [f"参加者{i:02d}" for i in range(1, 37)] + ["長谷川たかし", "佐々木ひろみ", "スズキ", "林"]
rpc("add_players", {"p_tid": tid, "p_code": "1234", "p_names": names})
st = rpc("get_state", {"p_tid": tid, "p_code": "1234"})
pid = {p["name"]: p["id"] for p in st["players"]}
rpc("add_game", {"p_tid": tid, "p_code": "1234", "p_round": "第1回戦", "p_table": "A卓",
                 "p_results": [{"player_id": pid[n], "score": s} for n, s in zip(names[:4], [42000, 31000, 18000, 9000])]})


def check_layout(page, label):
    r = page.evaluate("""() => {
      const out = [];
      const vw = innerWidth, vh = innerHeight;
      if (document.documentElement.scrollWidth > vw + 1) out.push('横にはみ出し ' + document.documentElement.scrollWidth);
      const tab = document.querySelector('.tabbar');
      const tabTop = tab ? tab.getBoundingClientRect().top : vh;
      const fit = document.querySelector('main.fit');
      if (fit) {
        // スクロールしない画面：押すもの（キー・大ボタン）がタブより上に収まっているか
        for (const el of document.querySelectorAll('.keypad .key, .btn.huge, .chip-sum .btn')) {
          const b = el.getBoundingClientRect();
          if (b.bottom > tabTop + 1) out.push('画面外/タブに重なる: ' + (el.getAttribute('aria-label') || el.textContent.trim()).slice(0, 12));
        }
        const rows = [...document.querySelectorAll('.srow')].map(e => e.getBoundingClientRect());
        const pad = document.querySelector('.keypad');
        if (pad && rows.length) {
          const p = pad.getBoundingClientRect();
          if (rows.some(r => r.bottom > p.top + 1)) out.push('点数の行とテンキーが重なる');
        }
        if (fit.scrollHeight > fit.clientHeight + 1) out.push('中身が縦にあふれ（スクロールが必要） ' + fit.scrollHeight + '>' + fit.clientHeight);
      }
      // 文字がボタンからはみ出していないか（…省略は可）
      for (const el of document.querySelectorAll('.btn, .chip, .key')) {
        if (el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).overflow !== 'hidden') out.push('文字がはみ出し: ' + el.textContent.trim().slice(0, 12));
      }
      // 押しにくい小さなボタン（高さ36px未満）
      for (const el of document.querySelectorAll('button, a.btn, .tabbar a')) {
        const b = el.getBoundingClientRect();
        if (b.width > 0 && b.height > 0 && b.height < 36 && !el.closest('.sheet')) out.push('小さすぎるボタン: ' + (el.getAttribute('aria-label') || el.textContent.trim()).slice(0, 12) + ' ' + Math.round(b.height) + 'px');
      }
      return out;
    }""")
    for x in sorted(set(r)):
        problems.append(f"{label}: {x}")


with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
    for w, h in SIZES:
        for role in ("player", "admin"):
            c = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2, is_mobile=w < 700, has_touch=True, locale="ja-JP")
            c.route(re.compile(r"fonts\.(googleapis|gstatic)\.com"), lambda r: r.abort())
            pg = c.new_page()
            pg.goto(BASE)
            sess = {tid: {"code": "1234", **({"adminPass": "vp-admin-pass"} if role == "admin" else {})}}
            pg.evaluate("s => localStorage.setItem('mj-sessions-v1', JSON.stringify(s))", sess)
            tag = f"{w}x{h}-{role}"
            # 入力：卓 → 4人 → 点数 → 確認
            pg.goto(f"{BASE}#/t/{tid}/input")
            pg.wait_for_selector(".cell.table")
            check_layout(pg, f"{tag} 卓")
            pg.screenshot(path=f"{OUT}/{tag}-1table.png")
            pg.locator(".cell.table", has_text="B卓").click()
            pg.wait_for_selector(".slots")
            check_layout(pg, f"{tag} 4人")
            pg.screenshot(path=f"{OUT}/{tag}-2players.png")
            for n in ["長谷川たかし", "佐々木ひろみ", "スズキ", "林"]:
                pg.locator(".grid .cell", has_text=re.compile(f"^{n}$")).click()
            pg.wait_for_selector(".srow")
            for v in ["423", "-12", "0"]:
                for ch in v:
                    if ch == "-":
                        pg.locator(".keypad .key.minus-key").click()
                    else:
                        pg.locator(".keypad .key", has_text=re.compile(f"^{ch}$")).first.click()
                pg.locator(".keypad .key.go").click()
            pg.locator(".srow").nth(2).click()
            check_layout(pg, f"{tag} 点数")
            pg.screenshot(path=f"{OUT}/{tag}-3scores.png")
            pg.locator(".keypad .key.go").click()
            check_layout(pg, f"{tag} 確認")
            # チップ
            pg.goto(f"{BASE}#/t/{tid}/chips")
            pg.wait_for_selector(".ctile")
            pg.locator(".ctile").nth(5).click()
            pg.locator(".keypad .key", has_text=re.compile("^3$")).click()
            check_layout(pg, f"{tag} チップ")
            pg.screenshot(path=f"{OUT}/{tag}-4chips.png")
            if role == "admin":
                for v in ("rank", "history", "menu"):
                    pg.goto(f"{BASE}#/t/{tid}/{v}")
                    pg.wait_for_timeout(600)
                    check_layout(pg, f"{tag} {v}")
                    pg.screenshot(path=f"{OUT}/{tag}-5{v}.png")
                pg.goto(f"{BASE}#/new")
                pg.wait_for_timeout(300)
                check_layout(pg, f"{tag} 作成")
            c.close()
    b.close()
rpc("admin_delete_tournament", {"p_tid": tid, "p_pass": "vp-admin-pass"})
print("\n".join(problems) if problems else "表示の問題なし")
