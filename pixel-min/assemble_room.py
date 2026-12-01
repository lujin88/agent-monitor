"""Procedural Assembly of Pixel Office (12 Workstations Layout)
Pure algorithmic assembly using authentic pixel assets from PIXEL_OFFICE_XMAS_V1.
No AI generation, no arbitrary texture patching, no warped sprites.

Requirements (#6306, #6307, #6332):
- Left wall: 2 separate desks along the wall, 2 people per desk = 4 people total. Desks flush against wall.
- Right wall: 2 separate desks along the wall, 2 people per desk = 4 people total. Desks flush against wall with 0 floor gap.
- Center table: 4 people.
- Total workstations: Exactly 12 seats (4 left + 4 right + 4 center = 12), each seat equipped with 1 green swivel chair and 1 desktop monitor resting on the desk surface (1:1 ratio).
- Left wall windows: 4 arched windows (2 double-arched LAKE_WINDOW units).
- Bottom-left lounge: Authentic sofa (SOFA.png) + coffee table (TABLE_M.png). Note: facing second sofa asset missing from source library; stopped per PM #6343.
- Fixtures: Foosball table, coffee station, chalkboard, bookshelf, and straight vertical wall corner line from ceiling to floor.
"""
from PIL import Image, ImageDraw
from pathlib import Path
import json

P = Path("/Users/lu/.buzz/OUTBOX/PIXEL_OFFICE_XMAS_V1")
PALETTE_PATH = P.parent / "PIXEL_OFFICE_AB_V5/PALETTE.json"

colors = [tuple(bytes.fromhex(s)) for s in json.loads(PALETTE_PATH.read_text())]
pal = Image.new('P', (1, 1))
pal.putpalette(sum(map(list, colors), []) + list(colors[0]) * (256 - len(colors)))

def quant(im):
    return im.convert('RGB').quantize(palette=pal, dither=Image.Dither.NONE).convert('RGB')

def sprite(name):
    path = P / f"{name}.png"
    if not path.exists():
        path = P / f"{name}"
    return Image.open(path).convert('RGBA')

# Canvas size 768 x 656
room = Image.new('RGBA', (768, 656), colors[9])
pix = room.load()

