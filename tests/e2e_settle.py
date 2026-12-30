"""精算画面のテスト（お試しモード、または LIVE=1 で本番）。
python3 -m http.server 8123 を起動して python3 tests/e2e_settle.py [出力先]
"""
import sys, os, re, time, json, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE", "http://localhost:8123/")
LIVE = os.environ.get("LIVE") == "1"
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots-settle"
ADMIN = "settle-pass-2026"
os.makedirs(OUT, exist_ok=True)
errors = []


def rpc(fn, args):
    cfg = open(os.path.join(os.path.dirname(__file__), "..", "src", "config.js"), encoding="utf-8").read()
    url = re.search(r"SUPABASE_URL = '([^']*)'", cfg).group(1)
    key = re.search(r"SUPABASE_KEY = '([^']*)'", cfg).group(1)
    req = urllib.request.Request(f"{url}/rest/v1/rpc/{fn}", data=json.dumps(args).encode(),
                                 headers={"apikey": key, "Content-Type": "application/json"}, method="POST")
    return json.loads(urllib.request.urlopen(req, timeout=20).read() or "null")


def yen(s):
    s = s.replace(",", "").replace("円", "").replace("+", "").strip()
    return int(s)


def keys(page, s):
    for ch in s:
        if ch == "-":
            page.locator(".keypad .key.minus-key").click()
        else:
            page.locator(".keypad .key", has_text=re.compile(f"^{ch}$")).first.click()


def enter_game(page, table, names, hundreds):
    page.locator(".cell.table", has_text=table).first.click()
    for n in names:
        page.locator(".grid .cell", has_text=re.compile(f"^{re.escape(n)}$")).first.click()
    page.wait_for_selector(".srow")
    for v in hundreds:
        keys(page, v)
        page.locator(".keypad .key.go").click()
    page.get_by_role("button", name="この内容で登録する").click()
    page.wait_for_selector(".done-box")
    page.get_by_role("button", name="次の卓を入力する").click()
    page.wait_for_selector(".cell.table")


def rate_btn(page, label):
    return page.locator(".settle-rate").filter(has=page.locator("b", has_text=re.compile(f"^{label}$")))


def shot(page, name):
    sw = page.evaluate("document.documentElement.scrollWidth")
    vw = page.evaluate("window.innerWidth")
    if sw > vw + 1:
        errors.append(f"{name}: 横にはみ出し {sw} > {vw}")
    page.screenshot(path=f"{OUT}/{name}.png", full_page=True)


