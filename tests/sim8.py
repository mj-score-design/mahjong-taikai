"""8人大会の通しシミュレーション（主催者1台＋参加者8台、2卓×4回戦）
ハプニング込み：打ち間違い→取り消し、圏外、入力済みの卓を押す、トップ同点、箱下、主催者の修正。
最終順位は、アプリとは別にこのスクリプト内で計算した値と突き合わせる。
  BASE=http://localhost:8124/ RPC_URL=http://localhost:8124 python3 tests/sim8.py [出力先]
"""
import sys, os, re, json, time, urllib.request
from playwright.sync_api import sync_playwright, expect

BASE = os.environ.get("BASE", "http://localhost:8124/")
OUT = sys.argv[1] if len(sys.argv) > 1 else "/tmp/sim8"
ADMIN = "sim-organizer-pass"
os.makedirs(OUT, exist_ok=True)
errors, log, created = [], [], []
taps = {"n": 0}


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


def say(msg):
    t = time.strftime("%H:%M:%S")
    log.append(f"{t} {msg}")
    print("・", msg, flush=True)


# ---------------- 大会の設定と進行（主催者が外部で決めた卓組み） ----------------
NAMES = ["田中", "佐藤", "鈴木", "高橋", "伊藤", "渡辺", "山本", "中村"]
UMA = [10, 5, -5, -10]  # 5-10
RET, START, CHIP_PT = 30000, 25000, 2
# 回戦ごと：(卓, 着順どおりの4人, 素点)
ROUNDS = {
    1: [("A卓", ["田中", "佐藤", "鈴木", "高橋"], [45200, 28300, 17000, 9500]),
        ("B卓", ["伊藤", "渡辺", "山本", "中村"], [38000, 31000, 31000, 0])],          # 2着同点・0点
    2: [("A卓", ["渡辺", "田中", "伊藤", "佐藤"], [52100, 30400, 21000, -3500]),      # 箱下
        ("B卓", ["鈴木", "高橋", "山本", "中村"], [33000, 27000, 22000, 18000])],
    3: [("A卓", ["山本", "伊藤", "田中", "鈴木"], [40000, 25000, 20000, 15000]),
        ("B卓", ["中村", "佐藤", "渡辺", "高橋"], [36000, 29000, 21000, 14000])],     # 圏外で入力
    4: [("A卓", ["高橋", "山本", "田中", "渡辺"], [30000, 30000, 25000, 15000]),      # トップ同点
        ("B卓", ["中村", "鈴木", "伊藤", "佐藤"], [61000, 22000, 12000, 5000])],
}
CHIPS = {"田中": 6, "佐藤": -2, "鈴木": 3, "高橋": -4, "伊藤": 0, "渡辺": 1, "山本": -3, "中村": -1}
# 主催者があとで直す：4回戦B卓の2着と3着の点数（22000/12000 → 21000/13000）
FIX_R4B = [61000, 21000, 13000, 5000]


def expected_standings(rounds):
    """アプリを使わずに計算した最終成績"""
    tot = {n: 0.0 for n in NAMES}
    games = {n: 0 for n in NAMES}
    rsum = {n: 0.0 for n in NAMES}
    for tables in rounds.values():
        for _, ppl, sc in tables:
            order = sorted(range(4), key=lambda i: -sc[i])
            pos = 0
            while pos < 4:
                end = pos
                while end + 1 < 4 and sc[order[end + 1]] == sc[order[pos]]:
                    end += 1
                n = end - pos + 1
                share = sum(UMA[k] + (20 if k == 0 else 0) for k in range(pos, end + 1)) / n
                rank = (pos + 1 + end + 1) / 2
                for k in range(pos, end + 1):
                    i = order[k]
                    tot[ppl[i]] += (sc[i] - RET) / 1000 + share
                    games[ppl[i]] += 1
                    rsum[ppl[i]] += rank
                pos = end + 1
    out = {}
    for n in NAMES:
        out[n] = {"total": round(tot[n] + CHIPS[n] * CHIP_PT, 6), "game": round(tot[n], 6), "games": games[n], "avg": rsum[n] / games[n]}
    return out


# ---------------- 画面操作 ----------------
def tap(locator):
    locator.click()
    taps["n"] += 1


def keys(page, s):
    for ch in s:
        if ch == "-":
            tap(page.locator(".keypad .key.minus-key"))
        else:
            tap(page.locator(".keypad .key", has_text=re.compile(f"^{ch}$")).first)