# Floor plank raster (slope 2:1, authentic discrete wood planks)
for y in range(-112, 544):
    for x in range(768):
        u = ((y - 80) + (x - 384) / 2) / 2
        v = ((y - 80) - (x - 384) / 2) / 2
        if u >= 0 and v >= 0:
            row = int(v // 5)
            along = (u + (row % 2) * 16) % 32
            edge = v % 5
            c = [3, 4, 4, 5, 3, 4][(int((u + (row % 2) * 16) // 32) * 7 + row * 3) % 6]
            if edge < 0.55 or along < 0.55:
                c = 2
            elif edge < 1.0:
                c = 5
            elif int(u * 2) % 37 in (2, 3, 4, 5) and 2 < edge < 3:
                c = max(2, c - 1)
            pix[x, y + 112] = colors[c] + (255,)
        else:
            base = 9 if x < 384 else 31
            if (x * 31 + y * 17) % 149 == 0:
                base = 31 if x < 384 else 9
            pix[x, y + 112] = colors[base] + (255,)

def xy(u, v, z=0):
    return round(384 + 2 * (u - v)), round(80 + u + v - z)

# Draw wall baseboards and straight vertical corner seam
d = ImageDraw.Draw(room)
# Baseboards
for z, c in [(0, 2), (3, 5), (6, 6)]:
    d.line([(x, y + 112) for x, y in [xy(0, 192, z), xy(0, 0, z), xy(192, 0, z)]], fill=colors[c], width=2)
# Perfectly straight vertical wall corner seam at x = 384 from ceiling (y=0) down to floor corner (y=192)
d.line([(384, 0), (384, 192)], fill=colors[6], width=2)

manifest = []
def paste(name, pos, im=None):
    im = im if im is not None else sprite(name)
    pos = (round(pos[0]), round(pos[1] + 112))
    room.alpha_composite(im, pos)
    manifest.append({
        'asset': name,
        'position': list(pos),
        'size': list(im.size),
        'transform': 'none'
    })

# Floor Rugs
for name, center in [
    ('EXTRA_DECOR/RUG_AB', (48, 85)),
    ('EXTRA_DECOR/RUG_AB', (120, 25)),
    ('EXTRA_DECOR/RUG_CD', (120, 185)),
    ('EXTRA_DECOR/RUG_CD', (190, 45)),
    ('EXTRA_DECOR/RUG_F', (130, 130))
]:
    im = sprite(name)
    x, y = xy(*center)
    paste(name, (x - im.width // 2, y - im.height // 2), im)

# Left wall: Exactly 4 Arched Windows (2 double-arched units)
# Unit 1: arches 1 & 2; Unit 2: arches 3 & 4.
paste('LAKE_WINDOW_ARCH_1_2', (32, 77), sprite('LAKE_WINDOW'))
paste('LAKE_WINDOW_ARCH_3_4', (189, -2), sprite('LAKE_WINDOW'))

# Chalkboard on right wall
paste('CHALKBOARD', (397, -26))

# Directional native garlands along wall tops
for i in range(5):
    paste('DECOR_SPRITES/GARLAND_LEFT', (384 - (i + 1) * 80, -72 + i * 40))
    paste('DECOR_SPRITES/GARLAND_RIGHT', (384 + i * 80, -72 + i * 40))
paste('DECOR_SPRITES/WREATH', (360, 10))

layers = []
def layer(name, pos, depth, im=None):
    layers.append((depth, name, (round(pos[0]), round(pos[1])), im if im is not None else sprite(name)))

# Background fixtures
cx, cy = xy(0, 15, z=0)
layer('COFFEE_BARE', (cx + 10, cy - 64), 30)
for name, dx, dy in [('ESPRESSO', -17, -80), ('MUGS', 10, -52), ('CAKE_DOME', 30, -46)]:
    layer('DECOR_SPRITES/' + name, (cx + 10 + dx, cy + dy), 35)

bx, by = xy(18, 0, z=0)
layer('BOOKSHELF', (bx - 20, by - 95), 25)

# Banquette booth at far right
layer('BANQUETTE_V2', (590, 130), 200)
layer('TABLE_M', (615, 160), 205)

# Foosball table
fx, fy = xy(185, 175)
layer('FOOSBALL_V2', (fx - 42, fy - 44), 360)

# Bottom-left lounge: Single authentic sofa + coffee table
lx, ly = xy(55, 230)
layer('SOFA', (lx - 84, ly - 72), 580)
layer('TABLE_M', (lx - 20, ly + 25), 600)

layer('EXTRA_DECOR/FLOOR_LAMP', (18, 293), 590)
layer('EXTRA_DECOR/PLANT_LARGE', (715, 398), 600)

seat_positions = [] # for badge overlay and manifest

# -------------------------------------------------------------
# WORKSTATIONS (EXACTLY 12 SEATS, 12 CHAIRS, 12 MONITORS)
# -------------------------------------------------------------

# 1. Left Wall Desks: 2 separate desks, 2 seats each = 4 seats total.
# Desks flush along left wall (u = 0).
# Desk 1: NW (Seats 1, 2)
# Desk 2: SW (Seats 3, 4)
for desk_idx, (du, dv) in enumerate([(0, 65), (0, 135)]):
    dx, dy = xy(du, dv)
    base = (dx - 48, dy - 28)
    depth = du + dv + 40
    for k in range(2):
        seat_num = desk_idx * 2 + k + 1
        sx = base[0] + round(50 + (k + .5) * 35)
        sy = base[1] + round(1 + (k + .5) * 17.5)
        chair_pos = (sx - 22, sy - 29)
        monitor_pos = (sx - 37, sy - 14)
        layer('CHAIR_FRONT', chair_pos, depth - 1)
        layer('MONITOR_BACK', monitor_pos, depth + 1)
        seat_positions.append({
            'seat_id': seat_num,
            'group': f'LEFT_WALL_DESK_{desk_idx+1}',
            'station': k + 1,
            'chair_pos': chair_pos,
            'monitor_pos': monitor_pos,
            'badge_center': (chair_pos[0] + 21, chair_pos[1] + 28)
        })
    layer('BENCH_3', base, depth)
    layer('DECOR_SPRITES/PLANT', (base[0] + 2, base[1] + 11), depth + 2)

# 2. Right Wall Desks: 2 separate desks, 2 seats each = 4 seats total.
# Flush along right wall (v = 0): 0 floor gap!
# Desk 1: NE (Seats 5, 6)
# Desk 2: SE (Seats 7, 8)
for desk_idx, (du, dv) in enumerate([(65, 0), (135, 0)]):
    dx, dy = xy(du, dv)
    base = (dx - 48, dy - 28)
    depth = du + dv + 40
    for k in range(2):
        seat_num = 4 + desk_idx * 2 + k + 1
        sx = base[0] + round(50 + (k + .5) * 35)
        sy = base[1] + round(1 + (k + .5) * 17.5)
        chair_pos = (sx - 22, sy - 29)
        monitor_pos = (sx - 37, sy - 14)
        layer('CHAIR_FRONT', chair_pos, depth - 1)
        layer('MONITOR_BACK', monitor_pos, depth + 1)
        seat_positions.append({
            'seat_id': seat_num,
            'group': f'RIGHT_WALL_DESK_{desk_idx+1}',
            'station': k + 1,
            'chair_pos': chair_pos,
            'monitor_pos': monitor_pos,
            'badge_center': (chair_pos[0] + 21, chair_pos[1] + 28)
        })
    layer('BENCH_3', base, depth)
    layer('DECOR_SPRITES/PLANT', (base[0] + 2, base[1] + 11), depth + 2)

# 3. Center Conference Table (Seats 9, 10, 11, 12)
cx, cy = xy(130, 130)
conf_depth = 130 + 130
layer('CONFERENCE_TABLE', (cx - 72, cy - 49), conf_depth)

# 4 Conference Chairs (F1, F2, F3, F4) & 4 Monitors (1:1 ratio)
conf_seats = [
    (9, 'CHAIR_FRONT', (cx - 40, cy - 5), (cx - 40, cy - 25), conf_depth - 1),
    (10, 'CHAIR_REAR_RIGHT', (cx + 10, cy - 35), (cx + 5, cy - 15), conf_depth + 1),
    (11, 'CHAIR_FRONT', (cx + 5, cy + 15), (cx + 5, cy - 5), conf_depth + 2),
    (12, 'CHAIR_REAR_LEFT', (cx - 35, cy - 55), (cx - 30, cy - 35), conf_depth - 2)
]
for s_num, chair_asset, c_pos, m_pos, d_val in conf_seats:
    layer(chair_asset, c_pos, d_val)
    layer('MONITOR_BACK', m_pos, d_val + 1)
    seat_positions.append({
        'seat_id': s_num,
        'group': 'CENTER_CONFERENCE_TABLE',
        'station': s_num - 8,
        'chair_pos': c_pos,
        'monitor_pos': m_pos,
        'badge_center': (c_pos[0] + 21, c_pos[1] + 28)
    })

layer('DECOR_SPRITES/CENTERPIECE', (cx - 15, cy - 23), conf_depth + 1)

# Sort all layers by depth and composite
for _, name, pos, im in sorted(layers, key=lambda x: x[0]):
    paste(name, pos, im)

# Quantize to official palette
final = quant(room)

out_base = Path("/Users/lu/.buzz/OUTBOX")
out_img = out_base / "room-empty-assembled-v1.png"
final.save(out_img)
final.save(P / "room-empty-assembled-v1.png")
print(f"Saved master image: {out_img}")

# Generate Numbered Verification Image
numbered = final.copy()
nd = ImageDraw.Draw(numbered)

for s in seat_positions:
    bx, by = s['badge_center']
    r = 11
    # Yellow badge with red border
    nd.ellipse([bx - r, by - r, bx + r, by + r], fill=(255, 230, 0), outline=(220, 0, 0), width=2)
    # Number text
    text = str(s['seat_id'])
    bbox = nd.textbbox((bx, by), text)
    tw = bbox[2] - bbox[0]
    th = bbox[3] - bbox[1]
    nd.text((bx - tw / 2, by - th / 2 - 1), text, fill=(0, 0, 0))

num_img = out_base / "room-empty-assembled-v1-numbered.png"
numbered.save(num_img)
numbered.save(P / "room-empty-assembled-v1-numbered.png")
print(f"Saved numbered verification image: {num_img}")

# Save layout manifest JSON
manifest_data = {
    'canvas_size': [768, 656],
    'total_official_seats': len(seat_positions),
    'seat_manifest': seat_positions,
    'full_component_manifest': manifest
}
manifest_file = out_base / "layout_manifest.json"
manifest_file.write_text(json.dumps(manifest_data, indent=2))
(P / "layout_manifest.json").write_text(json.dumps(manifest_data, indent=2))
print(f"Saved layout manifest: {manifest_file}")
