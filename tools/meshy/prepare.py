"""Meshy が作った車体（GLB）を、ゲームで使える軽い車体データにする。

  python prepare.py <meshy.glb> <ゲーム車体の JSON> <出力 .js> [--work <作業フォルダ>] [--from align|low|bake|export] [--cfg <車ごとの設定 JSON>]

  ゲーム車体の JSON は tools/sculpt/export.cjs の出力（寸法とホイール位置、灯火や窓の位置、なめらかな法線に使う）。
  --from は、途中の段階からやり直すとき（作業フォルダに前の段階の結果が残っている場合）。
  bpy（Blender の Python モジュール）、numpy、Pillow が要る。

  --cfg を付けると「おまかせ」で処理する（tools/meshy/cars/<車ID>.json）。ゲーム側に同じ形の車体がない車
  （Meshy のモデルがそのまま車体になる車）用で、塗装の色・灯火・窓を Meshy の色から見つけ、ホイールの位置も形から測る。
  付けないと、ゲームの車体（自動生成）の灯火や窓の位置を手がかりにする（OTORI はこちら）。

前提にしている Meshy の出力:
  ・車体、ホイール4個、ミラーが、それぞれ閉じた別の殻になっている（ホイールは殻ごと外す）。
    ホイールが車体とつながっている場合は、タイヤの外形を測って円筒形に切り取る
  ・長手が X、上が Z（glTF を Blender に読んだ向き）。前後はどちらでもよい（鼻先の低さで見分ける）
  ・テクスチャは 色／粗さ・金属感／法線 の3枚

やること:
  1. 読み込み、頂点の溶接、ゲームの寸法・ホイール位置への合わせ込み（前後の向きも直す）
  2. Meshy のホイールを切り取る（ホイールはゲーム側のものを回す）
  3. 三角形を減らす
  4. 新しい UV を作り、元の高精細モデルから色・粗さ・金属感を焼き直す（島のまわりに余白を付ける）
  5. 塗装・灯火のマスクを作る（塗装色の変更とライトの点灯に使う）
  6. 書き出し
"""
import sys, os, json, math, time
import numpy as np
import bpy, bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', 'sculpt'))
import sculpt as S   # g2b / b2g / NormalRef

T0 = time.time()


def log(*a):
    print('[meshy %6.1fs]' % (time.time() - T0), *a, flush=True)


def np_co(me):
    a = np.empty(len(me.vertices) * 3, np.float32)
    me.vertices.foreach_get('co', a)
    return a.reshape(-1, 3).astype(np.float64)


def pchip(xs, ys):
    """単調な3次補間（つなぎ目で伸び率が急に変わらないように）。"""
    xs = np.asarray(xs, float); ys = np.asarray(ys, float)
    h = np.diff(xs); d = np.diff(ys) / h
    m = np.zeros(len(xs))
    m[0], m[-1] = d[0], d[-1]
    for i in range(1, len(xs) - 1):
        m[i] = 0 if d[i - 1] * d[i] <= 0 else 2 * d[i - 1] * d[i] / (d[i - 1] + d[i])

    def f(x):
        x = np.asarray(x, float)
        i = np.clip(np.searchsorted(xs, x) - 1, 0, len(xs) - 2)
        t = (x - xs[i]) / h[i]
        t2, t3 = t * t, t * t * t
        y = (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h[i] * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h[i] * m[i + 1]
        lo = x < xs[0]; hi = x > xs[-1]
        y = np.where(lo, ys[0] + (x - xs[0]) * m[0], y)
        return np.where(hi, ys[-1] + (x - xs[-1]) * m[-1], y)
    return f


def game_anchors(data):
    body = S.g2b([m for m in data['meshes'] if m['body']][0]['pos'])
    wh = np.asarray(data['wheels'])
    return {
        'nose': float(body[:, 0].max()), 'tail': float(body[:, 0].min()),
        'xf': float(wh[:, 0].max()), 'xr': float(wh[:, 0].min()),
        'roof': float(body[:, 2].max()), 'half': float(np.abs(body[:, 1]).max()),
        'tireR': data['dims']['tireR'], 'tireW': data['shape']['tireW'], 'wheels': wh,
    }


def anchors_of(data, work):
    """基準の寸法。等倍モード（cfg の uniform）では、車体そのものから測った値（align が anchors.json に書く）。"""
    f = os.path.join(work, 'anchors.json')
    if os.path.exists(f):
        g = json.load(open(f)); g['wheels'] = np.asarray(g['wheels'])
        return g
    return game_anchors(data)


def stage_align(glb, data, path, work, cfg=None):
    """読み込み → 溶接 → ゲームの寸法へ。保存して次の段階の出発点にする。"""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb)
    ob = [o for o in bpy.context.scene.objects if o.type == 'MESH'][0]
    bpy.context.view_layer.objects.active = ob
    ob.select_set(True)
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    me = ob.data
    # UV の島ごとに頂点が分かれているので、同じ位置のものを1つにする
    bm = bmesh.new(); bm.from_mesh(me)
    n0 = len(bm.verts)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bm.to_mesh(me); bm.free()
    log('weld', n0, '->', len(me.vertices))
    co = np_co(me)
    # Meshy の向き: 長手が X、前が −X、上が +Z。ゲーム（Blender 側の座標）は 前 +X、上 +Z。
    nose_h = co[co[:, 0] < np.percentile(co[:, 0], 2)][:, 2].mean()
    tail_h = co[co[:, 0] > np.percentile(co[:, 0], 98)][:, 2].mean()
    front_neg = nose_h < tail_h       # 前後の見分け: 鼻先は低く、後端は高い
    if cfg and cfg.get('front'):
        front_neg = cfg['front'] == '-x'
    if front_neg:
        co[:, 0] *= -1; co[:, 1] *= -1
    log('front was at', '-X' if front_neg else '+X')
    g = game_anchors(data)
    af = os.path.join(work, 'anchors.json')
    if os.path.exists(af):
        os.remove(af)
    if cfg and cfg.get('uniform'):
        # 等倍: 形は変えず、ホイールベースをゲームの車に合わせる（ゲーム側に同じ形の車体がないデザイン用）。
        # 車軸の位置がゲームの車と同じになるので、ホイールは走りの計算どおりの場所に来る。全長と幅はデザインなりになる。
        co[:, 2] -= co[:, 2].min()
        tyre = co[co[:, 2] < 0.0335 * co[:, 2].max()]
        mid = (co[:, 0].min() + co[:, 0].max()) / 2
        mxf = tyre[tyre[:, 0] > mid][:, 0]; mxr = tyre[tyre[:, 0] < mid][:, 0]
        mxf = (mxf.min() + mxf.max()) / 2; mxr = (mxr.min() + mxr.max()) / 2
        s = (g['xf'] - g['xr']) / (mxf - mxr)
        co *= s
        co[:, 0] += (g['xf'] + g['xr']) / 2 - s * (mxf + mxr) / 2
        low_body = co[co[:, 2] < 0.55 * co[:, 2].max()]
        co[:, 1] -= (low_body[:, 1].min() + low_body[:, 1].max()) / 2
        tyre = co[co[:, 2] < 0.0335 * co[:, 2].max()]
        mxf = tyre[tyre[:, 0] > 0][:, 0]; mxr = tyre[tyre[:, 0] < 0][:, 0]
        xf = float(mxf.min() + mxf.max()) / 2; xr = float(mxr.min() + mxr.max()) / 2
        half = float(np.abs(co[co[:, 2] < 0.55 * co[:, 2].max()][:, 1]).max())
        R = float(g['tireR'])
        a = {'nose': float(co[:, 0].max()), 'tail': float(co[:, 0].min()), 'xf': xf, 'xr': xr, 'roof': float(co[:, 2].max()), 'half': half,
             'tireR': R, 'tireW': g['tireW'], 'wheels': [[x, R, sgn * 0.85 * half] for x in (xf, xr) for sgn in (-1, 1)], 'uniform': True, 'scale': float(s)}
        json.dump(a, open(af, 'w'))
        log('uniform scale %.3f  size %.3f x %.3f x %.3f (game length %.3f)  axles %.3f %.3f  half %.3f (game %.3f)' % (s, np.ptp(co[:, 0]), np.ptp(co[:, 1]), co[:, 2].max(), g['nose'] - g['tail'], xf, xr, half, g['half']))
        me.vertices.foreach_set('co', co.astype(np.float32).ravel())
        me.update()
        ob.name = 'hi'
        bpy.ops.wm.save_as_mainfile(filepath=path, compress=False)
        return ob
    tyre = co[co[:, 2] < co[:, 2].min() + 0.0335 * (co[:, 2].max() - co[:, 2].min())]
    mxf = tyre[tyre[:, 0] > 0][:, 0]; mxr = tyre[tyre[:, 0] < 0][:, 0]
    mxf = (mxf.min() + mxf.max()) / 2; mxr = (mxr.min() + mxr.max()) / 2
    zg, zr = co[:, 2].min(), co[:, 2].max()
    half = np.abs(co[co[:, 2] < zg + 0.55 * (zr - zg)][:, 1]).max()   # ミラーより下で測る
    fx = pchip([co[:, 0].min(), mxr, mxf, co[:, 0].max()], [g['tail'], g['xr'], g['xf'], g['nose']])
    sx = [(g['xr'] - g['tail']) / (mxr - co[:, 0].min()), (g['xf'] - g['xr']) / (mxf - mxr), (g['nose'] - g['xf']) / (co[:, 0].max() - mxf)]
    sy = g['half'] / half; sz = g['roof'] / (zr - zg)
    log('scale x (rear overhang, wheelbase, front overhang) %.3f %.3f %.3f  y %.3f  z %.3f' % (*sx, sy, sz))
    co[:, 0] = fx(co[:, 0]); co[:, 1] *= sy; co[:, 2] = (co[:, 2] - zg) * sz
    me.vertices.foreach_set('co', co.astype(np.float32).ravel())
    me.update()
    ob.name = 'hi'
    bpy.ops.wm.save_as_mainfile(filepath=path, compress=False)
    log('aligned bbox', co.min(0).round(3), co.max(0).round(3))
    return ob


