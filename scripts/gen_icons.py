import math, struct, zlib

def write_png(path, w, h, rgba):
    raw = bytearray()
    stride = w * 4
    for y in range(h):
        raw.append(0)
        raw.extend(rgba[y*stride:(y+1)*stride])
    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)
    sig = b'\x89PNG\r\n\x1a\n'
    ihdr = struct.pack('>IIBBBBB', w, h, 8, 6, 0, 0, 0)
    with open(path, 'wb') as f:
        f.write(sig + chunk(b'IHDR', ihdr) + chunk(b'IDAT', zlib.compress(bytes(raw), 9)) + chunk(b'IEND', b''))

def clamp(x, a=0.0, b=1.0):
    return a if x < a else (b if x > b else x)

def smooth(edge0, edge1, x):
    t = clamp((x - edge0) / (edge1 - edge0))
    return t * t * (3.0 - 2.0 * t)

def sd_seg(px, py, ax, ay, bx, by):
    pax, pay = px - ax, py - ay
    bax, bay = bx - ax, by - ay
    h = clamp((pax * bax + pay * bay) / (bax * bax + bay * bay + 1e-12))
    dx, dy = pax - bax * h, pay - bay * h
    return math.hypot(dx, dy)

def sd_round_rect(px, py, cx, cy, hw, hh, r):
    qx = abs(px - cx) - hw + r
    qy = abs(py - cy) - hh + r
    return math.hypot(max(qx, 0.0), max(qy, 0.0)) + min(max(qx, qy), 0.0) - r

POLY = [(-0.56, -0.60), (0.0, -0.71), (0.56, -0.60), (0.52, 0.07), (0.0, 0.67), (-0.52, 0.07)]

def sd_shield(px, py, pad=0.14):
    inside = True
    min_d = 1e9
    n = len(POLY)
    for i in range(n):
        ax, ay = POLY[i]
        bx, by = POLY[(i + 1) % n]
        d = sd_seg(px, py, ax, ay, bx, by)
        if d < min_d:
            min_d = d
        cross = (bx - ax) * (py - ay) - (by - ay) * (px - ax)
        if cross < 0:
            inside = False
    return (-min_d if inside else min_d) - pad

def blend(bg, fg_r, fg_g, fg_b, fg_a):
    a = clamp(fg_a)
    if a <= 0.0:
        return bg
    br, bgc, bb, ba = bg
    out_a = a + ba * (1.0 - a)
    if out_a <= 1e-9:
        return (0.0, 0.0, 0.0, 0.0)
    return (
        (fg_r * a + br * ba * (1.0 - a)) / out_a,
        (fg_g * a + bgc * ba * (1.0 - a)) / out_a,
        (fg_b * a + bb * ba * (1.0 - a)) / out_a,
        out_a
    )

def render(size):
    buf = bytearray(size * size * 4)
    aa = 2.2 / size
    idx = 0
    for y in range(size):
        py = ((y + 0.5) / size) * 2.0 - 1.0
        for x in range(size):
            px = ((x + 0.5) / size) * 2.0 - 1.0
            col = (0.0, 0.0, 0.0, 0.0)
            # Soft drop shadow under shield
            ds_sh = sd_shield(px, py - 0.04, 0.14)
            if ds_sh < 0.08:
                col = blend(col, 15, 23, 42, (1.0 - smooth(-0.02, 0.08, ds_sh)) * 0.22)
            # Main shield with royal blue diagonal gradient
            ds = sd_shield(px, py, 0.14)
            if ds < aa:
                t = clamp((px + py + 1.4) / 2.8)
                sr = 37 * (1 - t) + 29 * t
                sg = 99 * (1 - t) + 78 * t
                sb = 235 * (1 - t) + 216 * t
                if ds > -0.055:
                    rim = smooth(-0.055, -0.015, ds) * 0.22
                    sr = sr * (1 - rim) + 147 * rim
                    sg = sg * (1 - rim) + 197 * rim
                    sb = sb * (1 - rim) + 253 * rim
                col = blend(col, sr, sg, sb, 1.0 - smooth(-aa, aa, ds))
            # Back (duplicate) envelope
            de1 = sd_round_rect(px, py, -0.10, -0.16, 0.30, 0.21, 0.05)
            if de1 < aa:
                col = blend(col, 147, 197, 253, (1.0 - smooth(-aa, aa, de1)) * 0.78)
            # Subtle gap shadow between envelopes
            de_s = sd_round_rect(px, py, 0.05, 0.03, 0.325, 0.235, 0.06)
            if de_s < aa:
                col = blend(col, 30, 58, 138, (1.0 - smooth(-aa, aa, de_s)) * 0.45)
            # Front (kept) white envelope
            de2 = sd_round_rect(px, py, 0.06, 0.01, 0.31, 0.215, 0.05)
            if de2 < aa:
                ea = 1.0 - smooth(-aa, aa, de2)
                er, eg, eb = 255.0, 255.0, 255.0
                df1 = sd_seg(px, py, -0.21, -0.15, 0.06, 0.05)
                df2 = sd_seg(px, py, 0.06, 0.05, 0.33, -0.15)
                df = min(df1, df2) - 0.032
                if df < aa:
                    fa = 1.0 - smooth(-aa, aa, df)
                    er = er * (1 - fa) + 37 * fa
                    eg = eg * (1 - fa) + 99 * fa
                    eb = eb * (1 - fa) + 235 * fa
                col = blend(col, er, eg, eb, ea)
            # Emerald checkmark badge
            dc = math.hypot(px - 0.44, py - 0.41)
            if dc < 0.315 + aa:
                col = blend(col, 255, 255, 255, 1.0 - smooth(0.315 - aa, 0.315 + aa, dc))
            if dc < 0.255 + aa:
                col = blend(col, 16, 185, 129, 1.0 - smooth(0.255 - aa, 0.255 + aa, dc))
            dk = min(sd_seg(px, py, 0.32, 0.41, 0.41, 0.50), sd_seg(px, py, 0.41, 0.50, 0.57, 0.32)) - 0.042
            if dk < aa:
                col = blend(col, 255, 255, 255, 1.0 - smooth(-aa, aa, dk))
            buf[idx] = int(round(clamp(col[0], 0, 255)))
            buf[idx+1] = int(round(clamp(col[1], 0, 255)))
            buf[idx+2] = int(round(clamp(col[2], 0, 255)))
            buf[idx+3] = int(round(clamp(col[3] * 255.0, 0, 255)))
            idx += 4
    return bytes(buf)

for s in (48, 64, 96, 128, 256):
    p = f'ext/icons/icon-{s}.png'
    write_png(p, s, s, render(s))
print('generated PNG icons OK')
