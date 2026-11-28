"""お試しモードでの通し操作テスト（スマホ画面サイズ）。
使い方: python3 -m http.server 8123 を起動した状態で python3 tests/e2e.py [出力先ディレクトリ]
"""
import sys, os, re, json, time, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE", "http://localhost:8123/")
LIVE = os.environ.get("LIVE") == "1"   # 本番（Supabase）に対して実行するとき
TNAME = f"自動テスト {time.strftime('%m%d-%H%M%S')}" if LIVE else "テスト月例大会"
ADMIN = "secret-pass-2026"
created = {}

def rpc(fn, args):
    cfg = open(os.path.join(os.path.dirname(__file__), "..", "src", "config.js"), encoding="utf-8").read()
    url = re.search(r"SUPABASE_URL = '([^']*)'", cfg).group(1)
    key = re.search(r"SUPABASE_KEY = '([^']*)'", cfg).group(1)
    req = urllib.request.Request(f"{url}/rest/v1/rpc/{fn}", data=json.dumps(args).encode(),
                                 headers={"apikey": key, "Content-Type": "application/json"}, method="POST")
    return urllib.request.urlopen(req, timeout=20).read()
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/shots"
os.makedirs(OUT, exist_ok=True)
errors = []

def shot(page, name):
    sw = page.evaluate("document.documentElement.scrollWidth")
    vw = page.evaluate("window.innerWidth")
    if sw > vw + 1:
        errors.append(f"{name}: horizontal overflow {sw} > {vw}")
    page.screenshot(path=f"{OUT}/{name}.png", full_page=False)

def keypad(page, s):
    for ch in s:
        label = {"-": "プラスとマイナスを切り替え"}.get(ch)
        if label:
            page.get_by_role("button", name=label).click()
        else:
            page.locator(".keypad .key", has_text=re.compile(f"^{ch}$")).first.click()

def enter_game(page, names, scores, use_rest=True):
    page.locator(".seat .who").first.click()
    for n in names:
        sheet = page.locator(".sheet")
        sheet.locator("input[type=search]").fill(n)
        sheet.locator(".picker-list button:not(.taken)").first.click()
        page.wait_for_timeout(120)
    page.locator(".seat .score").first.click()
    for i, sc in enumerate(scores):
        if i == 3 and use_rest:
            page.get_by_role("button", name="残りの点数を自動で入れる").click()
            break
        neg = sc < 0
        if neg:
            keypad(page, "-")
        digits = str(abs(sc))
        if digits.endswith("00"):
            keypad(page, digits[:-2])
            page.locator(".keypad .key", has_text=re.compile("^00$")).click()
        else:
            keypad(page, digits)
        page.get_by_role("button", name="次の人へ").click()

