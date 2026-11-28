"""自作QRエンコーダ（src/qr.js）の出力を OpenCV で読み取れるか検証する"""
import json, subprocess, sys, os
import numpy as np
import cv2

ROOT = os.path.join(os.path.dirname(__file__), "..")
samples = [
    "A",
    "https://mj-score-design.github.io/mahjong-taikai/#/t/abcdefghij?k=1234",
    "https://mj-score-design.github.io/mahjong-taikai/#/t/k8h8rh3kna?k=" + "あいうえお合言葉",
    "https://example.com/" + "x" * 120,
    "https://example.com/" + "y" * 190,
]
js = "import { qrMatrix } from './src/qr.js'; const s = JSON.parse(process.argv[1]); console.log(JSON.stringify(s.map(t => qrMatrix(t))));"
out = subprocess.run(["node", "--input-type=module", "-e", js, json.dumps(samples)], cwd=ROOT, capture_output=True, text=True, check=True).stdout
mats = json.loads(out)
det = cv2.QRCodeDetector()
ok = True
for text, m in zip(samples, mats):
    n = len(m)
    img = np.ones((n + 8, n + 8), np.uint8) * 255
    for y in range(n):
        for x in range(n):
            if m[y][x]:
                img[y + 4, x + 4] = 0
    img = cv2.resize(img, ((n + 8) * 8, (n + 8) * 8), interpolation=cv2.INTER_NEAREST)
    got, _, _ = det.detectAndDecode(img)
    good = got == text
    ok &= good
    print(("OK " if good else "NG ") + f"v{(n - 17) // 4} len={len(text.encode())} -> {got[:40]!r}")
sys.exit(0 if ok else 1)
