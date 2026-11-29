"""スマホ画面での通し操作テスト。
ローカル: python3 -m http.server 8123 を起動して python3 tests/e2e.py [出力先]
本番:    LIVE=1 BASE=https://.../ python tests/e2e.py [出力先]（作ったテスト大会は最後に削除）
"""
import sys, os, re, json, time, urllib.request
import numpy as np
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE", "http://localhost:8123/")
LIVE = os.environ.get("LIVE") == "1"
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots"
TNAME = f"自動テスト {time.strftime('%m%d-%H%M%S')}" if LIVE else "テスト月例大会"
ADMIN = "secret-pass-2026"
os.makedirs(OUT, exist_ok=True)
errors = []
created = {}


def rpc(fn, args):
    if os.environ.get("RPC_URL"):
        url, key = os.environ["RPC_URL"], "local"
    else:
        cfg = open(os.path.join(os.path.dirname(__file__), "..", "src", "config.js"), encoding="utf-8").read()
        url = re.search(r"SUPABASE_URL = '([^']*)'", cfg).group(1)
        key = re.search(r"SUPABASE_KEY = '([^']*)'", cfg).group(1)
    req = urllib.request.Request(f"{url}/rest/v1/rpc/{fn}", data=json.dumps(args).encode(),
                                 headers={"apikey": key, "Content-Type": "application/json"}, method="POST")
    return json.loads(urllib.request.urlopen(req, timeout=20).read() or "null")


def shot(page, name, no_scroll=False):
    sw = page.evaluate("document.documentElement.scrollWidth")
    vw = page.evaluate("window.innerWidth")
    if sw > vw + 1:
        errors.append(f"{name}: 横にはみ出し {sw} > {vw}")
    if no_scroll:
        sh = page.evaluate("document.documentElement.scrollHeight")
        vh = page.evaluate("window.innerHeight")
        if sh > vh + 1:
            errors.append(f"{name}: 縦スクロールが発生 {sh} > {vh}")
    page.screenshot(path=f"{OUT}/{name}.png")


def keys(page, s):
    for ch in s:
        if ch == "-":
            page.locator(".keypad .key.minus-key").click()
        else:
            page.locator(".keypad .key", has_text=re.compile(f"^{ch}$")).first.click()


def go_key(page):
    page.locator(".keypad .key.go").click()


def enter_game(page, table, names, hundreds, check=None):
    """卓→4人→点数（3人分。4人目は自動）"""
    page.locator(".cell.table", has_text=table).first.click()
    for n in names:
        page.locator(".grid .cell", has_text=re.compile(f"^{re.escape(n)}$")).first.click()
    page.wait_for_selector(".srow")
    for v in hundreds:
        keys(page, v)
        go_key(page)
    if check:
        check()
    page.get_by_role("button", name="この内容で登録する").click()
    page.wait_for_selector(".done-box")