try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])
        ctx = b.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=2, is_mobile=True, has_touch=True, locale="ja-JP")
        ctx.route(re.compile(r"fonts\.(googleapis|gstatic)\.com"), lambda r: r.abort())
        page = ctx.new_page()
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" and "fonts" not in m.text and "ERR_FAILED" not in m.text else None)

        page.goto(BASE)
        page.evaluate("localStorage.clear()")
        page.reload()
        shot(page, "01_home")

        # 大会作成
        page.get_by_role("link", name="大会を作成する").click()
        page.get_by_placeholder("例：第5回 月例麻雀大会").fill(TNAME)
        page.get_by_placeholder("8文字以上").fill(ADMIN)
        shot(page, "02_create")
        page.get_by_role("button", name="大会を作成する").click()
        try:
            page.wait_for_selector("text=大会を作成しました", timeout=8000)
        except Exception:
            page.screenshot(path=f"{OUT}/fail_create.png"); print("URL", page.url); raise

        # 40名一括登録
        names = [f"参加者{i:02d}" for i in range(1, 37)] + ["山田太郎", "佐藤花子", "スズキ", "高橋"]
        page.locator("textarea").fill("\n".join(names))
        page.get_by_role("button", name="まとめて登録").click()
        page.wait_for_selector("text=40名を登録しました", timeout=20000)
        shot(page, "03_setup")
        invite = page.locator(".invite-url").inner_text()
        assert "#/t/" in invite and "?k=" in invite, invite
        created["tid"] = invite.split("#/t/")[1].split("?")[0]
        page.get_by_role("link", name="順位表へ進む").click()

        # 対局入力
        page.get_by_role("link", name="入力").click()
        page.wait_for_selector(".keypad")
        shot(page, "04_input_empty")
        enter_game(page, ["山田太郎", "佐藤花子", "すずき", "高橋"], [42000, 31000, 18000, 9000])
        expect(page.locator(".sumbar")).to_contain_text("合計OK")
        shot(page, "05_input_filled")
        page.get_by_role("button", name="この結果を登録する").click()
        page.wait_for_selector("text=登録しました（")

        # 未入力者フィルタ：同じ回戦では入力済みの人が出ない
        page.locator(".seat .who").first.click()
        page.locator(".sheet input[type=search]").fill("山田")
        expect(page.locator(".sheet .picker-list")).to_contain_text("未入力者はいません" if False else "該当する名前がありません")
        shot(page, "06_picker")
        page.keyboard.press("Escape")

        # 合計不一致は登録不可
        enter_game(page, ["参加者01", "参加者02", "参加者03", "参加者04"], [30000, 30000, 30000, 9000], use_rest=False)
        expect(page.locator(".sumbar")).to_contain_text("足りない")
        expect(page.get_by_role("button", name="この結果を登録する")).to_be_disabled()
        shot(page, "07_input_mismatch")
        # 4人目を残りで補正 → 同点(30000×3)
        page.locator(".seat .score").nth(3).click()
        page.get_by_role("button", name="残りの点数を自動で入れる").click()
        expect(page.locator(".sumbar")).to_contain_text("合計OK")
        page.locator(".scroll-chips").nth(1).get_by_role("button", name="B卓").click()
        page.get_by_role("button", name="この結果を登録する").click()
        page.wait_for_selector("text=登録しました（")

        # マイナス点を含む対局
        enter_game(page, ["参加者05", "参加者06", "参加者07", "参加者08"], [61200, 30500, 10100, -1800])
        page.get_by_role("button", name="この結果を登録する").click()
        page.wait_for_selector("text=登録しました（")

        # チップ一括入力
        page.get_by_role("link", name="チップ").click()
        page.wait_for_selector(".chip-row")
        page.locator(".chip-head input[type=search]").fill("山田")
        page.locator(".chip-row input").first.fill("5")
        page.locator(".chip-head input[type=search]").fill("佐藤")
        page.locator(".chip-row .neg").first.click()
        page.locator(".chip-row input").first.fill("3")
        page.locator(".chip-head input[type=search]").fill("")
        expect(page.locator(".chip-total")).to_contain_text("+2枚")
        shot(page, "08_chips")
        page.get_by_role("button", name="2名分を登録する").click()
        page.get_by_role("button", name="登録する", exact=True).click()
        page.wait_for_selector("text=2名分を登録しました")
        # 登録済みはロック
        page.locator(".chip-head input[type=search]").fill("山田")
        expect(page.locator(".chip-row .locked")).to_have_count(0)  # 作成者=主催者なので編集可
        page.locator(".chip-head input[type=search]").fill("")

        # 順位表
        page.get_by_role("link", name="順位").click()
        page.wait_for_selector("table.rank")
        first = page.locator("table.rank tbody tr").first.inner_text()
        assert "参加者05" in first, first
        shot(page, "09_rank")
        page.locator("table.rank tbody tr", has_text="山田太郎").click()
        page.get_by_role("button", name="これは自分です").click()
        page.keyboard.press("Escape")
        expect(page.locator(".me-card")).to_contain_text("山田太郎")
        # 山田: 62pt + 5枚×2 = 72
        expect(page.locator(".me-card")).to_contain_text("+72.0")
        shot(page, "10_rank_me")
        page.get_by_role("button", name="平均着").click()
        page.evaluate("window.scrollTo(0, 700)"); page.wait_for_timeout(200)
        shot(page, "11_rank_scrolled")

        # 履歴
        page.get_by_role("link", name="履歴").click()
        page.wait_for_selector("article.game")
        assert page.locator("article.game").count() == 3
        page.locator(".tags").get_by_role("button", name="B卓").click()
        assert page.locator("article.game").count() == 1
        shot(page, "12_history")

        # 主催者：修正
        page.locator("article.game").first.get_by_role("button", name="修正").click()
        page.wait_for_selector("text=対局の修正")
        page.locator(".seat .score").nth(0).click()
        page.get_by_role("button", name="この人の素点を消す").click()
        keypad(page, "31")
        page.locator(".keypad .key", has_text=re.compile("^00$")).click()
        page.locator(".seat .score").nth(3).click()
        page.get_by_role("button", name="この人の素点を消す").click()
        page.get_by_role("button", name="残りの点数を自動で入れる").click()
        shot(page, "13_edit")
        page.get_by_role("button", name="修正を保存する").click()
        page.wait_for_selector("text=修正を保存しました")
        expect(page.locator("article.game", has_text="B卓")).to_contain_text("修正済")

        # 参加者として別端末で開く（主催者権限なし）
        ctx2 = b.new_context(viewport={"width": 375, "height": 740}, device_scale_factor=2, is_mobile=True, has_touch=True)
        ctx2.route(re.compile(r"fonts\.(googleapis|gstatic)\.com"), lambda r: r.abort())
        # お試しモードは端末内保存のため、同じストレージを引き継いでから招待URLを開く
        p2 = ctx2.new_page()
        p2.on("pageerror", lambda e: errors.append("p2: " + str(e)))
        if not LIVE:
            state = ctx.storage_state()
            ls = [o for o in state["origins"]][0]["localStorage"]
            demo = next(i["value"] for i in ls if i["name"] == "mj-demo-db-v1")
            p2.goto(BASE)
            p2.evaluate("v => localStorage.setItem('mj-demo-db-v1', v)", demo)
        p2.goto(invite)
        p2.wait_for_selector("text=あなたの名前を選んでください")
        p2.locator("input[type=search]").fill("佐藤")
        shot(p2, "14_who")
        p2.locator(".picker-list button", has_text="佐藤花子").click()
        p2.wait_for_selector(".me-card")
        p2.get_by_role("link", name="履歴").click()
        assert p2.locator("article.game footer").count() == 0, "participant must not see edit buttons"
        p2.get_by_role("link", name="チップ").click()
        p2.locator(".chip-head input[type=search]").fill("佐藤")
        expect(p2.locator(".chip-row .locked")).to_have_count(1)
        shot(p2, "15_chips_participant")
        p2.get_by_role("link", name="メニュー").click()
        p2.wait_for_selector("text=主催者ログイン")
        shot(p2, "16_menu")

        # 合言葉が違うURL
        p2.goto(BASE + "#/t/" + invite.split("#/t/")[1].split("?")[0] + "?k=wrong")
        p2.wait_for_selector("text=合言葉が違います")
        shot(p2, "17_wrong_code")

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
