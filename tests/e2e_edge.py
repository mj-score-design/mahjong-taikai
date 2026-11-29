"""異常系・境界ケースの通しテスト（複数の端末を同時に使う）
本物のSQL関数につながるサーバー（tests/localstack.py か本番）に対して実行する。
  BASE=http://localhost:8124/ RPC_URL=http://localhost:8124 python3 tests/e2e_edge.py [出力先]
"""
import sys, os, re, json, time, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE", "http://localhost:8124/")
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/edge"
ADMIN = "edge-admin-pass"
ADMIN2 = "edge-admin-pass-2"
os.makedirs(OUT, exist_ok=True)
errors, created = [], []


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


def step(name):
    print("・", name, flush=True)


def keys(page, s):
    for ch in s:
        if ch == "-":
            page.locator(".keypad .key.minus-key").click()
        else:
            page.locator(".keypad .key", has_text=re.compile(f"^{ch}$")).first.click()


def go_key(page):
    page.locator(".keypad .key.go").click()


def pick_four(page, table, names):
    page.locator(".cell.table", has_text=table).first.click()
    for n in names:
        page.locator(".grid .cell", has_text=re.compile(f"^{re.escape(n)}$")).first.click()
    page.wait_for_selector(".srow")


def scores3(page, hundreds):
    for v in hundreds:
        keys(page, v)
        go_key(page)


def register(page):
    page.get_by_role("button", name="この内容で登録する").click()


def create_tournament(page, name, players):
    page.goto(BASE)
    page.evaluate("localStorage.clear()")
    page.goto(BASE + "#/new")
    page.get_by_placeholder("例：第5回 月例麻雀大会").fill(name)
    page.get_by_placeholder("8文字以上").fill(ADMIN)
    page.locator(".preset", has_text="10-30").click()
    page.get_by_role("button", name="大会を作成する").click()
    page.wait_for_selector("text=大会を作成しました", timeout=15000)
    if players:
        page.locator("textarea").fill("\n".join(players))
        page.get_by_role("button", name="まとめて登録").click()
        page.wait_for_selector(f"text={len(players)}名を登録しました", timeout=15000)
    invite = page.locator(".invite-url").inner_text()
    tid = invite.split("#/t/")[1].split("?")[0]
    code = invite.split("?k=")[1]
    created.append(tid)
    return invite, tid, code


def admin_state(tid, pw=ADMIN):
    return rpc("get_state", {"p_tid": tid, "p_code": pw})