TARGET_TRIS = 70000        # 軽量化後の三角形の数
TEX = 2048                 # 焼き直すテクスチャの一辺
TINY_ISLAND = 0.002        # これより小さい UV の島（m²）は升目にまとめる
TINY_CELL, TINY_FILL = 6, 2.2   # 升目の間隔と、島の大きさ（ピクセル）
AO_MIX = 0.75              # 陰影を色に掛ける強さ
PAINT_ROUGH, PAINT_METAL = 0.34, 0.5   # 塗装の質感（ゲームのほかの車と同じ値）
NORMAL_SMOOTH = int(os.environ.get('MESHY_NORMAL_SMOOTH', '24'))   # 法線をならす回数
GLASS_SMOOTH = 60          # 窓ガラスの法線をならす回数
NORMAL_CREASE = 35         # これ以上の角度で折れている所は、ならさない（度）
GAME_NORMALS = os.environ.get('MESHY_GAME_NORMALS', '1') == '1'
LOW_SCALE = 0.4            # 床下・ホイールハウスの UV はこの倍率に縮める（見えにくい所に画素を使わない）


def components(bm):
    bm.verts.ensure_lookup_table()
    seen = np.zeros(len(bm.verts), bool)
    out = []
    for v in bm.verts:
        if seen[v.index]:
            continue
        st = [v]; seen[v.index] = True; ids = []
        while st:
            u = st.pop(); ids.append(u)
            for e in u.link_edges:
                x = e.other_vert(u)
                if not seen[x.index]:
                    seen[x.index] = True; st.append(x)
        out.append(ids)
    return out


def activate(ob, others=()):
    bpy.ops.object.select_all(action='DESELECT')
    for o in others:
        o.select_set(True)
    ob.select_set(True)
    bpy.context.view_layer.objects.active = ob


def measure_wheels(co, g):
    """タイヤの中心・半径・幅を形から測る（ホイールが車体とつながっているモデル用）。"""
    out = []
    for w in g['wheels']:                       # ゲーム側の位置（x, 高さ, 横）を手がかりにする
        side = 1 if -w[2] > 0 else -1           # Blender の y = ゲームの −z
        sel = (np.abs(co[:, 0] - w[0]) < 0.6) & (co[:, 1] * side > 0.3)
        patch = co[sel & (co[:, 2] < 0.02)]     # 接地面
        y0, y1 = float(np.abs(patch[:, 1]).min()), float(np.abs(patch[:, 1]).max())
        xc = float(patch[:, 0].min() + patch[:, 0].max()) / 2
        R = cz = g['tireR']
        band = co[sel & (np.abs(co[:, 1]) > y0 + 0.25 * (y1 - y0)) & (np.abs(co[:, 1]) < y1 - 0.25 * (y1 - y0))]
        for _ in range(4):
            d = band[:, [0, 2]] - [xc, cz]
            rr = np.hypot(d[:, 0], d[:, 1]); ang = np.arctan2(d[:, 1], d[:, 0])
            m = np.nonzero((rr < 1.25 * R) & (ang < math.radians(-40)) & (ang > math.radians(-140)))[0]   # 車体に隠れない下側だけ
            bins = ((ang[m] + math.pi) / math.pi * 90).astype(int)
            pts = np.array([band[q[np.argmax(rr[q])]][[0, 2]] for q in (m[bins == b] for b in np.unique(bins))])
            sol = np.linalg.lstsq(np.c_[2 * pts, np.ones(len(pts))], (pts ** 2).sum(1), rcond=None)[0]
            xc, cz = float(sol[0]), float(sol[1]); R = math.sqrt(sol[2] + xc * xc + cz * cz)
        out.append({'x': xc, 'h': cz, 'r': R, 'y0': y0, 'y1': y1, 'side': side})
        log('wheel: x %.3f  height %.3f  radius %.3f  lateral %.3f..%.3f (%s)' % (xc, cz, R, y0, y1, 'L' if side > 0 else 'R'))
    return out


