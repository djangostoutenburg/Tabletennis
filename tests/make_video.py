"""Maakt een testvideo: oranje bal die heen en weer over een tafel vliegt.

1280x720 @ 60 fps. De tafel loopt van x=140 tot x=1140 (1000 px = 274 cm).
Heen: 40 px/frame  -> 2400 px/s * 2.74 mm/px = 6.576 m/s = 23.7 km/u
Terug: 25 px/frame -> 1500 px/s              = 4.110 m/s = 14.8 km/u
Gebruik: python3 tests/make_video.py uit.webm
"""
import subprocess, sys
import numpy as np

W, H, FPS = 1280, 720, 60
out = sys.argv[1] if len(sys.argv) > 1 else 'test.webm'

bg = np.zeros((H, W, 3), np.uint8)
bg[:] = (40, 40, 45)
bg[420:440, 140:1140] = (20, 60, 140)          # tafelblad (zijaanzicht)
bg[440:700, 160:180] = (60, 60, 60)            # poten
bg[440:700, 1100:1120] = (60, 60, 60)
bg[360:420, 638:642] = (230, 230, 230)         # net
yy, xx = np.mgrid[0:H, 0:W]

def path():
    # stil (ballen liggen even stil), heen, terug, stil
    for _ in range(20): yield None
    x = 180.0
    while x < 1100: yield (x, 300 + 0.0004 * (x - 640) ** 2); x += 40
    y_turn = 300 + 0.0004 * (x - 640) ** 2  # aansluiten op het omkeerpunt
    x0 = x
    while x > 200: yield (x, y_turn - 0.0002 * ((x - 640) ** 2 - (x0 - 640) ** 2)); x -= 25
    for _ in range(30): yield None

ff = subprocess.Popen(['ffmpeg', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24',
                       '-s', f'{W}x{H}', '-r', str(FPS), '-i', '-', '-c:v', 'libvpx-vp9', '-b:v', '4M',
                       '-pix_fmt', 'yuv420p', out], stdin=subprocess.PIPE)
for p in path():
    f = bg.copy()
    if p:
        m = (xx - p[0]) ** 2 + (yy - p[1]) ** 2 <= 12 ** 2
        f[m] = (255, 120, 20)
    ff.stdin.write(f.tobytes())
ff.stdin.close(); ff.wait()
print('klaar:', out)