try:
    with sync_playwright() as p:
        b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

        def device(label, w=390, h=844):
            c = b.new_context(viewport={"width": w, "height": h}, device_scale_factor=2, is_mobile=True, has_touch=True, locale="ja-JP")
            c.route(re.compile(r"fonts\.(googleapis|gstatic)\.com"), lambda r: r.abort())
            pg = c.new_page()
            pg.on("pageerror", lambda e: errors.append(f"{label}: {e}"))
            pg.on("console", lambda m: errors.append(f"{label}: {m.text}") if m.type == "error" and not re.search(r"fonts|ERR_FAILED|ERR_INTERNET_DISCONNECTED|status of 40[0-9]", m.text) else None)
            return c, pg

        players = [f"P{i}" for i in range(1, 10)]  # 9人 → 2卓
        A_ctx, A = device("主催者")
        invite, tid, code = create_tournament(A, "境界テスト", players)
        A.get_by_role("link", name="はじめる").click()
        B_ctx, B = device("参加者B")
        C_ctx, C = device("参加者C")
        for pg in (B, C):
            pg.goto(invite)
            pg.wait_for_selector(".cell.table")

        # ---- 1. 2台で同じ卓を同時に入力 → 後から登録した方は止まる ----
        step("2台で同じ卓を同時に入力")
        pick_four(B, "A卓", ["P1", "P2", "P3", "P4"])
        pick_four(C, "A卓", ["P1", "P2", "P3", "P4"])
        scores3(B, ["400", "300", "200"])
        scores3(C, ["400", "300", "200"])
        register(B)
        B.wait_for_selector(".done-box")
        register(C)
        C.wait_for_selector(".sheet")
        expect(C.locator(".sheet")).to_contain_text("すでに入力されています")
        C.screenshot(path=f"{OUT}/01_dup_blocked.png")
        C.locator(".sheet").get_by_role("button", name="入力をやめて戻る").click()
        C.wait_for_selector(".cell.table")
        expect(C.locator(".cell.table", has_text="A卓")).to_contain_text("入力済み")
        assert len(admin_state(tid)["games"]) == 1

        # ---- 2. 参加者が修正用URLを開く ----
        step("参加者が修正用URLを開く")
        gid = admin_state(tid)["games"][0]["id"]
        C.goto(f"{BASE}#/t/{tid}/input?edit={gid}")
        C.wait_for_selector("text=対局の修正は主催者だけができます")

        # ---- 3. 画面を移った後のバナーから取り消し ----
        step("バナーから取り消し")
        B.get_by_role("button", name="次の卓を入力する").click()
        expect(B.locator(".notice.ok")).to_contain_text("A卓")
        C.goto(f"{BASE}#/t/{tid}/input")
        C.wait_for_selector(".cell.table")
        expect(C.locator(".notice.ok")).to_have_count(0)  # 他の端末には出ない
        B.locator(".notice.ok").get_by_role("button", name=re.compile("取り消す")).click()
        B.locator(".sheet").get_by_role("button", name="取り消す").click()
        expect(B.locator(".cell.table", has_text="A卓")).not_to_contain_text("入力済み")
        assert len(admin_state(tid)["games"]) == 0

        # ---- 4. サーバーに届いたが返事が途切れた入力を取り消す ----
        step("返事が途切れた入力の取り消し")
        def lost_response(route):
            route.fetch()      # サーバーには届く
            route.abort()      # 端末には返事が届かない
        B_ctx.route("**/rest/v1/rpc/add_game", lost_response)
        pick_four(B, "A卓", ["P1", "P2", "P3", "P4"])
        scores3(B, ["400", "300", "200"])
        register(B)
        B.wait_for_selector(".done-box")
        expect(B.locator(".done-box")).to_contain_text("この端末に保存しました")
        assert len(admin_state(tid)["games"]) == 1, "server should have received it"
        B_ctx.unroute("**/rest/v1/rpc/add_game")
        # 再送される前に取り消す（再送されても同じIDなので1件のまま）
        B.locator(".undo-btn").click()
        B.locator(".sheet").get_by_role("button", name="取り消す").click()
        B.wait_for_selector(".srow")
        for _ in range(40):
            if len(admin_state(tid)["games"]) == 0:
                break
            time.sleep(0.5)
        assert len(admin_state(tid)["games"]) == 0, "lost-response game was not undone on the server"
        # 直して登録
        register(B)
        B.wait_for_selector(".done-box")
        expect(B.locator(".done-box")).to_contain_text("登録しました")
        assert len(admin_state(tid)["games"]) == 1

        # ---- 5. 取り消しの期限（5分）を過ぎたらボタンが消える ----
        step("取り消し期限切れ")
        B.evaluate("""() => { const k='mj-recent-v1'; const l=JSON.parse(localStorage.getItem(k)); for (const x of l) x.sentAt -= 6*60*1000; localStorage.setItem(k, JSON.stringify(l));
            for (const el of document.querySelectorAll('.remain[data-sent]')) el.dataset.sent = String(Number(el.dataset.sent) - 6*60*1000); }""")
        expect(B.locator(".undo-btn")).to_have_count(0, timeout=3000)  # 1秒ごとの確認で消える
        B.get_by_role("button", name="次の卓を入力する").click()
        expect(B.locator(".notice.ok")).to_have_count(0)

        # ---- 6. 回戦の自動切り替え（9人＝2卓） ----
        step("回戦の自動切り替え")
        expect(B.locator(".round-pick")).to_contain_text("第1回戦")
        pick_four(B, "B卓", ["P5", "P6", "P7", "P8"])
        scores3(B, ["350", "250", "250"])
        register(B)
        B.wait_for_selector(".done-box")
        expect(B.locator(".done-box h2")).to_have_text("登録しました")
        B.get_by_role("button", name="次の卓を入力する").click()
        expect(B.locator(".round-pick")).to_contain_text("第2回戦")
        expect(B.locator(".round-pick")).to_contain_text("0 / 2卓")

        # ---- 7. 順位表の数字が正しいか（別に計算した値と比べる） ----
        step("順位表の数字の検算")
        # 第1回戦A卓: 40000/30000/20000/10000 → 10+30+20=+60 / 0+10=+10 / -10-10=-20 / -20-30=-50
        # 第1回戦B卓: 35000/25000/25000/15000 → 5+30+20=+55 / 2,3位同点 (10-10)/2=0 → -5,-5 / -15-30=-45
        expect_pt = {"P1": 60.0, "P2": 10.0, "P3": -20.0, "P4": -50.0, "P5": 55.0, "P6": -5.0, "P7": -5.0, "P8": -45.0, "P9": 0.0}
        A.goto(f"{BASE}#/t/{tid}/rank")
        A.wait_for_selector(".rrow")
        bad = []
        for _ in range(12):  # 自動更新（6秒ごと）を待つ
            bad = []
            for row in A.locator(".rrow").all():
                name = row.locator(".nm").inner_text()
                tt = row.locator(".tt").inner_text().replace("+", "")
                if abs(float(tt) - expect_pt[name]) > 1e-9:
                    bad.append(f"順位表 {name}: {tt} != {expect_pt[name]}")
            if not bad:
                break
            A.wait_for_timeout(1000)
        errors.extend(bad)
        ranks = [r.locator(".rk").inner_text() for r in A.locator(".rrow").all()]
        assert ranks[:3] == ["1", "2", "3"], ranks
        # P6・P7は同点で同順位
        r6 = A.locator(".rrow", has=A.locator(".nm", has_text=re.compile("^P6$"))).locator(".rk").inner_text()
        r7 = A.locator(".rrow", has=A.locator(".nm", has_text=re.compile("^P7$"))).locator(".rk").inner_text()
        assert r6 == r7, (r6, r7)
        A.screenshot(path=f"{OUT}/02_rank.png")

        # ---- 8. チップ：参加者の登録 → 他の参加者は直せない → 主催者が消す ----
        step("チップの権限")
        C.goto(f"{BASE}#/t/{tid}/chips")
        C.wait_for_selector(".ctile")
        C.locator(".ctile", has_text="P1").click(); keys(C, "5"); go_key(C)
        C.locator(".ctile", has_text="P2").click(); keys(C, "-5"); go_key(C)
        C.get_by_role("button", name="2人分を登録").click()
        C.get_by_role("button", name="登録する", exact=True).click()
        C.wait_for_selector("text=2人分を登録しました")
        B.goto(f"{BASE}#/t/{tid}/chips")
        B.wait_for_selector(".ctile")
        expect(B.locator(".ctile", has_text="P1")).to_contain_text("済")
        B.locator(".ctile", has_text="P1").click()
        expect(B.locator(".toast")).to_contain_text("登録済み")
        A.goto(f"{BASE}#/t/{tid}/chips")
        A.wait_for_selector(".ctile")
        A.locator(".ctile", has_text="P1").click()
        A.get_by_role("button", name="登録を消す").click()
        A.locator(".sheet").get_by_role("button", name="消す").click()
        A.wait_for_selector("text=消しました")
        chips = {c["player_id"] for c in admin_state(tid)["chips"]}
        assert len(chips) == 1, chips
        B.wait_for_timeout(7000)  # 自動更新を待つ
        expect(B.locator(".ctile", has_text="P1")).not_to_contain_text("済")

        # ---- 9. 名簿の削除：対局がある人は消せない ----
        step("対局がある人の削除")
        A.goto(f"{BASE}#/t/{tid}/menu")
        A.wait_for_selector(".player-row")
        A.locator(".player-row", has_text="P1").get_by_role("button", name="削除").click()
        A.locator(".sheet").get_by_role("button", name="削除する").click()
        expect(A.locator(".toast.error")).to_contain_text("対局記録があるため")

        # ---- 10. 圏外中に合言葉が変わった → 入り直して再送 ----
        step("合言葉の変更と再送")
        B.goto(f"{BASE}#/t/{tid}/input")
        B.wait_for_selector(".cell.table")
        B_ctx.set_offline(True)
        pick_four(B, "A卓", ["P1", "P2", "P3", "P4"])
        scores3(B, ["300", "300", "200"])
        register(B)
        B.wait_for_selector(".done-box")
        expect(B.locator(".done-box")).to_contain_text("この端末に保存しました")
        A.get_by_role("button", name=re.compile("大会設定")).click()
        A.get_by_placeholder("変更しない場合は空欄").first.fill("newcode")
        A.locator(".sheet").get_by_role("button", name="保存する").click()
        A.locator(".sheet").get_by_role("button", name="変更する").click()
        A.wait_for_selector("text=大会設定を保存しました")
        B_ctx.set_offline(False)
        B.wait_for_selector("text=合言葉が変更されました", timeout=20000)
        B.screenshot(path=f"{OUT}/03_code_changed.png")
        B.locator("input").first.fill("newcode")
        B.get_by_role("button", name="参加する").click()
        B.wait_for_selector(".cell.table")
        # 送れなかった入力は「送信できませんでした」→ 再送で送れる
        if B.locator(".notice.ng").count():
            B.locator(".notice.ng").get_by_role("button", name="再送").click()
        B.wait_for_selector(".appbar .pending", state="detached", timeout=20000)
        games = admin_state(tid)["games"]
        assert len(games) == 3 and games[-1]["round_label"] == "第2回戦", [g["round_label"] for g in games]
        # 古い合言葉のURLはもう使えない
        D_ctx, D = device("古いURL")
        D.goto(invite)
        D.wait_for_selector("text=合言葉が違います")

        # ---- 11. 主催者パスフレーズが別の端末で変更された ----
        step("主催者パスフレーズの変更")
        A2_ctx, A2 = device("主催者2台目")
        A2.goto(f"{BASE}#/t/{tid}?k=newcode")
        A2.wait_for_selector(".cell.table")
        A2.get_by_role("button", name="主催者ログイン").click()
        A2.locator(".sheet input").fill(ADMIN)
        A2.locator(".sheet").get_by_role("button", name="ログイン").click()
        A2.wait_for_selector(".rrow")
        A.get_by_role("button", name=re.compile("大会設定")).click()
        A.locator(".sheet input[type=password]").fill(ADMIN2)
        A.locator(".sheet").get_by_role("button", name="保存する").click()
        A.locator(".sheet").get_by_role("button", name="変更する").click()
        A.wait_for_selector("text=大会設定を保存しました")
        expect(A2.locator(".tabbar a")).to_have_count(2, timeout=20000)

        # ---- 12. 4人に満たない大会 ----
        step("参加者3人の大会")
        E_ctx, E = device("少人数")
        inv2, tid2, _ = create_tournament(E, "少人数大会", ["X1", "X2", "X3"])
        E.get_by_role("link", name="はじめる").click()
        E.locator(".cell.table", has_text="A卓").click()
        for n in ["X1", "X2", "X3"]:
            E.locator(".grid .cell", has_text=re.compile(f"^{n}$")).click()
        E.wait_for_timeout(500)
        expect(E.locator(".srow")).to_have_count(0)  # 4人そろうまで進まない
        E.get_by_role("button", name="＋ 名簿にない人").click()
        E.locator(".sheet input").fill("X4")
        E.locator(".sheet").get_by_role("button", name="追加して選ぶ").click()
        E.wait_for_selector(".srow")
        scores3(E, ["250", "250", "250"])
        register(E)
        E.wait_for_selector(".done-box")

        # ---- 13. 開いている間に大会が削除された ----
        step("大会の削除")
        A.goto(f"{BASE}#/t/{tid}/menu")
        A.wait_for_selector(".menu-list")
        rpc("admin_delete_tournament", {"p_tid": tid, "p_pass": ADMIN2})
        created.remove(tid)
        B.wait_for_selector("text=この大会は削除されました", timeout=20000)
        expect(B.get_by_role("link", name="トップへ")).to_be_visible()
        B.screenshot(path=f"{OUT}/04_deleted.png")
        b.close()
finally:
    for t in created:
        for pw in (ADMIN, ADMIN2):
            try:
                rpc("admin_delete_tournament", {"p_tid": t, "p_pass": pw})
                print("cleaned up", t)
                break
            except Exception:
                pass

if errors:
    print("ERRORS:")
    for e in errors:
        print(" ", e)
    sys.exit(1)
print("EDGE passed")
