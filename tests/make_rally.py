"""Testvideo met echte balbanen (zwaartekracht + stuit) en bekende plaatsing.

Gebruik: python3 tests/make_rally.py uit.webm [fps]
Schrijft uit.json met per slag: gemiddelde snelheid, stuitpunten (m vanaf
tafeluiteinde links), zone, hoogte boven het net en type (slag/service).
Tafel: x=140..1140 px (274 cm), tafelblad op y=470 px.
"""
import json, subprocess, sys
import numpy as np

out = sys.argv[1]
FPS = int(sys.argv[2]) if len(sys.argv) > 2 else 60
W, H = 1280, 720
L = 2.74
PX = 1000 / L
X0, Y0 = 140, 470
R = 0.02
G = 9.81
SHUTTER = 1 / 250
SUB = 6
rng = np.random.default_rng(3)

def zone(s):
    d = abs(s - L / 2)
    return 'kort' if d < 0.5 else 'lang' if d > 1.0 else 'halflang'

def simulate(s0, h0, vs, target, kind):
    """Baan in (t, s, h). Kies verticale snelheid zodat de eerste stuit op `target` valt."""
    tb = (target - s0) / vs
    vh = (R - h0 + 0.5 * G * tb * tb) / tb
    pts, bounces = [], []
    t, s, h, dt = 0.0, s0, h0, 1 / 2000
    while -0.35 <= s <= L + 0.35 and t < 2.0:
        pts.append((t, s, h))
        s += vs * dt; vh -= G * dt; h += vh * dt; t += dt
        if h <= R and vh < 0 and -0.01 <= s <= L + 0.01:
            h = R; vh = -0.88 * vh
            bounces.append(s)
    pts = np.array(pts)
    half = L / 2
    i = np.argmin(np.abs(pts[:, 1] - half))
    net = pts[i, 2] - R - 0.1525
    assert net > 0, f'bal raakt het net ({kind})'
    v = np.hypot(np.diff(pts[:, 1]), np.diff(pts[:, 2])) / dt
    return dict(pts=pts, kind=kind, bounces=[round(b, 3) for b in bounces],
                zones=[zone(b) for b in bounces], net=round(float(net), 3),
                speed=round(float(v.mean() * 3.6), 1), maxh=round(float(pts[:, 2].max() - R), 3))

SHOTS = [
    simulate(-0.15, 0.32, 10.0, 2.50, 'drive lang'),
    simulate(2.90, 0.30, -8.0, 0.55, 'halflang terug'),
    simulate(-0.10, 0.34, 4.2, 1.70, 'korte push'),
    simulate(-0.10, 0.22, 4.5, 0.40, 'service'),
]
segs, t = [], 0.6
for sh in SHOTS:
    segs.append((t, sh)); t += sh['pts'][-1, 0] + 0.45
T_END = t + 0.3

def ball(tt):
    for t0, sh in segs:
        u = tt - t0
        if 0 <= u <= sh['pts'][-1, 0]:
            k = int(u * 2000)
            _, s, h = sh['pts'][min(k, len(sh['pts']) - 1)]
            return X0 + s * PX, Y0 - h * PX
    return None

bg = np.zeros((H, W, 3), float); bg[:] = (52, 50, 56); bg[:300] = (70, 66, 62)
bg[470:488, 140:1140] = (25, 65, 150); bg[470:473, 140:1140] = (235, 235, 235)
net_top = int(Y0 - 0.1525 * PX)
bg[net_top:470, 638:642] = (230, 230, 230)
bg[488:700, 170:186] = (55, 55, 60); bg[488:700, 1094:1110] = (55, 55, 60)
yy, xx = np.mgrid[0:H, 0:W]
BALL = np.array((250, 120, 25), float)
def disc(cx, cy, r):
    return np.clip(r + 0.5 - np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2), 0, 1)

ff = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', f'{W}x{H}',
                       '-r', str(FPS), '-i', '-', '-c:v', 'libvpx-vp9', '-b:v', '3M', '-pix_fmt', 'yuv420p', out], stdin=subprocess.PIPE)
for k in range(int(T_END * FPS)):
    tt = k / FPS
    f = bg.copy()
    ax, ay = 1200 + 35 * np.sin(tt * 5), 360 + 20 * np.cos(tt * 5)
    f[((xx - ax) / 60) ** 2 + ((yy - ay) / 20) ** 2 <= 1] = (222, 168, 135)
    f[disc(ax - 65, ay - 10, 26) > 0.5] = (190, 35, 28)
    alpha = np.zeros((H, W))
    for j in range(SUB):
        p = ball(tt + SHUTTER * j / (SUB - 1))
        if p: alpha += disc(p[0], p[1], R * PX)
    alpha /= SUB
    if alpha.any(): f = f * (1 - alpha[..., None]) + BALL * alpha[..., None]
    f += rng.normal(0, 4, f.shape)
    ff.stdin.write(np.clip(f, 0, 255).astype(np.uint8).tobytes())
ff.stdin.close(); ff.wait()
truth = [{k: v for k, v in sh.items() if k != 'pts'} for sh in SHOTS]
json.dump({'fps': FPS, 'shots': truth}, open(out.rsplit('.', 1)[0] + '.json', 'w'), indent=1)
for s in truth: print(s)