def stage_low(data, hi_path, path, work):
    """ホイールを外し、軽い写しを作って UV を張り直す。"""
    bpy.ops.wm.open_mainfile(filepath=hi_path)
    hi = bpy.data.objects['hi']
    g = anchors_of(data, work)
    bm = bmesh.new(); bm.from_mesh(hi.data)
    drop = []
    for comp in ([] if g.get('uniform') else components(bm)):
        p = np.array([v.co[:] for v in comp])
        c = (p.min(0) + p.max(0)) / 2
        # ホイール: ゲームのホイール中心のそばにある、タイヤ大の閉じた殻
        for w in g['wheels']:
            if abs(c[0] - w[0]) < 0.12 and abs(c[1] + w[2]) < 0.15 and abs(c[2] - w[1]) < 0.12 and np.ptp(p[:, 0]) < 3 * g['tireR']:
                drop += comp
                break
    log('wheel shells removed: verts', len(drop))
    bmesh.ops.delete(bm, geom=drop, context='VERTS')
    measured = None
    if not drop:
        # ホイールが車体とつながっている: タイヤの外形を測り、その円筒の中の面を切り取る
        measured = measure_wheels(np_co(hi.data), g)
        cut = []
        for f in bm.faces:
            c = f.calc_center_median()
            for w in measured:
                if c.y * w['side'] > w['y0'] - 0.08 and math.hypot(c.x - w['x'], c.z - w['h']) < w['r'] + 0.010:
                    cut.append(f)
                    break
        log('wheels cut out of the body: faces', len(cut))
        bmesh.ops.delete(bm, geom=cut, context='FACES')
    json.dump(measured, open(os.path.join(work, 'wheels.json'), 'w'))
    bm.to_mesh(hi.data); bm.free()
    hi.data.update()
    activate(hi)
    bpy.ops.object.duplicate()
    low = bpy.context.view_layer.objects.active
    low.name = 'low'
    low.data = low.data.copy() if low.data.users > 1 else low.data
    mod = low.modifiers.new('dec', 'DECIMATE')
    mod.decimate_type = 'COLLAPSE'
    mod.ratio = TARGET_TRIS / len(hi.data.polygons)
    bpy.ops.object.modifier_apply(modifier='dec')
    log('decimate', len(hi.data.polygons), '->', len(low.data.polygons))
    me = low.data
    while me.uv_layers:
        me.uv_layers.remove(me.uv_layers[0])
    me.uv_layers.new(name='uv')
    # 床下とホイールハウスは別に展開して小さくする
    bm = bmesh.new(); bm.from_mesh(me)
    wh = g['wheels']; well_r = 1.114 * g['tireR']
    if measured:
        wh = np.array([[w['x'], w['h'], 0.0] for w in measured]); well_r = 1.114 * float(np.mean([w['r'] for w in measured]))
    hidden = []
    for f in bm.faces:
        c = f.calc_center_median()
        under = f.normal.z < -0.55 and c.z < 0.3
        well = any(math.hypot(c.x - w[0], c.z - w[1]) < well_r and 0.6 * g['half'] < abs(c.y) < 0.95 * g['half'] for w in wh)
        f.select = False
        hidden.append(under or well)
    bm.to_mesh(me); bm.free()
    hidden = np.array(hidden)
    activate(low)
    for part, flag in (('show', False), ('hide', True)):
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.mesh.select_mode(type='FACE')
        bpy.ops.mesh.select_all(action='DESELECT')
        bpy.ops.object.mode_set(mode='OBJECT')
        me.polygons.foreach_set('select', (hidden == flag))
        bpy.ops.object.mode_set(mode='EDIT')
        bpy.ops.uv.smart_project(angle_limit=math.radians(62), island_margin=0.0, area_weight=0.0, correct_aspect=True, scale_to_bounds=False)
        bpy.ops.object.mode_set(mode='OBJECT')
        log('unwrap', part, int((hidden == flag).sum()))
    # 2回の展開で縮尺がそろっていないので、面積比（UV/3D）をそろえてから、隠れる側だけ縮める
    uv = np.empty(len(me.loops) * 2, np.float32); me.uv_layers[0].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2).astype(np.float64)
    co = np_co(me)
    me.calc_loop_triangles()
    lt = np.empty(len(me.loop_triangles) * 3, np.int32); me.loop_triangles.foreach_get('loops', lt); lt = lt.reshape(-1, 3)
    tv = np.empty(len(me.loop_triangles) * 3, np.int32); me.loop_triangles.foreach_get('vertices', tv); tv = tv.reshape(-1, 3)
    tp = np.empty(len(me.loop_triangles), np.int32); me.loop_triangles.foreach_get('polygon_index', tp)
    a3 = np.linalg.norm(np.cross(co[tv[:, 1]] - co[tv[:, 0]], co[tv[:, 2]] - co[tv[:, 0]]), axis=1) / 2
    e1 = uv[lt[:, 1]] - uv[lt[:, 0]]; e2 = uv[lt[:, 2]] - uv[lt[:, 0]]
    a2 = np.abs(e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]) / 2
    th = hidden[tp]
    lp = np.empty(len(me.loops), np.int32)
    ps = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get('loop_start', ps)
    pn = np.empty(len(me.polygons), np.int32); me.polygons.foreach_get('loop_total', pn)
    lp = np.repeat(np.arange(len(me.polygons)), pn)
    lh = hidden[lp]
    k_show = math.sqrt(a3[~th].sum() / a2[~th].sum()); k_hide = math.sqrt(a3[th].sum() / a2[th].sum()) * LOW_SCALE
    uv[~lh] *= k_show; uv[lh] *= k_hide
    uv[lh] += [uv[~lh][:, 0].max() + 1.0, 0]          # 重ならない所へ
    me.uv_layers[0].data.foreach_set('uv', uv.astype(np.float32).ravel())
    # 面1〜2枚だけの小さな島が数千できる（軽量化で向きが乱れた面）。そのまま詰めると余白ばかり食うので、
    # 数ピクセルの升目に1つずつ置く（その面は、ほぼ1色になる）。
    bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table()
    L = bm.loops.layers.uv.active
    par = list(range(len(bm.faces)))

    def find(i):
        while par[i] != i:
            par[i] = par[par[i]]; i = par[i]
        return i
    for e in bm.edges:
        if len(e.link_loops) == 2:
            l1, l2 = e.link_loops
            if (l1[L].uv - l2.link_loop_next[L].uv).length < 1e-6 and (l1.link_loop_next[L].uv - l2[L].uv).length < 1e-6:
                par[find(l1.face.index)] = find(l2.face.index)
    root = np.array([find(i) for i in range(len(bm.faces))])
    farea = np.array([f.calc_area() for f in bm.faces])
    bm.free()
    isl_area = np.bincount(root, weights=farea, minlength=len(root))
    tiny_face = isl_area[root] < TINY_ISLAND
    tiny_roots = np.unique(root[tiny_face])
    log('islands', len(np.unique(root)), 'tiny', len(tiny_roots), 'tiny area %.3f of %.2f m2' % (farea[tiny_face].sum(), farea.sum()))
    me.polygons.foreach_set('select', ~tiny_face)
    bpy.ops.object.mode_set(mode='EDIT')
    bpy.ops.uv.select_all(action='SELECT')
    bpy.ops.uv.pack_islands(rotate=True, margin=0.0035, margin_method='SCALED', shape_method='CONCAVE')
    bpy.ops.object.mode_set(mode='OBJECT')
    uv = np.empty(len(me.loops) * 2, np.float32); me.uv_layers[0].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2).astype(np.float64)
    cols = TEX // TINY_CELL
    rows = -(-len(tiny_roots) // cols)
    strip = (rows * TINY_CELL + 12) / TEX
    lt_tiny = tiny_face[lp]
    q = uv[~lt_tiny]
    lo = q.min(0); span = np.ptp(q, axis=0)
    pad = 10 / TEX
    uv[~lt_tiny] = pad + (q - lo) / span * [1 - 2 * pad, 1 - strip - 2 * pad]     # 余りが出ないよう、枠いっぱいに広げる
    cell = {r: i for i, r in enumerate(tiny_roots)}
    lroot = root[lp]
    order = np.argsort(lroot[lt_tiny], kind='stable')
    idx = np.nonzero(lt_tiny)[0][order]
    keys = lroot[idx]
    start = np.r_[0, np.nonzero(np.diff(keys))[0] + 1, len(keys)]
    for a0, a1 in zip(start[:-1], start[1:]):
        ii = idx[a0:a1]
        q = uv[ii]
        lo = q.min(0); span = max(np.ptp(q, axis=0).max(), 1e-9)
        i = cell[keys[a0]]
        cx = (i % cols + 0.5) * TINY_CELL / TEX; cy = 1 - (i // cols + 0.5) * TINY_CELL / TEX - 2 / TEX
        uv[ii] = [cx, cy] + ((q - lo) / span - 0.5) * (TINY_FILL / TEX)
    me.uv_layers[0].data.foreach_set('uv', uv.astype(np.float32).ravel())
    log('uv range', uv.min(0).round(4), uv.max(0).round(4), 'strip px', round(strip * TEX))
    bpy.ops.object.shade_smooth()
    bpy.ops.wm.save_as_mainfile(filepath=path, compress=False)


def emit_material(name, build):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nt = mat.node_tree
    for n in list(nt.nodes):
        nt.nodes.remove(n)
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    em = nt.nodes.new('ShaderNodeEmission')
    nt.links.new(em.outputs[0], out.inputs[0])
    build(nt, em)
    return mat


def bake(low, hi, image, kind='EMIT', samples=4, margin=16):
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'; sc.cycles.device = 'CPU'; sc.cycles.samples = samples; sc.cycles.use_denoising = False
    b = sc.render.bake
    b.use_selected_to_active = hi is not None
    b.cage_extrusion = 0.012; b.max_ray_distance = 0.03
    b.margin = margin; b.margin_type = 'EXTEND'; b.use_clear = True
    b.target = 'IMAGE_TEXTURES'
    nt = low.data.materials[0].node_tree
    node = nt.nodes.get('target') or nt.nodes.new('ShaderNodeTexImage')
    node.name = 'target'; node.image = image
    for n in nt.nodes:
        n.select = False
    node.select = True; nt.nodes.active = node
    activate(low, [hi] if hi is not None else [])
    other = bpy.data.objects.get('hi')
    if other:
        other.hide_render = hi is None      # 陰影などを軽い側だけで焼くときは、重なっている元モデルを外す
    bpy.ops.object.bake(type=kind)
    w, h = image.size
    a = np.empty(w * h * 4, np.float32); image.pixels.foreach_get(a)
    return a.reshape(h, w, 4)[::-1].copy()      # 上の行が v=1


def stage_bake(data, low_path, work):
    bpy.ops.wm.open_mainfile(filepath=low_path)
    hi = bpy.data.objects['hi']; low = bpy.data.objects['low']
    imgs = {}
    for im in bpy.data.images:
        if im.size[0]:
            imgs[im.name] = im
    src = hi.data.materials[0]
    tex = {}
    for l in src.node_tree.links:
        if l.to_node.type == 'BSDF_PRINCIPLED' and l.to_socket.name == 'Base Color':
            tex['color'] = l.from_node.image
        if l.to_node.type == 'SEPARATE_COLOR':
            tex['orm'] = l.from_node.image
        if l.to_node.type == 'NORMAL_MAP':
            tex['normal'] = l.from_node.image
    log('textures', {k: v.name for k, v in tex.items()})

    def tex_emit(img, cs):
        def build(nt, em):
            t = nt.nodes.new('ShaderNodeTexImage'); t.image = img
            img.colorspace_settings.name = cs
            nt.links.new(t.outputs[0], em.inputs[0])
        return build

    def pos_emit(nt, em):
        geo = nt.nodes.new('ShaderNodeNewGeometry')
        nt.links.new(geo.outputs['Position'], em.inputs[0])

    low.data.materials.clear()
    low.data.materials.append(emit_material('low_pos', pos_emit))

    def target(name):
        im = bpy.data.images.new(name, TEX, TEX, alpha=False, float_buffer=True)
        im.colorspace_settings.name = 'Non-Color'
        return im

    res = {}
    res['pos'] = bake(low, None, target('t_pos'), samples=1)[..., :3]
    log('baked pos', res['pos'].min((0, 1)).round(3), res['pos'].max((0, 1)).round(3))
    hi.data.materials.clear(); hi.data.materials.append(emit_material('hi_color', tex_emit(tex['color'], 'sRGB')))
    res['color'] = bake(low, hi, target('t_color'), samples=6)[..., :3]      # リニア
    log('baked color')
    hi.data.materials.clear(); hi.data.materials.append(emit_material('hi_orm', tex_emit(tex['orm'], 'Non-Color')))
    res['orm'] = bake(low, hi, target('t_orm'), samples=4)[..., :3]
    log('baked orm')
    # 陰影（軽い側だけで計算）
    bpy.context.scene.world = bpy.data.worlds.new('w')
    ao_mat = bpy.data.materials.new('ao'); ao_mat.use_nodes = True
    low.data.materials.clear(); low.data.materials.append(ao_mat)
    res['ao'] = bake(low, None, target('t_ao'), kind='AO', samples=48)[..., 0]
    log('baked ao')
    for k, v in res.items():
        np.save(os.path.join(work, 'bake_%s.npy' % k), v.astype(np.float32))
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(work, 'baked.blend'), compress=False)


def smoothstep(a, b, x):
    t = np.clip((x - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def srgb(x):
    x = np.clip(x, 0, 1)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * x ** (1 / 2.4) - 0.055)


def blur(a, r):
    """箱ぼかしを3回（ガウスぼかしの近似）。"""
    if r < 1:
        return a
    for _ in range(3):
        for ax in (0, 1):
            c = np.cumsum(np.pad(a, [(r + 1, r) if i == ax else (0, 0) for i in range(a.ndim)], mode='edge'), axis=ax)
            n = a.shape[ax]
            hi = np.take(c, np.arange(2 * r + 1, 2 * r + 1 + n), axis=ax)
            lo = np.take(c, np.arange(0, n), axis=ax)
            a = (hi - lo) / (2 * r + 1)
    return a


def zone(data, pos_g, prefix, grow, exact=False):
    """ゲーム側の部品（名前が prefix で始まるもの。exact なら同じ名前のもの）の箱を grow だけ広げた範囲に入る画素。"""
    m = np.zeros(pos_g.shape[:2], bool)
    boxes = []
    for e in data['meshes']:
        if (e['key'] == prefix) if exact else e['key'].startswith(prefix):
            p = np.asarray(e['pos']).reshape(-1, 3)
            lo = p.min(0) - grow; hi = p.max(0) + grow
            boxes.append((lo, hi))
            m |= np.all((pos_g >= lo) & (pos_g <= hi), axis=-1)
    return m, boxes


def find_lamps(pos, red, mx, cell=0.005):
    back = (pos[..., 0] < -1.95) & (pos[..., 1] > 0.6) & (pos[..., 1] < 0.92) & (mx > 0.004)
    iy = np.clip(((pos[..., 1] - 0.6) / cell).astype(int), 0, 63)
    iz = np.clip(((pos[..., 2] + 1.0) / cell).astype(int), 0, 399)
    flat = (iy * 400 + iz)[back]
    n_all = np.bincount(flat, minlength=64 * 400).reshape(64, 400)
    n_red = np.bincount(flat, weights=(red[back] > 0.5), minlength=64 * 400).reshape(64, 400)
    occ = (n_red > 0.5 * np.maximum(n_all, 1)) & (n_all > 0)
    label = np.zeros(occ.shape, int)
    keep = np.zeros(occ.shape, bool)
    found = 0
    for y0, z0 in zip(*np.nonzero(occ)):
        if label[y0, z0]:
            continue
        found += 1
        st = [(y0, z0)]; label[y0, z0] = found; cells = []
        while st:
            y, z = st.pop(); cells.append((y, z))
            for dy, dz in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                a, b = y + dy, z + dz
                if 0 <= a < 64 and 0 <= b < 400 and occ[a, b] and not label[a, b]:
                    label[a, b] = found; st.append((a, b))
        c = np.array(cells)
        h = np.ptp(c[:, 0]) * cell; w = np.ptp(c[:, 1]) * cell
        if len(c) > 40 and h < 0.2 and w < 0.24 and c[:, 0].min() > 0 and c[:, 0].max() < 63:
            keep[c[:, 0], c[:, 1]] = True
            log('tail lamp: centre y %.3f z %.3f  size %.3f x %.3f' % (0.6 + c[:, 0].mean() * cell, -1.0 + c[:, 1].mean() * cell, h, w))
    grow = keep.copy()
    for dy, dz in ((1, 0), (-1, 0), (0, 1), (0, -1), (1, 1), (1, -1), (-1, 1), (-1, -1), (2, 0), (-2, 0), (0, 2), (0, -2)):
        grow |= np.roll(np.roll(keep, dy, 0), dz, 1)
    return back & grow[iy, iz]


def hue_of(col):
    """色相（0〜1）。"""
    r, g, b = col[..., 0], col[..., 1], col[..., 2]
    mx = col.max(-1); d = mx - col.min(-1) + 1e-9
    h = np.where(mx == r, ((g - b) / d) % 6, np.where(mx == g, (b - r) / d + 2, (r - g) / d + 4))
    return h / 6


def hue_dist(h, h0):
    d = np.abs(h - h0)
    return np.minimum(d, 1 - d) * 360


def find_plates(pos, col, nose, tail, skip, tight=False, plate_y=None):
    """Meshy が車体に描き込んだ白いナンバーの位置と向きを測り、絵は暗く塗りつぶす（ゲームのナンバーを重ねるため）。"""
    mn = col.min(-1)
    plates = {}
    white = (mn > 0.4) & (pos[..., 1] > (0.15 if tight else 0.2)) & (pos[..., 1] < (1.05 if tight else 0.62)) & ~skip
    boxes = {}
    if tight:
        white &= (col.max(-1) - mn < 0.15)          # 淡い色の塗装を白と取り違えない
    for name, sel in (('front', white & (pos[..., 0] > nose - 0.36)), ('rear', white & (pos[..., 0] < tail + 0.36) & (np.abs(pos[..., 2]) < 0.45) & (pos[..., 1] > 0.3))):      # 後ろはマフラーの先（白っぽい）を拾わない範囲で
        if sel.sum() < 200:
            continue
        q = pos[sel]
        box = plate_box(q) if tight else None
        if tight and box is None:
            # 見つからない: 決めた高さ（cfg の plateY、なければ標準の高さ）で、車体のいちばん外の面に立てる
            y0 = (plate_y or {}).get(name, 0.33 if name == 'front' else 0.42)
            reg = (np.abs(pos[..., 2]) < 0.17) & (np.abs(pos[..., 1] - y0) < 0.085) & ((pos[..., 0] > nose - 0.6) if name == 'front' else (pos[..., 0] < tail + 0.6))
            x = float(np.percentile(pos[reg][:, 0], 99.5 if name == 'front' else 0.5))
            plates[name] = {'pos': [round(x, 4), round(y0, 4), 0.0], 'n': [1.0 if name == 'front' else -1.0, 0.0, 0.0]}
            log('plate', name, 'not found: placed at', plates[name]['pos'])
            near = (np.abs(pos[..., 2]) < 0.3) & (np.abs(pos[..., 1] - y0) < 0.1) & (np.abs(pos[..., 0] - x) < 0.15)
            ring = (np.abs(pos[..., 2]) < 0.36) & (np.abs(pos[..., 1] - y0) < 0.16) & (np.abs(pos[..., 0] - x) < 0.15) & ~near
            boxes[name] = (near & (mn > 0.4) & (col.max(-1) - mn < 0.15), ring)
            col = np.where(boxes[name][0][..., None], 0.012, col)
            continue
        if box:
            (z0, z1), (y0, y1) = box
            q = q[(q[:, 2] > z0) & (q[:, 2] < z1) & (q[:, 1] > y0) & (q[:, 1] < y1)]
            q = q[np.abs(q[:, 0] - np.median(q[:, 0])) < 0.08]
        c = np.median(q, axis=0)
        q = q[np.linalg.norm(q - c, axis=1) < 0.22]
        c = (np.percentile(q, 2, axis=0) + np.percentile(q, 98, axis=0)) / 2
        u, sv, vt = np.linalg.svd(q - q.mean(0), full_matrices=False)
        n = vt[2] * (1 if (vt[2][0] > 0) == (name == 'front') else -1)
        if tight:
            ny_ = float(np.clip(n[1], -0.2, 0.2)) if abs(n[0]) > 0.5 else 0.0      # 傾きは上下 ±12° ほどまで（寝た面に付いていたら、板はまっすぐ立てる）
            n = np.array([(1 if name == 'front' else -1) * math.sqrt(1 - ny_ * ny_), ny_, 0.0])
        c = c + n * float(np.percentile((q - c) @ n, 95))
        size = [float(np.percentile(q @ vt[0], 98) - np.percentile(q @ vt[0], 2)), float(np.percentile(q @ vt[1], 98) - np.percentile(q @ vt[1], 2))]
        if tight:
            # 板が車体に埋まらないよう、板の大きさの範囲でいちばん外にある面まで出す
            rect = (np.abs(pos[..., 2] - c[2]) < 0.175) & (np.abs(pos[..., 1] - c[1]) < 0.09) & (np.abs(pos[..., 0] - c[0]) < 0.2)
            c = c + n * float(np.percentile((pos[rect] - c) @ n, 99.5))
        plates[name] = {'pos': [round(float(v), 4) for v in c], 'n': [round(float(v), 4) for v in n]}
        log('plate', name, plates[name], 'size', np.round(size, 3))
        near = np.linalg.norm(pos - c, axis=-1) < 0.24
        if box:
            near = (pos[..., 2] > z0 - 0.02) & (pos[..., 2] < z1 + 0.02) & (pos[..., 1] > y0 - 0.02) & (pos[..., 1] < y1 + 0.02) & (np.abs(pos[..., 0] - c[0]) < 0.12)
            ring = (pos[..., 2] > z0 - 0.08) & (pos[..., 2] < z1 + 0.08) & (pos[..., 1] > y0 - 0.08) & (pos[..., 1] < y1 + 0.08) & (np.abs(pos[..., 0] - c[0]) < 0.15) & ~near
            boxes[name] = (near, ring)
        col = np.where((near & (mn > 0.12))[..., None], 0.012, col)
    return (plates, col, boxes) if tight else (plates, col)


def plate_box(q, cell=0.01):
    """白い画素（正面から見た 横 × 高さ）の中から、車の中心線上にあるナンバー大の長方形を探す。戻り値 ((横0, 横1), (高さ0, 高さ1))。"""
    nz, ny = int(1.2 / cell), int(1.1 / cell)
    iz = ((q[:, 2] + 0.6) / cell).astype(int); iy = (q[:, 1] / cell).astype(int)
    ok = (iz >= 0) & (iz < nz) & (iy >= 0) & (iy < ny)
    grid = np.zeros((ny, nz), int)
    np.add.at(grid, (iy[ok], iz[ok]), 1)
    occ = grid >= max(2, 0.3 * np.median(grid[grid > 0])) if (grid > 0).any() else grid > 0
    mid = nz // 2
    runs = []
    for y in range(ny):
        row = occ[y]
        seed = [c for c in range(mid - 4, mid + 5) if row[c]]
        if not seed:
            runs.append(None); continue
        a = b = seed[len(seed) // 2]
        while a > 0 and (row[a - 1] or (a > 1 and row[a - 2])): a -= 1
        while b < nz - 1 and (row[b + 1] or (b < nz - 2 and row[b + 2])): b += 1
        w = (b - a + 1) * cell
        runs.append((a, b) if 0.2 < w < 0.72 else None)
    best = None; y = 0
    while y < ny:
        if runs[y] is None:
            y += 1; continue
        y1 = y
        while y1 + 1 < ny and (runs[y1 + 1] is not None or (y1 + 2 < ny and runs[y1 + 2] is not None)): y1 += 1
        rows = [r for r in runs[y:y1 + 1] if r is not None]
        h = (y1 - y + 1) * cell
        if 0.08 < h < 0.28 and (best is None or len(rows) > best[0]):
            best = (len(rows), y, y1, int(np.median([r[0] for r in rows])), int(np.median([r[1] for r in rows])))
        y = y1 + 1
    if best is None:
        return None
    _, ya, yb, a, b = best
    return ((a * cell - 0.6, (b + 1) * cell - 0.6), (ya * cell, (yb + 1) * cell))


def masks_auto(pos, col, g, cfg):
    """おまかせ: 塗装・灯火・窓を、Meshy の色そのものから見つける（ゲーム側に同じ形の車体がない車）。"""
    nose, tail = g['nose'], g['tail']
    mx = col.max(-1); mn = col.min(-1)
    sat = (mx - mn) / (mx + 1e-5)
    hue = hue_of(col)
    # 塗装の色相: 鮮やかな画素でいちばん多い色
    hist = np.bincount((hue * 72).astype(int).ravel() % 72, weights=(sat * mx * (sat > 0.5) * (pos[..., 1] > 0.3)).ravel(), minlength=72)
    h0 = (np.argmax(hist) + 0.5) / 72
    log('paint hue %.0f deg' % (h0 * 360))
    if cfg.get('paintHue') is not None:
        h0 = cfg['paintHue'] / 360
    pt = cfg.get('paintTol', [34, 20]); rt = cfg.get('redTol', [24, 12]); ps = cfg.get('paintSat', [0.25, 0.5])
    assert cfg.get('tailZones') or hue_dist(np.array(h0), 0.0) > rt[0] + pt[1], '塗装が赤に近すぎて、テールランプと見分けられない（cfg の paintTol / redTol を狭める）'
    tone = smoothstep(pt[0], pt[1], hue_dist(hue, h0))
    # ---- 灯火
    red = smoothstep(rt[0], rt[1], hue_dist(hue, cfg.get('redHue', 0) / 360)) * smoothstep(0.45, 0.7, sat) * smoothstep(0.02, 0.06, mx)
    uni = bool(g.get('uniform')); roof = g['roof']       # 等倍モードの既定値は、車の高さに対する割合で決める
    em_tail = red * ((pos[..., 0] < tail + cfg.get('tailDepth', 0.5)) & (pos[..., 1] > (0.3 * roof if uni else 0.4)))
    if cfg.get('tailZones'):
        # 塗装が赤に近い車: テールランプの場所を、後ろ姿の 横 × 高さ の枠（左右対称）で指定する。枠の中の、塗装より暗い画素がランプ
        inz = np.zeros(mx.shape, bool)
        for z0, z1, y0, y1 in cfg['tailZones']:
            inz |= (np.abs(pos[..., 2]) > z0) & (np.abs(pos[..., 2]) < z1) & (pos[..., 1] > y0) & (pos[..., 1] < y1)
        ref_v = np.percentile(mx[(tone > 0.9) & (sat > 0.5)], 60)
        em_tail = (inz & (pos[..., 0] < tail + cfg.get('tailDepth', 0.5))) * smoothstep(0.75, 0.55, mx / ref_v) * smoothstep(0.02, 0.06, mx)
    z_tail = em_tail > 0.3
    hy = cfg.get('headY', [0.36 * roof, 0.62 * roof] if uni else [0.5, 0.95])
    bright = smoothstep(0.10, 0.35, mn)
    z_head0 = (pos[..., 0] > nose - cfg.get('headDepth', 0.4 if uni else 0.3)) & (pos[..., 1] > hy[0]) & (pos[..., 1] < hy[1])
    if cfg.get('headZ'):                       # ヘッドライトの横の範囲（中央のメッキのバーなどを拾わないため）
        z_head0 &= (np.abs(pos[..., 2]) > cfg['headZ'][0]) & (np.abs(pos[..., 2]) < cfg['headZ'][1])
    pboxes = {}
    if uni:
        plates, col, pboxes = find_plates(pos, col, nose, tail, np.zeros(mx.shape, bool), tight=True, plate_y=cfg.get('plateY'))
    else:
        plates, col = find_plates(pos, col, nose, tail, np.zeros(mx.shape, bool))
    mx = col.max(-1); mn = col.min(-1)
    # ---- 塗装: 塗装の色相の画素 ＋ 塗装に囲まれた白っぽい照り返し（Meshy が焼き込んだ光）
    paint = tone * smoothstep(ps[0], ps[1], sat) * smoothstep(0.012, 0.035, mx)
    around = blur(paint, 10)
    glare = smoothstep(0.5, 0.7, around) * smoothstep(0.2, 0.4, mx) * np.maximum(tone, smoothstep(0.3, 0.15, sat))
    for pl in plates.values():
        glare = glare * (np.linalg.norm(pos - np.array(pl['pos']), axis=-1) > 0.26)
    paint = np.clip(np.maximum(paint, glare) * ~z_tail, 0, 1)
    # ナンバーの台座: まわりが塗装なら、台座も塗装の色にする（ゲームのナンバーより大きい台座が黒い板に見えないように）
    for name, (near, ring) in pboxes.items():
        if ring.sum() > 50 and paint[ring].mean() > 0.6:
            col = np.where(near[..., None], np.median(col[ring & (paint > 0.9)], axis=0), col)
            paint = np.where(near, 1.0, paint)
            log('plate', name, 'mount painted')
    mx = col.max(-1); mn = col.min(-1)
    bright = smoothstep(0.10, 0.35, mn)          # ナンバーを塗りつぶした後の色で測り直す
    em_head = z_head0 * bright * (1 - paint) * (mx - mn < 0.12)
    z_head = em_head > 0.3
    # ---- 窓: 窓の高さにある、暗くて色味のない画素（黒いピラーやパネルも含む。つやのある黒として扱う）
    high = pos[..., 1] > cfg.get('glassY', 0.62 * roof if uni else 0.95)
    glass = blur(((mx < 0.14) & (mx - mn < 0.05) & high).astype(float), 2) * (1 - paint)
    # 窓の中の、色のついた暗いしみ（Meshy が描き込んだ室内の影）も窓にする: まわりが窓で、暗く、塗装でない画素
    inside = smoothstep(0.35, 0.6, blur(glass, 14)) * smoothstep(0.34, 0.2, mx) * high
    if uni:
        inside = np.maximum(inside, smoothstep(0.7, 0.85, blur(glass, 14)) * high)     # 窓にすっかり囲まれた明るい筋（描き込まれた映り込み）も窓にする
    glass = np.clip(np.maximum(glass, inside * (1 - paint)), 0, 1)

    def boxes(mask, grow):
        out = []
        for sgn in (1, -1):
            q = pos[mask & (pos[..., 2] * sgn > 0)]
            if len(q) > 50:
                out.append((np.percentile(q, 0.5, axis=0) - grow, np.percentile(q, 99.5, axis=0) + grow))
        return out
    return {'paint': paint, 'glass': glass, 'em_head': em_head, 'em_tail': em_tail, 'z_head': z_head.astype(float), 'head_boxes': boxes(z_head, 0.03),
            'tail_boxes': boxes(z_tail, 0.03), 'plates': plates, 'col': col, 'value': mx}


def end_view(pos, col, g, path, front=False):
    """後ろ姿（front=True なら前）の絵（10cm の方眼つき）。マフラーの先やランプの位置を読み取って cfg に書くためのもの。"""
    from PIL import Image, ImageDraw
    near = (pos[..., 0] > g['nose'] - 0.45) if front else (pos[..., 0] < g['tail'] + 0.3)
    sel = near & (pos[..., 1] < 0.8) & (pos[..., 1] > 0) & (np.abs(pos[..., 2]) < 1.0)
    q = pos[sel]; c = srgb(col[sel])
    o = np.argsort(q[:, 0] if front else -q[:, 0])                     # 奥から先に描く（端に近い面が上に来る）
    q = q[o]; c = c[o]
    K = 700
    im = np.full((int(0.8 * K), 2 * K, 3), 0.25)
    u = np.clip(((q[:, 2] + 1.0) * K).astype(int), 0, 2 * K - 1); v = np.clip(((0.8 - q[:, 1]) * K).astype(int), 0, int(0.8 * K) - 1)
    for du in (0, 1):
        for dv in (0, 1):
            im[np.clip(v + dv, 0, im.shape[0] - 1), np.clip(u + du, 0, im.shape[1] - 1)] = c
    img = Image.fromarray((np.clip(im, 0, 1) * 255).astype(np.uint8)); d = ImageDraw.Draw(img)
    for i in range(-10, 11):
        x = int((i / 10 + 1.0) * K); d.line([(x, 0), (x, img.size[1])], fill=(255, 255, 0) if i % 5 == 0 else (110, 110, 60)); d.text((x + 2, 2), '%.1f' % (i / 10), fill=(255, 255, 0))
    for j in range(0, 9):
        y = int((0.8 - j / 10) * K); d.line([(0, y), (img.size[0], y)], fill=(110, 110, 60)); d.text((2, y - 11), '%.1f' % (j / 10), fill=(255, 255, 0))
    img.save(path)


def stage_export(data, work, dst, cfg=None):
    bpy.ops.wm.open_mainfile(filepath=os.path.join(work, 'baked.blend'))
    low = bpy.data.objects['low']; me = low.data
    posb = np.load(os.path.join(work, 'bake_pos.npy')).astype(np.float64)
    col = np.clip(np.load(os.path.join(work, 'bake_color.npy')).astype(np.float64), 0, 1)
    orm = np.clip(np.load(os.path.join(work, 'bake_orm.npy')).astype(np.float64), 0, 1)
    ao = np.clip(np.load(os.path.join(work, 'bake_ao.npy')).astype(np.float64), 0, 1)
    pos = np.stack([posb[..., 0], posb[..., 2], -posb[..., 1]], -1)          # ゲーム座標（x 前、y 上、z 横）
    r, g, b = col[..., 0], col[..., 1], col[..., 2]
    mx = col.max(-1); mn = col.min(-1)
    anchors = anchors_of(data, work)
    if cfg is not None:
        end_view(pos, col, anchors, os.path.join(work, 'rear.png'))
        end_view(pos, col, anchors, os.path.join(work, 'front.png'), front=True)
    auto = masks_auto(pos, col, anchors, cfg) if cfg is not None else None
    if auto:
        paint, glass, em_head, em_tail, z_head = auto['paint'], auto['glass'], auto['em_head'], auto['em_tail'], auto['z_head']
        head_boxes, tail_boxes, plates, col = auto['head_boxes'], auto['tail_boxes'], auto['plates'], auto['col']
        r = auto['value']               # 塗装の明るさ（いちばん強い色の成分）
        mx = col.max(-1); mn = col.min(-1)
        return finish_export(data, work, dst, cfg, me, low, posb, col, orm, ao, paint, glass, em_head, em_tail, z_head, head_boxes, tail_boxes, plates, r)

    # ---- 塗装: 赤い画素。ただしテールランプ・反射板のあたりは除く
    red = smoothstep(0.3, 0.6, (r - 2.0 * np.maximum(g, b)) / (r + 1e-5)) * smoothstep(0.012, 0.035, r)
    # テールランプ: 後ろ姿（高さ × 横の升目）の上で赤い画素のかたまりを探し、ランプ大のものだけを選ぶ
    # （パネルの上下にある塗装は、大きなかたまりになるので外れる）。
    z_tail = find_lamps(pos, red, mx)
    tail_boxes = [(np.array([-9, 0.6, -1.0]), np.array([-1.95, 0.92, 1.0]))] if z_tail.any() else []
    z_refl, _ = zone(data, pos, 'reflector', np.array([0.08, 0.02, 0.02]))
    z_stop, _ = zone(data, pos, 'tail', np.array([0.03, 0.03, 0.03]), exact=True)      # ハイマウントストップランプ
    z_head, head_boxes = zone(data, pos, 'lamp:head', np.array([0.06, 0.03, 0.03]))
    not_paint = z_tail | z_refl | z_stop
    paint = red * ~not_paint
    # ---- ナンバー: Meshy が車体に描き込んだ白い板。ゲームのナンバーをその位置に重ねるので、位置と向きを測り、絵は暗く塗りつぶす。
    plates, col = find_plates(pos, col, anchors['nose'], anchors['tail'], z_head)
    r, g, b = col[..., 0], col[..., 1], col[..., 2]
    mx = col.max(-1); mn = col.min(-1)
    # ---- ガラス: ゲームの窓の近くにある、暗くて色味のない画素
    gl = [m for m in data['meshes'] if m['body'] and m['key'] == 'glassClear'][0]
    gco = [Vector(v) for v in S.g2b(gl['pos'])]
    gtri = [tuple(int(i) for i in t) for t in np.asarray(gl['idx']).reshape(-1, 3)]
    bvh = BVHTree.FromPolygons(gco, gtri)
    step = TEX // 512
    small = posb[step // 2::step, step // 2::step]
    dist = np.array([bvh.find_nearest(Vector(q))[3] for q in small.reshape(-1, 3)]).reshape(small.shape[:2])
    near = np.kron(dist < 0.05, np.ones((step, step))) > 0
    glass = blur((near & (mx < 0.14) & (mx - mn < 0.05) & (pos[..., 1] > 0.6)).astype(float), 2)
    glass = glass * (1 - paint)
    # ---- 灯火: 点灯させる画素
    em_head = z_head * smoothstep(0.10, 0.35, mn)
    em_tail = z_tail * red
    return finish_export(data, work, dst, cfg, me, low, posb, col, orm, ao, paint, glass, em_head, em_tail, z_head, head_boxes, tail_boxes, plates, r)


def finish_export(data, work, dst, cfg, me, low, posb, col, orm, ao, paint, glass, em_head, em_tail, z_head, head_boxes, tail_boxes, plates, r):
    from PIL import Image
    import io
    mx = col.max(-1)
    log('paint %.1f%%  glass %.1f%%  head %.2f%%  tail %.2f%% of atlas' % tuple(100 * x.mean() for x in (paint, glass, em_head, em_tail)))

    # ---- 色: 塗装は「明るさ」だけを残し（実行時に塗装色を掛ける）、ほかは Meshy の色のまま。陰影を軽く掛ける。
    ref = np.percentile(r[paint > 0.9], 85)
    shade = np.clip(r / ref, 0, 1) ** 0.7
    aof = 1 - AO_MIX * (1 - blur(ao, 1))
    base = col * (1 - paint[..., None]) + shade[..., None] * paint[..., None]
    base = base * (1 - 0.45 * glass[..., None])                 # ガラスは少し沈める
    if cfg is not None and glass.max() > 0.5:
        # Meshy が窓に描き込んだ室内の影はまだらに見えるので、窓の平均の色へ寄せる
        gmean = (base * glass[..., None]).sum((0, 1)) / glass.sum()
        k = cfg.get('glassFlat', 0.8) * glass[..., None]
        base = base * (1 - k) + gmean * k
    base = srgb(base * aof[..., None])
    # ---- 材質: R = クリア塗装（塗装・ガラス・ランプのレンズ）、G = 粗さ、B = 金属感
    lens = np.maximum(z_head * smoothstep(0.03, 0.1, mx), em_tail)
    coat = np.clip(paint + glass + lens, 0, 1)
    rough = np.clip(orm[..., 1], 0.3, 1.0)
    metal = orm[..., 2] * 0.5
    rough = rough * (1 - coat) + (PAINT_ROUGH * paint + 0.05 * glass + 0.12 * lens * (1 - paint) * (1 - glass)) / np.maximum(paint + glass + lens * (1 - paint) * (1 - glass), 1e-6) * coat
    metal = metal * (1 - coat) + PAINT_METAL * paint
    mat = np.stack([coat, rough, metal], -1)
    aux = np.stack([paint, em_head, em_tail], -1)

    def to_img(a, size):
        im = Image.fromarray((np.clip(a, 0, 1) * 255 + 0.5).astype(np.uint8))
        return im if size == TEX else im.resize((size, size), Image.LANCZOS)

    def enc(im, fmt, **kw):
        f = io.BytesIO(); im.save(f, fmt, **kw); return f.getvalue()
    files = {
        'base': enc(to_img(base, TEX), 'JPEG', quality=88, subsampling=0),
        'mat': enc(to_img(mat, TEX // 2), 'JPEG', quality=88, subsampling=0),
        'aux': enc(to_img(aux, TEX // 2), 'PNG', optimize=True),
    }
    for k, v in files.items():
        log('texture', k, len(v) // 1024, 'KB')
        open(os.path.join(work, 'tex_%s.%s' % (k, 'png' if k == 'aux' else 'jpg')), 'wb').write(v)

    # ---- 形: 頂点（UV の切れ目で分ける）、法線、灯火ごとの組分け
    me.calc_loop_triangles()
    nt = len(me.loop_triangles)
    tl = np.empty(nt * 3, np.int32); me.loop_triangles.foreach_get('loops', tl)
    tv = np.empty(nt * 3, np.int32); me.loop_triangles.foreach_get('vertices', tv)
    uv = np.empty(len(me.loops) * 2, np.float32); me.uv_layers[0].data.foreach_get('uv', uv); uv = uv.reshape(-1, 2)
    co = np_co(me)
    nor = np.empty(len(me.vertices) * 3, np.float32); me.vertex_normals.foreach_get('vector', nor); nor = nor.reshape(-1, 3).astype(np.float64)
    # 面のでこぼこを法線だけならす（となりの頂点と平均）
    ev = np.empty(len(me.edges) * 2, np.int32); me.edges.foreach_get('vertices', ev); ev = ev.reshape(-1, 2)
    # 向きが大きく違うとなり（折れ目の向こう側）は混ぜないので、角は丸まらない。
    c0 = math.cos(math.radians(NORMAL_CREASE))
    for _ in range(NORMAL_SMOOTH if cfg is None else cfg.get('normalSmooth', 90)):
        w = np.clip(((nor[ev[:, 0]] * nor[ev[:, 1]]).sum(1) - c0) / (1 - c0), 0, 1)[:, None] ** 2
        acc = nor.copy()
        np.add.at(acc, ev[:, 0], nor[ev[:, 1]] * w); np.add.at(acc, ev[:, 1], nor[ev[:, 0]] * w)
        nor = acc / np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-9)
    # 窓ガラスは、Meshy の面が波打っていると映り込みがまだらになる。ガラスどうしの間だけ、さらに強くならす。
    luv = np.zeros((len(co), 2)); luv[tv] = uv[tl]
    gx = np.clip((luv[:, 0] * TEX).astype(int), 0, TEX - 1); gy = np.clip(((1 - luv[:, 1]) * TEX).astype(int), 0, TEX - 1)
    vglass = glass[gy, gx] > 0.5
    ge = ev[vglass[ev[:, 0]] & vglass[ev[:, 1]]]
    for _ in range(GLASS_SMOOTH if cfg is None else cfg.get('glassSmooth', 400)):
        acc = nor.copy()
        np.add.at(acc, ge[:, 0], nor[ge[:, 1]]); np.add.at(acc, ge[:, 1], nor[ge[:, 0]])
        nor = acc / np.maximum(np.linalg.norm(acc, axis=1, keepdims=True), 1e-9)
    log('glass vertices', int(vglass.sum()))
    # ゲームの車体に近い所は、ゲーム側のなめらかな法線へ寄せる（映り込みがきれいになる）
    if GAME_NORMALS and cfg is None:
        ref_n = S.NormalRef(data)
        moved = 0
        for i in range(len(co)):
            p = Vector(co[i])
            hit = ref_n.bvh.find_nearest(p)
            if hit[0] is None or hit[3] > 0.075:
                continue
            gn = ref_n.at(p)
            if gn is None:
                continue
            gn = np.array(gn)
            d = float(np.dot(gn, nor[i]))
            w = float(smoothstep(0.075, 0.045, hit[3]) * smoothstep(0.35, 0.65, d))
            if vglass[i]:
                w *= 0.5          # ガラスは Meshy の面の向きも半分残す（窓の位置がゲームの車体と少し違うため）
            if w > 0:
                v = nor[i] * (1 - w) + gn * w
                nor[i] = v / np.linalg.norm(v); moved += 1
        log('normals blended toward game body:', moved, 'of', len(co))
    key = np.unique(np.concatenate([tv[:, None].astype(np.float64), np.round(uv[tl].astype(np.float64) * 65535)], 1), axis=0, return_inverse=True)
    uniq, inv = key
    vid = uniq[:, 0].astype(np.int64)
    P = S.b2g(co[vid]); N = S.b2g(nor[vid]); UV = uniq[:, 1:] / 65535
    tri = inv.reshape(-1, 3)
    cen = P[tri].mean(1)

    def in_boxes(boxes):
        m = np.zeros(len(cen), bool)
        for lo, hi in boxes:
            m |= np.all((cen >= lo) & (cen <= hi), axis=1)
        return m
    is_head = in_boxes(head_boxes); is_tail = in_boxes(tail_boxes) & ~is_head if tail_boxes else np.zeros(len(cen), bool)
    out = S.Out()
    box = (P.min(0), P.max(0))
    for name, sel in (('meshy', ~is_head & ~is_tail), ('meshy:head', is_head), ('meshy:tail', is_tail)):
        t = tri[sel]
        if not len(t):
            continue
        used, ti = np.unique(t, return_inverse=True)
        out.add(name, P[used], N[used], ti.reshape(-1), uv=UV[used], box=box)
        log('mesh', name, 'verts', len(used), 'tris', len(t))
    meta = {'id': data['id'], 'kind': 'meshy', 'tex': TEX, 'plates': plates}
    wheels = json.load(open(os.path.join(work, 'wheels.json'))) if os.path.exists(os.path.join(work, 'wheels.json')) else None
    if wheels:
        # 形から測ったホイールの位置（ゲームのホイールをここに置く）: [x, 高さ, 横（中心）, 半径, 幅]
        meta['wheels'] = [[round(v, 4) for v in (w['x'], w['h'], -w['side'] * (w['y0'] + w['y1']) / 2, w['r'], w['y1'] - w['y0'])] for w in wheels]
    if cfg and cfg.get('uniform') and wheels:
        # エアロ（リップ・サイドステップ）を車体に沿わせるための寸法: 敷居の横位置と下端、鼻先の位置・下端・幅
        xf = max(w['x'] for w in wheels); xr = min(w['x'] for w in wheels); R = float(np.mean([w['r'] for w in wheels]))
        mid = (P[:, 0] > xr + R + 0.15) & (P[:, 0] < xf - R - 0.15)
        sill = float(np.percentile(np.abs(P[mid & (P[:, 1] > 0.12) & (P[:, 1] < 0.32)][:, 2]), 98))
        edge = P[mid & (np.abs(P[:, 2]) > sill - 0.06) & (P[:, 1] < 0.4)]
        nose = P[(P[:, 1] < 0.4) & (P[:, 0] > P[:, 0].max() - 0.2)]
        meta['fit'] = {'x0': round(float(P[:, 0].min()), 4), 'x1': round(float(P[:, 0].max()), 4), 'half': round(float(np.abs(P[P[:, 1] < 0.55 * P[:, 1].max()][:, 2]).max()), 4), 'sill': round(sill, 4), 'sillH': round(float(np.percentile(edge[:, 1], 3)), 4), 'nose': round(float(nose[:, 0].max()), 4),
                       'noseH': round(float(np.percentile(nose[:, 1], 3)), 4), 'frontW': round(float(np.percentile(np.abs(nose[:, 2]), 97)), 4)}
        # リップは鼻先の「下の縁」に付ける。バンパーより下が引っ込んでいる車で、板だけ前へ飛び出さないように
        low = P[(P[:, 1] < meta['fit']['noseH'] + 0.05) & (P[:, 0] > P[:, 0].max() - 0.45)]
        lip_x = float(np.percentile(low[:, 0], 99.5))
        lip_w = float(np.percentile(np.abs(low[low[:, 0] > lip_x - 0.10][:, 2]), 95))
        meta['fit']['lipX'] = round(lip_x, 4); meta['fit']['lipW'] = round(lip_w, 4)
        # 上から見た鼻先の下の縁の形（[横, 前後] を中心から外へ）。リップをこの曲線に沿わせる
        prof = []
        for z in np.linspace(0, lip_w, 9):
            band = low[np.abs(np.abs(low[:, 2]) - z) < 0.035]
            if len(band) < 8: break
            x = float(np.percentile(band[:, 0], 99))
            if x < lip_x - 0.32: break
            prof.append([round(float(z), 4), round(x, 4)])
        for k in range(1, len(prof)): prof[k][1] = min(prof[k][1], prof[k - 1][1] + 0.01)      # 外へ行くほど前へ出ることはない
        meta['fit']['lipProf'] = prof
        log('fit', meta['fit'])
    if cfg and cfg.get('exhaust'):
        # マフラーの先の位置 [x, 高さ, 横, 半径]（ゲームのマフラーをここに重ねる）。cfg に [高さ, 横, 半径] だけ書いた場合、x は車体から測る
        ex = []
        for e in cfg['exhaust']:
            if len(e) == 3:
                h, lat, r = e
                nearv = P[(np.abs(P[:, 1] - h) < r * 1.3) & (np.abs(P[:, 2] - lat) < r * 1.3) & (P[:, 0] < 0)]
                e = [round(float(np.percentile(nearv[:, 0], 2)) + 0.02, 4), h, lat, r]
            ex.append(e)
        meta['exhaust'] = ex
        log('exhaust', ex)
    size, head = out.write(dst, meta, files=files,
                           note='tools/meshy/prepare.py が Meshy の車体から作ったデータ')
    log('wrote', dst, size // 1024, 'KB (file %d KB)' % (os.path.getsize(dst) // 1024))


def main():
    argv = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    glb, src, dst = argv[:3]
    work = argv[argv.index('--work') + 1] if '--work' in argv else os.path.join(os.path.dirname(dst), '.meshy-work')
    start = argv[argv.index('--from') + 1] if '--from' in argv else 'align'
    os.makedirs(work, exist_ok=True)
    data = json.load(open(src))
    cfg = json.load(open(argv[argv.index('--cfg') + 1])) if '--cfg' in argv else None
    order = ['align', 'low', 'bake', 'export']
    at = order.index(start)
    if at <= 0:
        stage_align(glb, data, os.path.join(work, 'hi.blend'), work, cfg)
    if at <= 1:
        stage_low(data, os.path.join(work, 'hi.blend'), os.path.join(work, 'low.blend'), work)
    if at <= 2:
        stage_bake(data, os.path.join(work, 'low.blend'), work)
    stage_export(data, work, dst, cfg)


if __name__ == '__main__':
    main()
