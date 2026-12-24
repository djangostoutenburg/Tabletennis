"""Realistischere testvideo: bewegingsonscherpte, ruis, compressie, en storende
bewegingen (arm in huidskleur, rood batje, wit shirt).

Gebruik: python3 tests/make_realistic.py uit.webm [fps] [oranje|wit]
Schrijft ook uit.json met de echte snelheden per slag (km/u).
Tafel: x=140..1140 (1000 px = 274 cm) op y=470, zoals in de andere test.
"""
import json, subprocess, sys
import numpy as np

out = sys.argv[1]
FPS = int(sys.argv[2]) if len(sys.argv) > 2 else 30
COLOR = sys.argv[3] if len(sys.argv) > 3 else 'oranje'
W, H = 1280, 720
PX_PER_M = 1000 / 2.74
R = 0.02 * PX_PER_M            # balstraal (2 cm) in px
SHUTTER = 1 / 250              # sluitertijd → lengte van de veeg
SUB = 8                        # deelbeelden per frame voor de onscherpte
SPEEDS = [35, 55, 75, 45]      # km/u horizontaal per slag
BALL = np.array((250, 120, 25) if COLOR == 'oranje' else (245, 245, 238), float)
rng = np.random.default_rng(1)

bg = np.zeros((H, W, 3), float)
bg[:] = (52, 50, 56)
bg[:300, :] = (70, 66, 62)                     # achtermuur
bg[60:260, 300:520] = (225, 225, 220)          # wit bord aan de muur (stilstaand)
bg[470:488, 140:1140] = (25, 65, 150)          # tafel
bg[470:473, 140:1140] = (235, 235, 235)        # witte rand
bg[410:470, 638:642] = (230, 230, 230)         # net
bg[488:700, 170:186] = (55, 55, 60); bg[488:700, 1094:1110] = (55, 55, 60)
yy, xx = np.mgrid[0:H, 0:W]

# Baan: heen en weer, met een lage boog; t in seconden.
segments, t = [], 0.5
x_from, x_to = 180.0, 1100.0
for i, kmh in enumerate(SPEEDS):
    vx = kmh / 3.6 * PX_PER_M
    a, b = (x_from, x_to) if i % 2 == 0 else (x_to, x_from)
    dur = abs(b - a) / vx
    segments.append(dict(t0=t, dur=dur, a=a, b=b, h=70 + 20 * i))
    t += dur + 0.4            # pauze tussen slagen (> 0,25 s)
T_END = t + 0.3

def ball_pos(tt):
    for s in segments:
        u = (tt - s['t0']) / s['dur']
        if 0 <= u <= 1:
            return s['a'] + (s['b'] - s['a']) * u, 440 - s['h'] * np.sin(np.pi * u)
    return None

def true_speed(s):   # gemiddelde 2D-snelheid langs de baan (km/u)
    us = np.linspace(0, 1, 400)
    x = s['a'] + (s['b'] - s['a']) * us
    y = 440 - s['h'] * np.sin(np.pi * us)
    return float(np.hypot(np.diff(x), np.diff(y)).sum() / s['dur'] / PX_PER_M * 3.6)

def disc(cx, cy, r, soft=1.0):
    d = np.sqrt((xx - cx) ** 2 + (yy - cy) ** 2)
    return np.clip(r + 0.5 - d, 0, soft) / soft

ff = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                       '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-', '-c:v', 'libvpx-vp9', '-b:v', '3M',
                       '-pix_fmt', 'yuv420p', out], stdin=subprocess.PIPE)
n = int(T_END * FPS)
for k in range(n):
    tt = k / FPS
    f = bg.copy()
    # Speler rechts: arm (huidskleur) en rood batje zwaaien heen en weer.
    sw = np.sin(tt * 5.0)
    ax, ay = 1180 + 40 * sw, 360 + 25 * np.cos(tt * 5.0)
    arm = ((xx - ax) / 70) ** 2 + ((yy - ay) / 22) ** 2 <= 1
    f[arm] = (222, 168, 135)
    paddle = disc(ax - 75, ay - 10, 30) > 0.5
    f[paddle] = (190, 35, 28)
    # Speler links in een wit shirt dat beweegt.
    sx = 60 + 30 * np.sin(tt * 3.1)
    shirt = ((xx - sx) / 55) ** 2 + ((yy - 330) / 110) ** 2 <= 1
    f[shirt] = (238, 238, 232)
    # Bal met bewegingsonscherpte: gemiddelde over de sluitertijd.
    alpha = np.zeros((H, W))
    for j in range(SUB):
        p = ball_pos(tt + SHUTTER * j / (SUB - 1))
        if p: alpha += disc(p[0], p[1], R)
    alpha /= SUB
    if alpha.any():
        f = f * (1 - alpha[..., None]) + BALL * alpha[..., None]
    f += rng.normal(0, 4, f.shape)              # sensorruis
    ff.stdin.write(np.clip(f, 0, 255).astype(np.uint8).tobytes())
ff.stdin.close(); ff.wait()
truth = [round(true_speed(s), 1) for s in segments]
json.dump({'fps': FPS, 'color': COLOR, 'speeds': truth}, open(out.rsplit('.', 1)[0] + '.json', 'w'))
print('klaar:', out, 'echte snelheden:', truth)