try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

        def new_ctx():
            c = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale="ja-JP")
            c.route(re.compile(r"fonts\.(googleapis|gstatic)\.com"), lambda r: r.abort())
            return c

        ctx = new_ctx()
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and not re.search(r"fonts|ERR_FAILED|ERR_INTERNET_DISCONNECTED|status of 40[0-9]", m.text) else None)

        page.goto(BASE)
        page.evaluate("localStorage.clear()")
        page.reload()
        shot(page, "01_home")

        # ---- 大会作成 ----
        page.get_by_role("link", name="大会を作成する").click()
        page.get_by_placeholder("例：第5回 月例麻雀大会").fill(TNAME)
        page.get_by_placeholder("8文字以上").fill(ADMIN)
        # よく使うルール：初期は 5-10 が選択中。10-30 を押すと選択が移る
        expect(page.locator(".preset", has_text="5-10")).to_have_attribute("aria-pressed", "true")
        page.locator(".preset", has_text="10-30").click()
        expect(page.locator(".preset", has_text="10-30")).to_have_attribute("aria-pressed", "true")
        expect(page.locator(".preset", has_text="5-10")).to_have_attribute("aria-pressed", "false")
        expect(page.locator(".uma-grid input").first).to_have_value("30")
        # 手でウマを変えると、どれにも当てはまらなくなる
        page.locator(".uma-grid input").first.fill("31")
        expect(page.locator(".preset[aria-pressed=true]")).to_have_count(0)
        page.locator(".preset", has_text="10-30").click()
        shot(page, "02_create")
        page.get_by_role("button", name="大会を作成する").click()
        page.wait_for_selector("text=大会を作成しました", timeout=15000)

        names = [f"参加者{i:02d}" for i in range(1, 37)] + ["山田太郎", "佐藤花子", "スズキ", "高橋"]
        page.locator("textarea").fill("\n".join(names))
        page.get_by_role("button", name="まとめて登録").click()
        page.wait_for_selector("text=40名を登録しました", timeout=20000)
        invite = page.locator(".invite-url").inner_text()
        assert "#/t/" in invite and "?k=" in invite, invite
        created["tid"] = invite.split("#/t/")[1].split("?")[0]
        shot(page, "03_setup")

        # QRコードが招待URLとして読めること
        import cv2
        page.evaluate("document.querySelectorAll('.toast').forEach((t) => t.remove())")  # 通知がQRに重ならないように
        png = page.locator(".qr").first.screenshot()
        img = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_GRAYSCALE)
        got, _, _ = cv2.QRCodeDetector().detectAndDecode(img)
        assert got == invite, f"QR decode mismatch: {got!r} != {invite!r}"

        page.get_by_role("link", name="はじめる").click()

        # ---- 対局入力（主催者端末） ----
        page.wait_for_selector(".cell.table")
        expect(page.locator(".round-pick")).to_contain_text("第1回戦")
        shot(page, "04_step_table", no_scroll=True)
        page.locator(".cell.table", has_text="A卓").click()
        page.wait_for_selector(".slots")
        shot(page, "05_step_players", no_scroll=True)
        for n in ["山田太郎", "佐藤花子", "スズキ"]:
            page.locator(".grid .cell", has_text=re.compile(f"^{n}$")).click()
        shot(page, "06_step_players_3", no_scroll=True)
        page.locator(".grid .cell", has_text=re.compile("^高橋$")).click()
        page.wait_for_selector(".srow")
        shot(page, "07_step_scores_empty", no_scroll=True)
        keys(page, "420"); go_key(page)
        keys(page, "310"); go_key(page)
        keys(page, "180")
        expect(page.locator(".srow").nth(3)).to_contain_text("9,000")
        expect(page.locator(".srow").nth(3)).to_contain_text("自動計算")
        shot(page, "08_step_scores_auto", no_scroll=True)
        # Safariでツールバーが出ている高さ（約650px）でも行とキーが重ならない
        page.set_viewport_size({"width": 390, "height": 650})
        page.wait_for_timeout(200)
        overlap = page.evaluate("""() => {
          const rows = [...document.querySelectorAll('.srow')].map(e => e.getBoundingClientRect());
          const pad = document.querySelector('.keypad').getBoundingClientRect();
          const tab = document.querySelector('.tabbar').getBoundingClientRect();
          return rows.some(r => r.bottom > pad.top + 1) || pad.bottom > tab.top + 1;
        }""")
        if overlap:
            errors.append("低い画面で点数の行・テンキー・タブが重なっている")
        shot(page, "08b_short_screen", no_scroll=True)
        page.set_viewport_size({"width": 390, "height": 844})
        go_key(page)  # 確認へ
        expect(page.locator(".srow").nth(0)).to_contain_text("+62.0pt")
        shot(page, "09_step_confirm", no_scroll=True)
        page.get_by_role("button", name="この内容で登録する").click()
        page.wait_for_selector(".done-box")
        page.wait_for_timeout(400)
        shot(page, "10_done", no_scroll=True)

        # 登録直後の取り消し → 点数画面に戻り、値はそのまま → もう一度登録
        expect(page.locator(".undo-btn")).to_contain_text("あと4:")
        page.locator(".undo-btn").click()
        page.locator(".sheet").get_by_role("button", name="取り消す").click()
        page.wait_for_selector(".srow")
        expect(page.locator(".srow").nth(0)).to_contain_text("42,0")
        shot(page, "10a_after_undo", no_scroll=True)
        page.get_by_role("button", name="この内容で登録する").click()
        page.wait_for_selector(".done-box")
        page.get_by_role("button", name="次の卓を入力する").click()

        # A卓は入力済み、4人は候補から消える
        expect(page.locator(".cell.table", has_text="A卓")).to_contain_text("入力済み")
        page.locator(".cell.table", has_text="B卓").click()
        expect(page.locator(".grid .cell", has_text=re.compile("^山田太郎$"))).to_have_count(0)
        page.locator(".steps button").first.click()  # 戻る

        # 圏外で入力（4人目が自動でマイナス）→ 端末に保存 → 電波が戻ったら自動送信
        ctx.set_offline(True)
        enter_game(page, "B卓", ["参加者05", "参加者06", "参加者07", "参加者08"], ["612", "305", "101"],
                   check=lambda: expect(page.locator(".srow").nth(3)).to_contain_text("−1,800"))
        expect(page.locator(".done-box")).to_contain_text("この端末に保存しました")
        expect(page.locator(".appbar .pending")).to_contain_text("未送信 1件")
        shot(page, "10b_offline_saved", no_scroll=True)
        page.get_by_role("button", name="次の卓を入力する").click()
        expect(page.locator(".notice.wait")).to_contain_text("B卓")
        expect(page.locator(".cell.table", has_text="B卓")).to_contain_text("入力済み")
        shot(page, "10c_offline_pending", no_scroll=True)
        ctx.set_offline(False)
        page.wait_for_selector(".appbar .pending", state="detached", timeout=20000)
        expect(page.locator(".notice.ok", has_text="B卓")).to_be_visible()
        expect(page.locator(".cell.table", has_text="B卓")).to_contain_text("入力済み")
        shot(page, "10d_back_online", no_scroll=True)

        # 4人目を手で直して合計が合わない → 登録できない → 直して登録（同点3人）
        page.locator(".cell.table", has_text="C卓").click()
        for n in ["参加者01", "参加者02", "参加者03", "参加者04"]:
            page.locator(".grid .cell", has_text=re.compile(f"^{n}$")).click()
        page.wait_for_selector(".srow")
        for v in ["300", "300", "300"]:
            keys(page, v); go_key(page)
        page.locator(".srow").nth(3).click()
        page.get_by_role("button", name="クリア").click()
        keys(page, "50"); go_key(page)
        expect(page.locator(".sum-warn")).to_be_visible()
        expect(page.get_by_role("button", name="この内容で登録する")).to_be_disabled()
        shot(page, "11_sum_warn", no_scroll=True)
        page.locator(".srow").nth(3).click()
        page.get_by_role("button", name="クリア").click()
        keys(page, "100"); go_key(page)
        page.get_by_role("button", name="この内容で登録する").click()
        page.wait_for_selector(".done-box")

        # ---- チップ ----
        page.get_by_role("link", name="チップ").click()
        page.wait_for_selector(".ctile")
        shot(page, "12_chips", no_scroll=True)
        expect(page.locator(".chip-pad .who")).to_contain_text("参加者01")
        page.locator(".ctile", has_text="山田太郎").click()
        keys(page, "5"); go_key(page)
        page.locator(".ctile", has_text="佐藤花子").click()
        keys(page, "-3"); go_key(page)
        expect(page.locator(".chip-sum")).to_contain_text("+2枚")
        shot(page, "13_chips_entered", no_scroll=True)
        page.get_by_role("button", name="2人分を登録").click()
        page.get_by_role("button", name="登録する", exact=True).click()
        page.wait_for_selector("text=2人分を登録しました")

        # ---- 順位表・履歴（主催者） ----
        page.get_by_role("link", name="順位").click()
        page.wait_for_selector(".rrow")
        first = page.locator(".rrow").first.inner_text()
        assert "参加者05" in first, first
        expect(page.locator(".rrow", has_text="山田太郎")).to_contain_text("+72.0")
        shot(page, "14_rank")
        page.get_by_role("link", name="履歴").click()
        page.wait_for_selector("article.game")
        assert page.locator("article.game").count() == 3
        shot(page, "15_history")
        page.locator("article.game", has_text="C卓").get_by_role("button", name="修正").click()
        page.wait_for_selector(".srow")
        page.locator(".srow").nth(0).click()
        page.get_by_role("button", name="クリア").click()
        keys(page, "310"); go_key(page)
        page.locator(".srow").nth(3).click()
        page.get_by_role("button", name="クリア").click()
        keys(page, "90"); go_key(page)
        shot(page, "16_edit", no_scroll=True)
        page.get_by_role("button", name="修正を保存する").click()
        page.wait_for_selector("text=修正を保存しました")
        expect(page.locator("article.game", has_text="C卓")).to_contain_text("修正済")
        page.get_by_role("link", name="管理").click()
        page.wait_for_selector(".qr")
        shot(page, "17_admin")

        # ---- 参加者として別の端末で開く ----
        ctx2 = new_ctx()
        p2 = ctx2.new_page()
        p2.on("pageerror", lambda e: errors.append("p2: " + str(e)))
        if not LIVE:
            ls = ctx.storage_state()["origins"][0]["localStorage"]
            demo = next(i["value"] for i in ls if i["name"] == "mj-demo-db-v1")
            p2.goto(BASE)
            p2.evaluate("v => localStorage.setItem('mj-demo-db-v1', v)", demo)
        p2.goto(invite)
        p2.wait_for_selector(".cell.table")
        assert p2.locator(".tabbar a").count() == 2, "participant should have 2 tabs"
        expect(p2.locator(".round-pick")).to_contain_text("第1回戦")
        shot(p2, "18_participant_input", no_scroll=True)

        # 圏外でページを読み込み直しても開ける → 入力は送信待ち → 電波が戻ると送信
        p2.evaluate("navigator.serviceWorker.ready.then(() => true)")
        p2.wait_for_timeout(500)
        ctx2.set_offline(True)
        p2.reload()
        p2.wait_for_selector(".cell.table", timeout=15000)
        enter_game(p2, "D卓", ["参加者13", "参加者14", "参加者15", "参加者16"], ["300", "250", "250"])
        expect(p2.locator(".done-box")).to_contain_text("この端末に保存しました")
        shot(p2, "18b_offline_reload_entry", no_scroll=True)
        ctx2.set_offline(False)
        p2.wait_for_selector(".appbar .pending", state="detached", timeout=20000)
        expect(p2.locator(".done-box")).to_contain_text("登録しました")
        p2.get_by_role("button", name="次の卓を入力する").click()
        tid = created["tid"]
        for hidden in ["rank", "history", "menu"]:
            p2.goto(f"{BASE}#/t/{tid}/{hidden}")
            p2.wait_for_selector(".cell.table")
            assert p2.url.endswith("/input"), p2.url
        p2.get_by_role("link", name="チップ入力").click()
        p2.wait_for_selector(".ctile")
        expect(p2.locator(".ctile", has_text="山田太郎")).to_contain_text("済")
        expect(p2.locator(".ctile", has_text="山田太郎")).not_to_contain_text("5")
        shot(p2, "19_participant_chips", no_scroll=True)
        if LIVE:
            code = invite.split("?k=")[1]
            st = rpc("get_state", {"p_tid": tid, "p_code": code})
            assert st["role"] == "player"
            assert all("score" not in r for g in st["games"] for r in g["results"]), "scores leaked"
            assert all("count" not in c for c in st["chips"]), "chip counts leaked"
        p2.get_by_role("button", name="主催者ログイン").click()
        p2.locator(".sheet input").fill(ADMIN)
        p2.locator(".sheet").get_by_role("button", name="ログイン").click()
        try:
            p2.wait_for_selector(".rrow", timeout=8000)
        except Exception:
            p2.screenshot(path=f"{OUT}/fail_login.png"); print("URL", p2.url); raise
        assert p2.locator(".tabbar a").count() == 5

        p3 = new_ctx().new_page()
        p3.goto(f"{BASE}#/t/{tid}?k=wrong")
        # お試しモードは端末ごとにデータが別なので「見つかりません」になる
        p3.wait_for_selector("text=合言葉が違います" if LIVE else "text=/合言葉が違います|大会が見つかりません/")
        b.close()
finally:
    if LIVE:
        tids = [t for t in os.environ.get("CLEANUP_TIDS", "").split(",") if t]
        if created.get("tid"):
            tids.append(created["tid"])
        for t in tids:
            try:
                rpc("admin_delete_tournament", {"p_tid": t, "p_pass": ADMIN})
                print("cleaned up", t)
            except Exception as e:
                print("cleanup failed", t, e)

if errors:
    print("ERRORS:")
    for e in errors:
        print(" ", e)
    sys.exit(1)
print("E2E passed; screenshots in", OUT)