tid = None
try:
  with sync_playwright() as p:
      b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

      def new_ctx(w=390, hgt=844):
          c = b.new_context(viewport={"width": w, "height": hgt}, device_scale_factor=2, is_mobile=True, has_touch=True, locale="ja-JP")
          c.route(re.compile(r"fonts\.(googleapis|gstatic)\.com"), lambda r: r.abort())
          return c

      ctx = new_ctx()
      page = ctx.new_page()
      page.on("pageerror", lambda e: errors.append(str(e)))
      page.goto(BASE)
      page.evaluate("localStorage.clear()")
      page.reload()
      page.get_by_role("link", name="大会を作成する").click()
      page.get_by_placeholder("例：第5回 月例麻雀大会").fill("精算テスト大会" + (time.strftime(" %H%M%S") if LIVE else ""))
      page.get_by_placeholder("8文字以上").fill(ADMIN)
      page.get_by_role("button", name="大会を作成する").click()
      page.wait_for_selector("text=大会を作成しました", timeout=15000)
      names = ["田中", "佐藤", "鈴木", "高橋", "伊藤", "渡辺", "山本", "中村"]
      page.locator("textarea").fill("\n".join(names))
      page.get_by_role("button", name="まとめて登録").click()
      page.wait_for_selector("text=8名を登録しました", timeout=20000)
      invite = page.locator(".invite-url").inner_text()
      tid = invite.split("#/t/")[1].split("?")[0]
      page.get_by_role("link", name="はじめる").click()
      page.wait_for_selector(".cell.table")

      enter_game(page, "A卓", ["田中", "佐藤", "鈴木", "高橋"], ["452", "283", "170"])
      enter_game(page, "B卓", ["伊藤", "渡辺", "山本", "中村"], ["380", "310", "310"])
      enter_game(page, "A卓", ["渡辺", "田中", "伊藤", "佐藤"], ["521", "304", "210"])

      # チップ（合計0枚）
      page.goto(f"{BASE}#/t/{tid}/chips")
      page.wait_for_selector(".ctile")
      for n, v in [("田中", "6"), ("佐藤", "-2"), ("鈴木", "3"), ("高橋", "-4"), ("伊藤", "1"), ("渡辺", "-1"), ("山本", "0"), ("中村", "-3")]:
          page.locator(".ctile", has_text=re.compile(f"^{n}")).click()
          keys(page, v)
          page.locator(".keypad .key.go").click()
      page.get_by_role("button", name=re.compile("8人分を登録")).first.click()
      page.locator(".sheet").get_by_role("button", name="登録する").click()
      page.wait_for_timeout(1000)

      # 順位表 → 精算
      page.goto(f"{BASE}#/t/{tid}/rank")
      page.wait_for_selector(".rrow")
      expect(page.locator(".settle-go")).to_be_visible()
      shot(page, "01_rank")
      page.locator(".settle-go").click()
      page.wait_for_selector(".settle-rate")
      expect(page.locator(".settle-pick")).to_be_visible()
      expect(page.locator(".tabbar a[aria-current=page]")).to_contain_text("順位")
      shot(page, "02_settle_empty")
      rate_btn(page, "点5").click()
      expect(rate_btn(page, "点5")).to_have_attribute("aria-pressed", "true")
      page.locator("#venue-fee").fill("16000")
      expect(page.locator(".settle-feenote")).to_contain_text("16,000円 ÷ 8人 ＝ 1人 2,000円")

      def check(rate):
          rows = page.locator(".settle-list .strow")
          expect(rows).to_have_count(8)
          total_win = 0
          for i in range(8):
              r = rows.nth(i)
              pt = float(r.locator(".nm small > span").first.inner_text().replace("pt", "").replace("+", ""))
              win = yen(r.locator(".win").inner_text())
              net = yen(r.locator(".net b").inner_text())
              label = r.locator(".net small").inner_text().strip()
              if label == "支払い":
                  net = -net
              assert win == round(pt * rate), (pt, win)
              assert net == win - 2000, (win, net)
              total_win += win
          assert total_win == 0, total_win
          expect(page.locator(".settle-sum .num").first).to_have_text("0円")
      check(50)
      shot(page, "03_settle_rate5")
      rate_btn(page, "点10").click()
      check(100)
      rate_btn(page, "点3").click()
      check(30)
      rate_btn(page, "点1").click()
      check(10)
      rate_btn(page, "点5").click()
      # 端数のある場代
      page.locator("#venue-fee").fill("1000")
      expect(page.locator(".settle-feenote")).to_contain_text("1人 125円")
      page.locator("#venue-fee").fill("1001")
      expect(page.locator(".settle-feenote")).to_contain_text("1人 126円（端数で 7円 多く集まります）")
      page.locator("#venue-fee").fill("16000")
      # 再読み込みしても選択が残る
      page.reload()
      page.wait_for_selector(".settle-rate")
      expect(rate_btn(page, "点5")).to_have_attribute("aria-pressed", "true")
      expect(page.locator("#venue-fee")).to_have_value("16000")
      check(50)
      ctx.grant_permissions(["clipboard-read", "clipboard-write"], origin=BASE.rstrip("/"))
      page.get_by_role("button", name="精算一覧をコピー").click()
      expect(page.locator(".toast")).to_contain_text("コピーしました")
      copied = page.evaluate("navigator.clipboard.readText()")
      assert "点5" in copied and "1人 2,000円" in copied and len(copied.splitlines()) == 10, copied
      # iPhone SE 幅
      page.set_viewport_size({"width": 375, "height": 667})
      page.wait_for_timeout(200)
      shot(page, "04_settle_se")
      for el in page.locator(".strow .net b, .settle-sum b").all():
          if el.evaluate("e => e.scrollWidth > e.clientWidth + 1"):
              errors.append("精算の金額が欄からはみ出し: " + el.inner_text())

      # 参加者は精算画面に入れない
      if not LIVE:
          p2 = ctx.new_page()
          p2.goto(BASE)
          p2.evaluate("(tid) => { const s = JSON.parse(localStorage.getItem('mj-sessions-v1')||'{}'); s[tid] = { code: s[tid].code }; localStorage.setItem('mj-sessions-v1', JSON.stringify(s)); }", tid)
          p2.goto(f"{BASE}#/t/{tid}/settle")
          p2.wait_for_timeout(800)
          assert p2.locator(".settle-rate").count() == 0, "参加者に精算画面が見えている"
          assert "/input" in p2.url, p2.url
      b.close()

finally:
    if LIVE and tid:
        try:
            rpc("admin_delete_tournament", {"p_tid": tid, "p_pass": ADMIN})
        except Exception as e:
            errors.append(f"テスト大会の削除に失敗: {e}")

print("errors:", errors)
print("精算テスト", "OK" if not errors else "NG")
sys.exit(1 if errors else 0)