def hundreds(v):
    """32,400 → '324'、-3,500 → '-35'、0 → '0'"""
    if v == 0:
        return "0"
    return ("-" if v < 0 else "") + str(abs(v) // 100)


def enter_table(page, table, ppl, scores, typo=None):
    """卓→4人（1着から）→3人分の点数→登録。typo=(何人目, 間違えた素点)"""
    tap(page.locator(".cell.table", has_text=table).first)
    for n in ppl:
        tap(page.locator(".grid .cell", has_text=re.compile(f"^{n}$")).first)
    page.wait_for_selector(".srow")
    for i in range(3):
        v = typo[1] if typo and typo[0] == i else scores[i]
        keys(page, hundreds(v))
        tap(page.locator(".keypad .key.go"))
    shown4 = page.locator(".srow").nth(3).locator(".sc").inner_text()
    tap(page.get_by_role("button", name="この内容で登録する"))
    page.wait_for_selector(".done-box")
    return shown4


with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/google-chrome", args=["--no-sandbox"])

    def phone(label):
        c = b.new_context(viewport={"width": 390, "height": 664}, device_scale_factor=2, is_mobile=True, has_touch=True, locale="ja-JP")
        c.route(re.compile(r"fonts\.(googleapis|gstatic)\.com"), lambda r: r.abort())
        pg = c.new_page()
        pg.on("pageerror", lambda e: errors.append(f"{label}: {e}"))
        pg.on("console", lambda m: errors.append(f"{label}: {m.text}") if m.type == "error" and not re.search(r"fonts|ERR_FAILED|ERR_INTERNET_DISCONNECTED|status of 40[0-9]", m.text) else None)
        return c, pg

    try:
        # ---- 開始前：主催者が大会を作る ----
        t0 = time.time()
        Octx, O = phone("主催者")
        O.goto(BASE)
        O.evaluate("localStorage.clear()")
        O.goto(BASE + "#/new")
        O.get_by_placeholder("例：第5回 月例麻雀大会").fill("12月 8人テスト大会")
        expect(O.locator(".preset", has_text="5-10")).to_have_attribute("aria-pressed", "true")
        O.get_by_placeholder("8文字以上").fill(ADMIN)
        O.get_by_role("button", name="大会を作成する").click()
        O.wait_for_selector("text=大会を作成しました", timeout=15000)
        O.locator("textarea").fill("\n".join(f"{i + 1}. {n}" for i, n in enumerate(NAMES)))  # 番号付きで貼り付け
        O.get_by_role("button", name="まとめて登録").click()
        O.wait_for_selector("text=8名を登録しました", timeout=15000)
        invite = O.locator(".invite-url").inner_text()
        tid = invite.split("#/t/")[1].split("?")[0]
        created.append(tid)
        O.screenshot(path=f"{OUT}/00_organizer_setup.png")
        say(f"主催者が大会を作成し、8名を登録（{time.time() - t0:.1f}秒）")
        st = rpc("get_state", {"p_tid": tid, "p_code": ADMIN})
        assert [x["name"] for x in st["players"]] == NAMES, [x["name"] for x in st["players"]]
        assert st["tournament"]["rules"]["uma"] == [10, 5, -5, -10]
        O.get_by_role("link", name="はじめる").click()

        # ---- 参加者8人がQR/URLから参加 ----
        phones = {}
        for n in NAMES:
            phones[n] = phone(n)
            phones[n][1].goto(invite)
        for n in NAMES:
            phones[n][1].wait_for_selector(".cell.table")
            assert phones[n][1].locator(".tabbar a").count() == 2
        say("参加者8人が招待URLから参加（全員、点数入力とチップの2画面のみ）")

        # ---- 各回戦：A卓とB卓の入力者が同時に入力 ----
        who_enters = {1: ("田中", "伊藤"), 2: ("佐藤", "山本"), 3: ("鈴木", "渡辺"), 4: ("高橋", "中村")}
        for r in range(1, 5):
            (ta, pa, sa), (tb, pb, sb) = ROUNDS[r]
            A = phones[who_enters[r][0]]
            Bp = phones[who_enters[r][1]]
            for _, pg in (A, Bp):
                pg.goto(f"{BASE}#/t/{tid}/input")
                pg.wait_for_selector(".cell.table")
                expect(pg.locator(".round-pick .label")).to_contain_text(f"第{r}回戦", timeout=12000)  # 自動更新（6秒ごと）を待つ

            if r == 2:
                # B卓の人が間違えて入力済みのA卓…ではなく、先にA卓が入った後でA卓を押してしまう
                taps0 = taps["n"]
                enter_table(A[1], ta, pa, sa)
                taps_one = taps["n"] - taps0
                tap(A[1].get_by_role("button", name="次の卓を入力する"))
                # B卓の人の画面はまだ自動更新前（A卓が入力済みと表示されていない）でも、押した瞬間に確認される
                tap(Bp[1].locator(".cell.table", has_text="A卓"))
                expect(Bp[1].locator(".sheet")).to_contain_text("入力済み")
                Bp[1].screenshot(path=f"{OUT}/02_tapped_entered_table.png")
                tap(Bp[1].locator(".sheet").get_by_role("button", name="キャンセル"))
                say("2回戦：入力済みのA卓を押してしまった → 「入力済みです」と確認が出てキャンセル")
                # B卓：2着を 27000 のつもりが 37000 と打ち間違え → 登録後に気づいて取り消し → 直す
                shown4 = enter_table(Bp[1], tb, pb, sb, typo=(1, 37000))
                Bp[1].screenshot(path=f"{OUT}/03_typo_registered.png")
                tap(Bp[1].locator(".undo-btn"))
                tap(Bp[1].locator(".sheet").get_by_role("button", name="取り消す"))
                Bp[1].wait_for_selector(".srow")
                tap(Bp[1].locator(".srow").nth(1))
                tap(Bp[1].get_by_role("button", name="クリア"))
                keys(Bp[1], hundreds(sb[1]))
                tap(Bp[1].locator(".keypad .key.go"))
                if Bp[1].locator(".keypad").count():
                    tap(Bp[1].locator(".keypad .key.go"))
                expect(Bp[1].locator(".srow").nth(3)).to_contain_text("18,0")
                tap(Bp[1].get_by_role("button", name="この内容で登録する"))
                Bp[1].wait_for_selector(".done-box")
                say(f"2回戦B卓：2着を37,000と打ち間違えて登録（4着は自動で{shown4}）→ 取り消し → 27,000に直して再登録")
            elif r == 3:
                # B卓は圏外で入力 → 送信待ち → 電波が戻って自動送信。A卓は普通に入力
                Bp[0].set_offline(True)
                enter_table(Bp[1], tb, pb, sb)
                expect(Bp[1].locator(".done-box")).to_contain_text("この端末に保存しました")
                Bp[1].screenshot(path=f"{OUT}/04_offline_saved.png")
                enter_table(A[1], ta, pa, sa)
                time.sleep(3)
                Bp[0].set_offline(False)
                Bp[1].wait_for_selector(".appbar .pending", state="detached", timeout=25000)
                say("3回戦B卓：圏外で入力 → 「この端末に保存しました」→ 電波が戻って自動送信")
            else:
                # 2卓を同時進行（画面操作を交互に）
                tap(A[1].locator(".cell.table", has_text=ta))
                tap(Bp[1].locator(".cell.table", has_text=tb))
                for i in range(4):
                    tap(A[1].locator(".grid .cell", has_text=re.compile(f"^{pa[i]}$")))
                    tap(Bp[1].locator(".grid .cell", has_text=re.compile(f"^{pb[i]}$")))
                A[1].wait_for_selector(".srow")
                Bp[1].wait_for_selector(".srow")
                for i in range(3):
                    keys(A[1], hundreds(sa[i])); tap(A[1].locator(".keypad .key.go"))
                    keys(Bp[1], hundreds(sb[i])); tap(Bp[1].locator(".keypad .key.go"))
                if r == 4:
                    expect(A[1].locator(".srow").nth(0)).to_contain_text("1.5着")
                    A[1].screenshot(path=f"{OUT}/05_tie_top_preview.png")
                if r == 1:
                    expect(Bp[1].locator(".srow").nth(3)).to_contain_text("0")
                tap(A[1].get_by_role("button", name="この内容で登録する"))
                tap(Bp[1].get_by_role("button", name="この内容で登録する"))
                A[1].wait_for_selector(".done-box")
                Bp[1].wait_for_selector(".done-box")
                expect(A[1].locator(".done-box h2")).to_have_text("登録しました")
                expect(Bp[1].locator(".done-box h2")).to_have_text("登録しました")
                note = {1: "（B卓は2着同点・4着0点）", 4: "（A卓はトップ同点）"}.get(r, "")
                say(f"{r}回戦：A卓とB卓を2台で同時に入力{note}")
            games = rpc("get_state", {"p_tid": tid, "p_code": ADMIN})["games"]
            assert len(games) == r * 2, f"round {r}: {len(games)} games"
            # 次の回戦の画面に自動で進むか
            tap(A[1].get_by_role("button", name="次の卓を入力する")) if A[1].locator(".done-box").count() else None
            if r < 4:
                expect(A[1].locator(".round-pick .label")).to_contain_text(f"第{r + 1}回戦", timeout=10000)

        say(f"1卓の入力（卓1＋4人＋点数＋次へ＋登録）は約{taps_one}タップ")

        # ---- 大会終了：1人がチップを全員分入力 ----
        C = phones["中村"][1]
        C.goto(f"{BASE}#/t/{tid}/chips")
        C.wait_for_selector(".ctile")
        for n in NAMES:
            tap(C.locator(".ctile", has_text=re.compile(f"^{n}")))
            v = CHIPS[n]
            keys(C, ("-" if v < 0 else "") + str(abs(v)))
            tap(C.locator(".keypad .key.go"))
        expect(C.locator(".chip-sum")).to_contain_text("0枚")
        C.screenshot(path=f"{OUT}/06_chips_all.png")
        tap(C.get_by_role("button", name="8人分を登録する"))
        tap(C.get_by_role("button", name="登録する", exact=True))
        C.wait_for_selector("text=8人分を登録しました")
        say("大会終了：中村さんが8人分のチップをまとめて入力（合計0枚を確認）して登録")

        # 参加者は順位を見られない（画面もサーバー応答も）
        P = phones["佐藤"][1]
        P.goto(f"{BASE}#/t/{tid}/rank")
        P.wait_for_selector(".cell.table")
        assert P.url.endswith("/input")
        code = invite.split("?k=")[1]
        pst = rpc("get_state", {"p_tid": tid, "p_code": code})
        assert all("score" not in r for g in pst["games"] for r in g["results"])
        assert all("count" not in c for c in pst["chips"])
        say("参加者は順位表を開けない・サーバーも素点とチップ枚数を返さないことを確認")

        # ---- 主催者：4回戦B卓を修正 ----
        O.goto(f"{BASE}#/t/{tid}/history")
        O.wait_for_selector("article.game")
        card = O.locator("article.game", has_text="第4回戦").filter(has_text="B卓")
        card.get_by_role("button", name="修正").click()
        O.wait_for_selector(".srow")
        for i in (1, 2):
            O.locator(".srow").nth(i).click()
            O.get_by_role("button", name="クリア").click()
            keys(O, hundreds(FIX_R4B[i]))
            O.locator(".keypad .key.go").click()
        if O.locator(".keypad").count():
            O.locator(".keypad .key.go").click()
        O.get_by_role("button", name="修正を保存する").click()
        O.wait_for_selector("text=修正を保存しました")
        say("主催者が4回戦B卓の2着・3着の点数を修正")

        # ---- 最終順位を別計算と突き合わせ ----
        rounds_final = dict(ROUNDS)
        rounds_final[4] = [ROUNDS[4][0], ("B卓", ROUNDS[4][1][1], FIX_R4B)]
        exp = expected_standings(rounds_final)
        O.goto(f"{BASE}#/t/{tid}/rank")
        O.wait_for_selector(".rrow")
        got, bad = {}, []
        for _ in range(12):
            got, bad = {}, []
            for row in O.locator(".rrow").all():
                n = row.locator(".nm").inner_text()
                got[n] = {"rank": row.locator(".rk").inner_text(), "total": float(row.locator(".tt").inner_text().replace("+", "")),
                          "sub": row.locator(".sub").inner_text()}
            for n in NAMES:
                if n not in got or abs(got[n]["total"] - round(exp[n]["total"], 1)) > 0.05:
                    bad.append(f"{n}: アプリ {got.get(n, {}).get('total')} / 別計算 {exp[n]['total']:.1f}")
            if not bad:
                break
            O.wait_for_timeout(1000)
        errors.extend(bad)
        ranked = sorted(NAMES, key=lambda n: -exp[n]["total"])
        say("最終順位（アプリ表示）：" + " / ".join(f"{got[n]['rank']}位 {n} {got[n]['total']:+.1f}" for n in ranked))
        for n in NAMES:
            from decimal import Decimal, ROUND_HALF_UP
            want_avg = str(Decimal(str(exp[n]['avg'])).quantize(Decimal('0.01'), rounding=ROUND_HALF_UP))  # 四捨五入
            if want_avg not in got[n]["sub"]:
                errors.append(f"{n} 平均着順: 表示「{got[n]['sub']}」に {want_avg} がない")
        total_sum = sum(got[n]["total"] for n in NAMES)
        say(f"検算：全員の合計ptの和 = {total_sum:+.1f}（チップ合計0枚なので0になるはず）")
        if abs(total_sum) > 0.05:
            errors.append(f"合計ptの和が0でない: {total_sum}")
        O.screenshot(path=f"{OUT}/07_final_rank.png", full_page=True)
        O.goto(f"{BASE}#/t/{tid}/history")
        O.wait_for_selector("article.game")
        assert O.locator("article.game").count() == 8
        say(f"全8半荘・チップ8人分が正しく記録（所要 {time.time() - t0:.0f}秒）")
        b.close()
    finally:
        for t in created:
            try:
                rpc("admin_delete_tournament", {"p_tid": t, "p_pass": ADMIN})
            except Exception:
                pass

with open(f"{OUT}/log.txt", "w") as f:
    f.write("\n".join(log) + "\n")
if errors:
    print("ERRORS:")
    for e in errors:
        print(" ", e)
    sys.exit(1)
print("SIM8 passed")
