# Blender で車体を作り込む（bpy モジュールで実行。Blender 5.x）
#
#   python tools/sculpt/sculpt.py <入力 JSON> <出力 .js> [--render 画像.png]
#   blender -b -P tools/sculpt/sculpt.py -- <入力 JSON> <出力 .js>      （Blender 本体から動かす場合）
#
# 入力は tools/sculpt/export.cjs が書き出した「自動生成の車体」。ここで
#   1. 車体の面を1枚のメッシュにまとめる
#   2. ガラスを一段落とし込み、まわりに黒いゴム枠を作る
#   3. グリル・ダクト・ライトの位置を実際に掘り込む（ブーリアン）。ライトには透明なレンズをかぶせる
#   4. 陰影（アンビエントオクルージョン）を Cycles で頂点カラーに焼き込む
# を行い、ゲームが読む小さなバイナリ（base64 を包んだ JS モジュール）にして書き出す。
#
# 座標：ゲームは x = 前, y = 上, z = 横。Blender は Z が上なので (x, y, z) → (x, -z, y) に置き換える。
import sys, json, struct, base64, math, time
import numpy as np
import bpy, bmesh
from mathutils import Vector
from mathutils.bvhtree import BVHTree
from mathutils.kdtree import KDTree
from mathutils.interpolate import poly_3d_calc

GLASS_INSET = 0.013      # ゴム枠の幅
GLASS_DEPTH = 0.006      # ガラスの落とし込み
GROOVE_W = 0.0054        # パネルの継ぎ目の溝の幅
GROOVE_D = 0.007         # 溝の深さ
GROOVE_STEP = 0.01       # 溝の線を面に沿わせるときの刻み（このあと、まっすぐな所は間引く）
AO_DISTANCE = 0.55       # 陰影を拾う距離（m）
AO_SAMPLES = 96
WELD = 3e-4              # これより近い頂点は1つにまとめる（鼻先など、断面が1点に集まる所）
POCKET_MARGIN = 0.008    # 継ぎ目の溝は、掘り込みの縁からこの距離より内側には作らない

BODY_KEYS = ['paint', 'hood', 'glassClear', 'trim', 'rubber', 'pocket', 'groove', 'TMP']
AO_KEYS = {'paintDS', 'interior', 'seat'}          # 車体以外で陰影を焼く部品


def g2b(a):
    a = np.asarray(a, dtype=np.float64).reshape(-1, 3)
    return np.stack([a[:, 0], -a[:, 2], a[:, 1]], axis=1)


def b2g(a):
    a = np.asarray(a, dtype=np.float64).reshape(-1, 3)
    return np.stack([a[:, 0], a[:, 2], -a[:, 1]], axis=1)


def reset_scene():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    sc = bpy.context.scene
    sc.render.engine = 'CYCLES'
    sc.cycles.device = 'CPU'
    return sc


def new_object(name, verts, faces, mat_index=None, n_slots=0):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in verts], [], [tuple(f) for f in faces])
    for i in range(n_slots):
        me.materials.append(bpy.data.materials.get(BODY_KEYS[i]) or bpy.data.materials.new(BODY_KEYS[i]))
    if mat_index is not None:
        me.polygons.foreach_set('material_index', np.asarray(mat_index, dtype=np.int32))
    me.update()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    return ob


# ---------------------------------------------------------------- 車体

def build_body(data):
    """車体の4つの面（塗装・ボンネット・ガラス・黒い部分）を1枚のメッシュにまとめる。"""
    parts = [m for m in data['meshes'] if m['body']]
    pos = g2b(parts[0]['pos'])
    faces, mats = [], []
    for m in parts:
        assert len(m['pos']) == len(parts[0]['pos'])
        idx = np.asarray(m['idx']).reshape(-1, 3)
        faces += idx.tolist()
        mats += [BODY_KEYS.index(m['key'])] * len(idx)
    ob = new_object('body', pos, faces, mats, len(BODY_KEYS))
    bm = bmesh.new(); bm.from_mesh(ob.data)
    loose = [v for v in bm.verts if not v.link_faces]
    bmesh.ops.delete(bm, geom=loose, context='VERTS')
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=WELD)        # 断面がつぶれた所の重なった頂点をまとめる
    bm.normal_update()                                              # 面の向きはゲーム側のものをそのまま使う
    print('  body: faces per material', np.bincount([f.material_index for f in bm.faces], minlength=len(BODY_KEYS)).tolist(), 'boundary edges', sum(e.is_boundary for e in bm.edges), 'non-manifold', sum((not e.is_manifold) and (not e.is_boundary) for e in bm.edges))
    bm.to_mesh(ob.data); bm.free()
    return ob


class NormalRef:
    """加工前のなめらかな法線（ゲーム側で計算したもの）を覚えておき、加工後の面へ写す。

    ブーリアンで切り直された面は法線が乱れるので、塗装面はここから引き直す。
    鼻先などにある面積ゼロの三角形は、法線が決まらないので探索から外す。
    """

    def __init__(self, data):
        parts = [m for m in data['meshes'] if m['body']]
        pos = g2b(parts[0]['pos'])
        tris = np.concatenate([np.asarray(m['idx']).reshape(-1, 3) for m in parts])
        # 同じ位置に重なった頂点（断面がつぶれた所）は1つとみなし、面積で重みづけして法線を作り直す。
        # 頂点ごとの法線をそのまま使うと、つぶれた面の向きが混ざって帯状の乱れになる。
        weld = weld_ids(pos, WELD)
        cr = np.cross(pos[tris[:, 1]] - pos[tris[:, 0]], pos[tris[:, 2]] - pos[tris[:, 0]])
        acc = np.zeros((weld.max() + 1, 3))
        for k in range(3):
            np.add.at(acc, weld[tris[:, k]], cr)
        nor = acc[weld]
        ln = np.linalg.norm(nor, axis=1, keepdims=True); ln[ln < 1e-12] = 1
        nor /= ln
        tris = tris[np.linalg.norm(cr, axis=1) > 1e-9]
        self.co = [Vector(p) for p in pos]
        self.no = [Vector(n) for n in nor]
        self.polys = [tuple(int(i) for i in t) for t in tris]
        self.bvh = BVHTree.FromPolygons(self.co, self.polys)

    def at(self, p):
        hit = self.bvh.find_nearest(p)
        if hit[0] is None:
            return None
        poly = self.polys[hit[2]]
        w = poly_3d_calc([self.co[i] for i in poly], hit[0])
        n = Vector((0, 0, 0))
        for wi, i in zip(w, poly):
            n += self.no[i] * wi
        return n.normalized() if n.length > 1e-6 else None


def weld_ids(pos, tol):
    """tol より近い頂点どうしに同じ番号を振る。"""
    kd = KDTree(len(pos))
    for i, p in enumerate(pos):
        kd.insert(Vector(p), i)
    kd.balance()
    parent = list(range(len(pos)))

    def find(i):
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i
    for i, p in enumerate(pos):
        for _, j, _ in kd.find_range(Vector(p), tol):
            a, b = find(i), find(j)
            if a != b:
                parent[max(a, b)] = min(a, b)
    root = np.array([find(i) for i in range(len(pos))])
    _, ids = np.unique(root, return_inverse=True)
    return ids.reshape(-1)


def inset_glass(ob):
    """ガラスを一段落とし込み、できた段をゴム枠にする。"""
    gi, ri = BODY_KEYS.index('glassClear'), BODY_KEYS.index('rubber')
    bm = bmesh.new(); bm.from_mesh(ob.data)
    glass = [f for f in bm.faces if f.material_index == gi]
    before = set(bm.faces)
    r = bmesh.ops.inset_region(bm, faces=glass, thickness=GLASS_INSET, depth=0.0, use_boundary=True, use_even_offset=True)
    for f in r['faces']:
        f.material_index = ri
    # ガラス面（内側に残った面）を法線の逆へ沈める
    inner = [f for f in bm.faces if f.material_index == gi]
    verts = {v for f in inner for v in f.verts}
    for v in verts:
        n = Vector((0, 0, 0))
        for f in v.link_faces:
            if f.material_index == gi:
                n += f.normal
        if n.length > 1e-9:
            v.co -= n.normalized() * GLASS_DEPTH
    bm.normal_update()
    bm.to_mesh(ob.data); bm.free()


def fill_holes(ob):
    """ブーリアンの前に、タイヤハウスなどの穴を仮の面でふさぐ（後で消す）。"""
    ti = BODY_KEYS.index('TMP')
    bm = bmesh.new(); bm.from_mesh(ob.data)
    # 穴の縁をたどり、車体の内側に置いた1点へ扇形に面を張る（平らなふたは車体の面と交差してしまう）
    edges = {e for e in bm.edges if e.is_boundary}
    n = 0
    while edges:
        e0 = edges.pop()
        loop = [e0.verts[0], e0.verts[1]]
        while True:
            nxt = [e for e in loop[-1].link_edges if e in edges]
            if not nxt:
                break
            e = nxt[0]; edges.discard(e)
            v = e.other_vert(loop[-1])
            if v is loop[0]:
                break
            loop.append(v)
        c = Vector((0, 0, 0))
        for v in loop:
            c += v.co
        c /= len(loop)
        c.y *= 0.55                       # 車体の中心寄りへ
        c.z += 0.08
        cv = bm.verts.new(c)
        for i in range(len(loop)):
            a, b = loop[i], loop[(i + 1) % len(loop)]
            if a is b:
                continue
            e = bm.edges.get((a, b))
            if e is None or not e.link_loops:
                continue
            # 隣の面と向きがそろうように、縁を逆向きにたどって張る
            l = e.link_loops[0]
            try:
                f = bm.faces.new((l.link_loop_next.vert, l.vert, cv))
                f.material_index = ti; n += 1
            except ValueError:
                pass
    bm.normal_update()
    bm.to_mesh(ob.data); bm.free()
    return n


def patch_grid(m):
    """surfacePatch の頂点格子（行 = 高さ, 列 = 横）を取り出す。"""
    pos = g2b(m['pos']); nor = g2b(m['nor'])
    rows, cols = m['grid']
    assert rows * cols == len(pos), (rows, cols, len(pos))
    return pos.reshape(rows, cols, 3), nor.reshape(rows, cols, 3)


def thin_patch(m, across=True):
    """細かい格子で書き出されたパッチを、表示用に1つおきへ間引く（外形の細かさは抜き型にだけ要る）。

    across=False のときは高さ方向だけ間引く。車体の表面に貼るパッチは、横方向を粗くすると
    角を回り込む所で車体にめり込む。
    """
    rows, cols = m['grid']
    if rows % 2 == 0 or cols % 2 == 0 or rows < 5:
        return m
    cs = 2 if across else 1
    sel = (np.arange(rows)[::2][:, None] * cols + np.arange(cols)[::cs][None, :]).reshape(-1)
    r2, c2 = (rows + 1) // 2, (cols + 1) // 2 if across else cols
    flip = m['idx'][1] == cols            # もとの三角形の回り方に合わせる
    idx = []
    for r in range(r2 - 1):
        for c in range(c2 - 1):
            a = r * c2 + c; b = a + 1; d = a + c2; e = d + 1
            idx += [a, d, b, b, d, e] if flip else [a, b, d, b, e, d]
    out = dict(m)
    out['pos'] = np.asarray(m['pos']).reshape(-1, 3)[sel].reshape(-1).tolist()
    out['nor'] = np.asarray(m['nor']).reshape(-1, 3)[sel].reshape(-1).tolist()
    out['uv'] = np.asarray(m['uv']).reshape(-1, 2)[sel].reshape(-1).tolist() if m['uv'] else None
    out['idx'] = idx
    out['grid'] = [r2, c2]
    return out


def make_cutter(name, m, slots):
    """パッチの外形を、面の向きに沿って奥へ押し出した「抜き型」を作る。"""
    P, N = patch_grid(m)
    rows, cols, _ = P.shape
    nb = N.reshape(-1, 3).mean(axis=0); nb /= np.linalg.norm(nb)
    d = m['cut']['d']
    outer = P + nb * 0.03
    inner = P - nb * d
    verts = np.concatenate([outer.reshape(-1, 3), inner.reshape(-1, 3)])
    o = rows * cols
    faces = []
    vid = lambda r, c: r * cols + c
    for r in range(rows - 1):
        for c in range(cols - 1):
            a, b, e, f = vid(r, c), vid(r, c + 1), vid(r + 1, c + 1), vid(r + 1, c)
            faces.append((a, b, e, f))
            faces.append((o + f, o + e, o + b, o + a))
    ring = [vid(0, c) for c in range(cols)] + [vid(r, cols - 1) for r in range(1, rows)] + \
           [vid(rows - 1, c) for c in range(cols - 2, -1, -1)] + [vid(r, 0) for r in range(rows - 2, 0, -1)]
    for i in range(len(ring)):
        a, b = ring[i], ring[(i + 1) % len(ring)]
        faces.append((a, o + a, o + b, b))
    ob = new_object(name, verts, faces, [BODY_KEYS.index('pocket')] * len(faces), slots)
    bm = bmesh.new(); bm.from_mesh(ob.data)
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-6)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(ob.data); bm.free()
    return ob, nb


def pocket_test(data):
    """点が掘り込み（ライトや開口部）の中か、その縁のすぐそばにあるかを調べる関数を返す。"""
    trees = []
    for m in data['meshes']:
        if not m.get('cut'):
            continue
        P, _ = patch_grid(m)
        rows, cols, _ = P.shape
        polys = [(r * cols + c, r * cols + c + 1, (r + 1) * cols + c + 1, (r + 1) * cols + c) for r in range(rows - 1) for c in range(cols - 1)]
        trees.append(BVHTree.FromPolygons([Vector(p) for p in P.reshape(-1, 3)], polys))

    def near(q):
        for t in trees:
            hit = t.find_nearest(Vector(q), POCKET_MARGIN)
            if hit[0] is not None:
                return True
        return False
    return near


def make_blades(data, ref, col, slots):
    """パネルの継ぎ目の線に沿って、細い「刃」を作る（これで車体を切ると本物の溝になる）。

    掘り込みと重なる区間には作らない（細い面が残って縁が荒れる。そこは掘り込みの縁が継ぎ目に見える）。
    """
    n_made = 0
    in_pocket = pocket_test(data)
    up = Vector((0, 0, 1))

    def project(q):
        """線の点を車体の表面へ載せる。戻り値：(位置, 面の向き)。載せられなければ None。

        もとの線は、ボンネットの角などで表面より内側へ沈んでいることがある。そのときは
        いちばん近い点ではなく真上の面へ載せる（上から見た線の位置が変わらない）。
        """
        q = Vector(q)
        hit = ref.bvh.find_nearest(q)
        if hit[0] is None:
            return None
        pos = hit[0]
        if hit[3] > 0.0015:
            rc = ref.bvh.ray_cast(q, up, 0.08)
            if rc[0] is not None:
                n = ref.at(rc[0])
                if n is not None and n.z > 0.3:
                    pos = rc[0]
            if pos is hit[0] and hit[3] > 0.03:
                return None
        n = ref.at(pos)
        return None if n is None else (np.array(pos), np.array(n))

    runs = []
    for m in data['meshes']:
        for line in (m.get('lines') or []):
            pts = g2b(line)
            if len(pts) < 2:
                continue
            closed = np.linalg.norm(pts[0] - pts[-1]) < 1e-3 and len(pts) > 3
            dense = [pts[0]]
            for a, b in zip(pts[:-1], pts[1:]):
                k = max(1, int(math.ceil(np.linalg.norm(b - a) / GROOVE_STEP)))
                for i in range(1, k + 1):
                    dense.append(a + (b - a) * i / k)
            proj = [project(q) for q in dense]
            flags = [pn is None or in_pocket(pn[0]) for pn in proj]
            if not any(flags):
                runs.append((proj, closed))
                continue
            cur = []
            for pn, f in zip(proj, flags):
                if f:
                    if len(cur) >= 3:
                        runs.append((cur, False))
                    cur = []
                else:
                    cur.append(pn)
            if len(cur) >= 3:
                runs.append((cur, False))
    for proj, closed in runs:
        P, N = [], []
        for pos, n in proj:
            if P and np.linalg.norm(pos - P[-1]) < 2e-3:
                continue
            P.append(pos); N.append(n)
        if closed and len(P) > 3 and np.linalg.norm(P[0] - P[-1]) < 4e-3:
            P.pop(); N.pop()
        if len(P) < 2:
            continue
        # まっすぐな所は間引く（最大 6cm、線からのずれ 0.8mm まで、面の向きの変化 6 度まで）
        keep = [0]
        for i in range(1, len(P) - 1):
            a, b = P[keep[-1]], P[i + 1]
            ab = b - a; L = np.linalg.norm(ab)
            dev = max(np.linalg.norm(np.cross(P[j] - a, ab)) / max(L, 1e-9) for j in range(keep[-1] + 1, i + 1))
            if L > 0.06 or dev > 0.0008 or float(np.dot(N[keep[-1]], N[i + 1])) < 0.9945:
                keep.append(i)
        keep.append(len(P) - 1)
        P = [P[i] for i in keep]; N = [N[i] for i in keep]
        P = np.array(P); N = np.array(N); k = len(P)
        verts, faces = [], []
        for i in range(k):
            a = P[(i - 1) % k] if closed else P[max(0, i - 1)]
            b = P[(i + 1) % k] if closed else P[min(k - 1, i + 1)]
            t = b - a; t /= max(np.linalg.norm(t), 1e-9)
            bb = np.cross(t, N[i]); bl = np.linalg.norm(bb)
            if bl < 1e-6:
                bb = np.array([0.0, 1.0, 0.0]); bl = 1
            bb = bb / bl * (GROOVE_W / 2)
            # 断面は V 字（頂点が少なくて済む）。溝の中は真っ黒に描くので、形の細かさは要らない
            verts += [P[i] + bb + N[i] * 0.004, P[i] - bb + N[i] * 0.004, P[i] - N[i] * GROOVE_D]
        rng = range(k) if closed else range(k - 1)
        for i in rng:
            j = (i + 1) % k
            for c in range(3):
                d = (c + 1) % 3
                faces.append((i * 3 + c, i * 3 + d, j * 3 + d, j * 3 + c))
        if not closed:
            faces.append((0, 1, 2)); faces.append(((k - 1) * 3 + 2, (k - 1) * 3 + 1, (k - 1) * 3))
        ob = new_object('blade%d' % n_made, verts, faces, [BODY_KEYS.index('groove')] * len(faces), slots)
        bm = bmesh.new(); bm.from_mesh(ob.data)
        bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
        bm.to_mesh(ob.data); bm.free()
        bpy.context.scene.collection.objects.unlink(ob)
        col.objects.link(ob)
        n_made += 1
    return n_made


def cut_pockets(body, data, ref=None):
    """開口部とライトの位置を掘り込む。戻り値：掘った部品ごとの向き。"""
    cuts = [(i, m) for i, m in enumerate(data['meshes']) if m.get('cut')]
    col = bpy.data.collections.new('cutters')
    bpy.context.scene.collection.children.link(col)
    dirs = {}
    for i, m in cuts:
        ob, nb = make_cutter('cut%d' % i, m, len(BODY_KEYS))
        bpy.context.scene.collection.objects.unlink(ob)
        col.objects.link(ob)
        dirs[i] = nb
    n_blades = make_blades(data, ref, col, len(BODY_KEYS)) if ref is not None else 0
    n_fill = fill_holes(body)
    mod = body.modifiers.new('cut', 'BOOLEAN')
    mod.operation = 'DIFFERENCE'
    mod.operand_type = 'COLLECTION'
    mod.collection = col
    mod.solver = 'EXACT'
    mod.material_mode = 'INDEX'
    mod.use_self = True                 # 刃どうし・刃とポケットが重なっていてもよい
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(body.evaluated_get(dg))
    body.modifiers.remove(mod)
    old = body.data
    body.data = me
    bpy.data.meshes.remove(old)
    for ob in list(col.objects):
        bpy.data.objects.remove(ob)
    bpy.data.collections.remove(col)
    # 仮の面を消す
    ti = BODY_KEYS.index('TMP')
    bm = bmesh.new(); bm.from_mesh(body.data)
    tmp = [f for f in bm.faces if f.material_index == ti]
    bmesh.ops.delete(bm, geom=tmp, context='FACES')
    print('  cut: %d pockets, %d grooves, %d fill faces, faces per material %s' % (len(cuts), n_blades, n_fill, np.bincount([f.material_index for f in bm.faces], minlength=len(BODY_KEYS)).tolist()))
    bm.to_mesh(body.data); bm.free()
    return dirs


def finish_normals(body, ref):
    """鋭い角だけを折り、塗装面の法線は加工前のなめらかなものに戻す。"""
    me = body.data
    for p in me.polygons:
        p.use_smooth = True
    me.set_sharp_from_angle(angle=math.radians(38))
    me.update()
    keep = {BODY_KEYS.index(k) for k in ('paint', 'hood', 'trim', 'glassClear')}
    cn = [Vector(c.vector) for c in me.corner_normals]
    out = [None] * len(me.loops)
    cache = {}
    for p in me.polygons:
        for li in p.loop_indices:
            if p.material_index in keep:
                vi = me.loops[li].vertex_index
                n = cache.get(vi)
                if n is None:
                    n = ref.at(me.vertices[vi].co) or cn[li]
                    cache[vi] = n
                out[li] = n
            else:
                out[li] = cn[li]
    me.normals_split_custom_set([tuple(n) for n in out])
    me.update()


# ---------------------------------------------------------------- 陰影の焼き込み

def bake_ao(data, body, extra):
    """車体と一部の部品に、Cycles で陰影を焼く。戻り値：オブジェクトごとの角（loop）単位の明るさ。"""
    sc = bpy.context.scene
    first = sc.world is None
    if first:
        sc.world = bpy.data.worlds.new('w')
    sc.world.light_settings.distance = AO_DISTANCE
    sc.cycles.samples = AO_SAMPLES
    mat = bpy.data.materials.get('bake') or bpy.data.materials.new('bake')
    # 遮るだけのもの：地面、タイヤ、タイヤハウスの内張りなど
    L, W = data['shape']['L'], data['shape']['W']
    if first:
        new_object('ground', [(-L, -W * 2, 0), (L, -W * 2, 0), (L, W * 2, 0), (-L, W * 2, 0)], [(0, 1, 2, 3)])
    r, tw = data['dims']['tireR'], data['shape']['tireW']
    for i, w in enumerate(data['wheels'] if first else []):
        c = g2b(w)[0]
        seg = 24
        vs, fs = [], []
        for s in range(seg):
            a = 2 * math.pi * s / seg
            for y in (-tw / 2, tw / 2):
                vs.append((c[0] + math.cos(a) * r, c[1] + y, c[2] + math.sin(a) * r))
        for s in range(seg):
            a, b = s * 2, ((s + 1) % seg) * 2
            fs.append((a, b, b + 1, a + 1))
        fs.append(tuple(range(0, seg * 2, 2))); fs.append(tuple(range(1, seg * 2, 2)))
        new_object('wheel%d' % i, vs, fs)
    for m in (data['meshes'] if first else []):
        if not m['body'] and m['key'] in ('well',) and not m.get('cut') and not m.get('lines'):
            new_object('occ', g2b(m['pos']), np.asarray(m['idx']).reshape(-1, 3))
    # 車体からガラスを外した写しを焼く（ガラスは光を通す）
    gi = BODY_KEYS.index('glassClear')
    res = {}
    targets = [('body', body)] + extra
    for name, ob in targets:
        me = ob.data
        if not me.materials:
            me.materials.append(mat)
        for i in range(len(me.materials)):
            me.materials[i] = mat
    # ガラスを一時的に別オブジェクトへ（レンダリングしない）
    bm = bmesh.new(); bm.from_mesh(body.data)
    glass_faces = [f.index for f in bm.faces if f.material_index == gi]
    bm.free()
    bake_body = body.copy(); bake_body.data = body.data.copy()
    sc.collection.objects.link(bake_body)
    bm = bmesh.new(); bm.from_mesh(bake_body.data)
    bm.faces.ensure_lookup_table()
    bmesh.ops.delete(bm, geom=[bm.faces[i] for i in glass_faces], context='FACES_ONLY')
    bm.to_mesh(bake_body.data); bm.free()
    body.hide_render = True
    targets = [('body', bake_body)] + extra
    sc.render.bake.target = 'VERTEX_COLORS'
    sc.render.bake.margin = 0
    for name, ob in targets:
        me = ob.data
        ca = me.color_attributes.get('ao') or me.color_attributes.new('ao', 'FLOAT_COLOR', 'CORNER')
        me.color_attributes.active_color = ca
        me.color_attributes.render_color_index = me.color_attributes.find('ao')
    for name, ob in targets:
        for o in sc.objects:
            o.select_set(False)
        ob.select_set(True)
        bpy.context.view_layer.objects.active = ob
        bpy.ops.object.bake(type='AO')
        me = ob.data
        col = np.zeros(len(me.loops) * 4, dtype=np.float32)
        me.color_attributes['ao'].data.foreach_get('color', col)
        res[name] = col.reshape(-1, 4)[:, 0].copy()
    # ガラスを外した写しの結果を、元の車体の角へ戻す（ガラスの面は 1）
    me = body.data
    full = np.ones(len(me.loops), dtype=np.float32)
    k = 0
    gset = set(glass_faces)
    for p in me.polygons:
        if p.index in gset:
            continue
        for li in p.loop_indices:
            full[li] = res['body'][k]; k += 1
    assert k == len(res['body']), (k, len(res['body']))
    res['body'] = full
    bpy.data.objects.remove(bake_body)
    body.hide_render = False
    return res


# ---------------------------------------------------------------- 書き出し

class Out:
    def __init__(self):
        self.groups = {}

    def add(self, key, pos, nor, idx, uv=None, ao=None, order=0, cabin=False, box=None):
        """pos, nor はゲーム座標。同じ材質のものは1つのメッシュにまとめる。

        box = (最小, 最大) を渡すと、座標の丸めにその範囲を使う。隣り合う面を別々のメッシュに分けるときは
        同じ box を渡すこと（丸め方が違うと、境目の頂点がわずかにずれてすき間が見える）。
        """
        gk = (key, uv is not None, ao is not None, order, cabin)
        g = self.groups.setdefault(gk, {'pos': [], 'nor': [], 'uv': [], 'ao': [], 'idx': [], 'n': 0, 'box': box})
        g['pos'].append(np.asarray(pos, dtype=np.float32).reshape(-1, 3))
        g['nor'].append(np.asarray(nor, dtype=np.float32).reshape(-1, 3))
        if uv is not None:
            g['uv'].append(np.asarray(uv, dtype=np.float32).reshape(-1, 2))
        if ao is not None:
            g['ao'].append(np.asarray(ao, dtype=np.float32).reshape(-1))
        g['idx'].append(np.asarray(idx, dtype=np.int64).reshape(-1) + g['n'])
        g['n'] += len(g['pos'][-1])

    def write(self, path, meta, files=None, note='tools/sculpt/sculpt.py が Blender で作った車体データ'):
        """files = {名前: bytes} を渡すと、画像などをそのまま後ろに付ける（head['files'][名前] = [位置, 長さ]）。"""
        head = {'v': 1, **meta, 'meshes': []}
        blobs = []
        off = 0

        def put(a):
            nonlocal off
            b = a.tobytes()
            pad = (-len(b)) % 4
            blobs.append(b + b'\0' * pad)
            o = off
            off += len(b) + pad
            return o

        for (key, has_uv, has_ao, order, cabin), g in sorted(self.groups.items(), key=lambda kv: str(kv[0])):
            pos = np.concatenate(g['pos']); nor = np.concatenate(g['nor']); idx = np.concatenate(g['idx'])
            lo, hi = g['box'] if g['box'] is not None else (pos.min(axis=0), pos.max(axis=0))
            span = np.maximum(hi - lo, 1e-6)
            q = np.round((pos - lo) / span * 65535).astype(np.uint16)
            ln = np.linalg.norm(nor, axis=1, keepdims=True); ln[ln < 1e-9] = 1
            nq = np.round(nor / ln * 127).astype(np.int8)
            e = {'key': key, 'order': order, 'cabin': bool(cabin), 'nv': int(len(pos)), 'ni': int(len(idx)),
                 'lo': [round(float(x), 5) for x in lo], 'span': [round(float(x), 5) for x in span]}
            e['pos'] = put(q)
            e['nor'] = put(nq)
            if has_uv:
                uv = np.concatenate(g['uv'])
                ulo, uhi = uv.min(axis=0), uv.max(axis=0)
                us = np.maximum(uhi - ulo, 1e-6)
                e['uvlo'] = [float(x) for x in ulo]; e['uvspan'] = [float(x) for x in us]
                e['uv'] = put(np.round((uv - ulo) / us * 65535).astype(np.uint16))
            if has_ao:
                e['ao'] = put(np.round(np.clip(np.concatenate(g['ao']), 0, 1) * 255).astype(np.uint8))
            e['idx'] = put(idx.astype(np.uint16 if len(pos) <= 65535 else np.uint32))
            e['i32'] = bool(len(pos) > 65535)
            head['meshes'].append(e)
        if files:
            head['files'] = {}
            for name, b in files.items():
                head['files'][name] = [off, len(b)]
                pad = (-len(b)) % 4
                blobs.append(b + b'\0' * pad)
                off += len(b) + pad
        hj = json.dumps(head, separators=(',', ':')).encode('utf8')
        hj += b' ' * ((-len(hj)) % 4)
        raw = struct.pack('<I', len(hj)) + hj + b''.join(blobs)
        with open(path, 'w') as f:
            f.write('// ' + note + '（手で編集しない）\n')
            f.write('export default "' + base64.b64encode(raw).decode('ascii') + '";\n')
        return len(raw), head


def export_body(out, body, ao, base, ref):
    """車体メッシュを材質ごとに分け、角ごとの法線が違う頂点は割って書き出す。"""
    me = body.data
    # 塗装面の陰影は、加工前の格子で焼いた値から補間する
    ao = np.array(ao, dtype=np.float32)
    smooth_keys = {BODY_KEYS.index(k) for k in ('paint', 'hood', 'trim')}
    cache = {}
    for p in me.polygons:
        if p.material_index in smooth_keys:
            for li in p.loop_indices:
                vi = me.loops[li].vertex_index
                a = cache.get(vi)
                if a is None:
                    a = base.at(me.vertices[vi].co); cache[vi] = a
                ao[li] = a
    ao = tone_ao(ao)
    me.calc_loop_triangles()
    cn = np.zeros(len(me.loops) * 3, dtype=np.float32); me.corner_normals.foreach_get('vector', cn); cn = cn.reshape(-1, 3)
    co = np.zeros(len(me.vertices) * 3, dtype=np.float32); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    lv = np.zeros(len(me.loops), dtype=np.int32); me.loops.foreach_get('vertex_index', lv)
    # 同じ頂点・同じ材質・同じ向きの角は1つにまとめ、陰影は平均する
    per_key = {}
    for t in me.loop_triangles:
        key = BODY_KEYS[t.material_index]
        d = per_key.setdefault(key, {'map': {}, 'pos': [], 'nor': [], 'ao': [], 'cnt': [], 'idx': []})
        for li in t.loops:
            n = cn[li]
            # 溝は真っ黒に描くので法線で頂点を割らない
            k = (int(lv[li]), 0, 0, 0) if key == 'groove' else (int(lv[li]), int(round(n[0] * 60)), int(round(n[1] * 60)), int(round(n[2] * 60)))
            j = d['map'].get(k)
            if j is None:
                j = len(d['pos']); d['map'][k] = j
                d['pos'].append(co[lv[li]]); d['nor'].append(n); d['ao'].append(0.0); d['cnt'].append(0)
            d['ao'][j] += float(ao[li]); d['cnt'][j] += 1
            d['idx'].append(j)
    allg = b2g(co)
    box = (allg.min(axis=0), allg.max(axis=0))
    for key, d in per_key.items():
        a = np.asarray(d['ao']) / np.maximum(1, np.asarray(d['cnt']))
        glass = key == 'glassClear'
        plain = glass or key == 'groove'
        out.add(key, b2g(d['pos']), b2g(d['nor']), d['idx'], ao=None if plain else a, order=3 if glass else 0, cabin=not plain, box=box)


class BaseAO:
    """加工前の車体（規則正しい格子）で焼いた陰影。加工後の塗装面には、ここから補間して与える。

    ブーリアンで切り直された面は三角形が細長く不規則になるので、そこで焼いた値をそのまま使うと
    しみのようなむらになる。塗装面の陰影はもともとゆるやかなので、加工前の格子の値で足りる。
    """

    def __init__(self, body, ao_loops):
        me = body.data
        sm = smooth_ao(me, ao_loops, rounds=3)
        lv = np.zeros(len(me.loops), dtype=np.int32); me.loops.foreach_get('vertex_index', lv)
        s = np.zeros(len(me.vertices)); c = np.zeros(len(me.vertices))
        gi = BODY_KEYS.index('glassClear')
        for p in me.polygons:
            if p.material_index == gi or p.area < 1e-8:
                continue
            for li in p.loop_indices:
                s[lv[li]] += sm[li]; c[lv[li]] += 1
        self.val = np.where(c > 0, s / np.maximum(c, 1), 1.0)
        self.co = [v.co.copy() for v in me.vertices]
        self.polys = [tuple(p.vertices) for p in me.polygons if p.area > 1e-8 and p.material_index != gi]
        self.bvh = BVHTree.FromPolygons(self.co, self.polys)

    def at(self, p):
        hit = self.bvh.find_nearest(p)
        if hit[0] is None:
            return 1.0
        poly = self.polys[hit[2]]
        w = poly_3d_calc([self.co[i] for i in poly], hit[0])
        return float(sum(wi * self.val[i] for wi, i in zip(w, poly)))


def smooth_ao(me, ao, rounds=2):
    """角ごとの陰影を「頂点 × 材質」ごとにまとめ、隣どうしでならす（焼き込みのざらつきと、つぶれた面の誤差を消す）。"""
    node_of = {}
    loop_node = np.zeros(len(me.loops), dtype=np.int64)
    s, c = [], []
    pairs = []
    for p in me.polygons:
        ok = p.area > 1e-8
        ids = []
        for li in p.loop_indices:
            k = (me.loops[li].vertex_index, p.material_index)
            j = node_of.get(k)
            if j is None:
                j = len(s); node_of[k] = j; s.append(0.0); c.append(0)
            if ok:
                s[j] += float(ao[li]); c[j] += 1
            loop_node[li] = j; ids.append(j)
        for a, b in zip(ids, ids[1:] + ids[:1]):
            pairs.append((a, b))
    s = np.asarray(s); c = np.asarray(c, dtype=np.float64)
    val = np.where(c > 0, s / np.maximum(c, 1), np.nan)
    pa = np.asarray(pairs, dtype=np.int64)
    pa = np.concatenate([pa, pa[:, ::-1]])
    for _ in range(rounds + 2):
        nb_s = np.zeros(len(val)); nb_c = np.zeros(len(val))
        v = val[pa[:, 1]]; good = ~np.isnan(v)
        np.add.at(nb_s, pa[good, 0], v[good]); np.add.at(nb_c, pa[good, 0], 1)
        mean = np.where(nb_c > 0, nb_s / np.maximum(nb_c, 1), np.nan)
        val = np.where(np.isnan(val), mean, np.where(np.isnan(mean), val, 0.5 * val + 0.5 * mean))
    val = np.nan_to_num(val, nan=1.0)
    return val[loop_node]


def export_object(out, ob, keys, order=0):
    """Blender で作った部品を、材質スロットごとに書き出す（陰影なし）。"""
    me = ob.data
    me.calc_loop_triangles()
    cn = np.zeros(len(me.loops) * 3, dtype=np.float32); me.corner_normals.foreach_get('vector', cn); cn = cn.reshape(-1, 3)
    co = np.zeros(len(me.vertices) * 3, dtype=np.float32); me.vertices.foreach_get('co', co); co = co.reshape(-1, 3)
    lv = np.zeros(len(me.loops), dtype=np.int32); me.loops.foreach_get('vertex_index', lv)
    per = {}
    for t in me.loop_triangles:
        d = per.setdefault(keys[t.material_index], {'map': {}, 'pos': [], 'nor': [], 'idx': []})
        for li in t.loops:
            n = cn[li]
            k = (int(lv[li]), int(round(n[0] * 60)), int(round(n[1] * 60)), int(round(n[2] * 60)))
            j = d['map'].get(k)
            if j is None:
                j = len(d['pos']); d['map'][k] = j; d['pos'].append(co[lv[li]]); d['nor'].append(n)
            d['idx'].append(j)
    for key, d in per.items():
        out.add(key, b2g(d['pos']), b2g(d['nor']), d['idx'], order=order)


def make_mirror(name, center, side):
    """ドアミラー：箱を先細りにして、サブディビジョンサーフェスで丸める。後ろ面には鏡を一段落とし込む。

    center はゲーム座標（x = 前, y = 上, z = 横）。side = +1 / -1（車体のどちら側か）。
    """
    keys = ['paint', 'chrome', 'trim']
    bm = bmesh.new()
    # (前後 u, 外向き v, 上下 w)。後ろ面（鏡のある面）は大きく、前へ向かって絞る。
    R = [(-0.046, -0.082, -0.050), (-0.046, 0.090, -0.046), (-0.050, 0.092, 0.050), (-0.050, -0.080, 0.054)]
    M = [(0.010, -0.086, -0.052), (0.010, 0.088, -0.046), (0.006, 0.090, 0.052), (0.006, -0.084, 0.056)]
    F = [(0.066, -0.070, -0.026), (0.058, 0.040, -0.020), (0.054, 0.042, 0.028), (0.062, -0.068, 0.034)]

    def to_b(q):
        u, v, w = q
        g = (center[0] + u, center[1] + w, center[2] + side * v)
        return (g[0], -g[2], g[1])
    vr = [bm.verts.new(to_b(q)) for q in R]
    vm = [bm.verts.new(to_b(q)) for q in M]
    vf = [bm.verts.new(to_b(q)) for q in F]
    rear = bm.faces.new(vr)
    bm.faces.new(vf[::-1])
    for i in range(4):
        j = (i + 1) % 4
        bm.faces.new((vr[j], vr[i], vm[i], vm[j]))
        bm.faces.new((vm[j], vm[i], vf[i], vf[j]))
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    # 鏡：後ろ面を内側へ寄せてから少し沈める。縁は折り目を付けて、丸めても形が残るようにする
    crease = bm.edges.layers.float.new('crease_edge')
    for e in rear.edges:
        e[crease] = 0.55
    r = bmesh.ops.inset_region(bm, faces=[rear], thickness=0.011, depth=0.0)
    inner = [f for f in bm.faces if f not in r['faces'] and all(v in {v for f2 in r['faces'] for v in f2.verts} or v in rear.verts for v in f.verts) and f.is_valid and f == rear]
    n = rear.normal.copy()
    for v in rear.verts:
        v.co -= n * 0.006
    for e in rear.edges:
        e[crease] = 1.0
    rear.material_index = 1
    me = bpy.data.meshes.new(name)
    for k in keys:
        me.materials.append(bpy.data.materials.get(k) or bpy.data.materials.new(k))
    bm.to_mesh(me); bm.free()
    ob = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(ob)
    mod = ob.modifiers.new('sub', 'SUBSURF'); mod.levels = 3; mod.render_levels = 3
    dg = bpy.context.evaluated_depsgraph_get()
    me2 = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    ob.modifiers.remove(mod)
    ob.data = me2
    bpy.data.meshes.remove(me)
    for p in me2.polygons:
        p.use_smooth = True
    me2.set_sharp_from_angle(angle=math.radians(40))
    me2.update()
    return ob, keys


def tone_ao(a, lo=0.22, gamma=1.0):
    a = np.clip(np.asarray(a, dtype=np.float32), 0, 1) ** gamma
    return lo + (1 - lo) * a


# ---------------------------------------------------------------- 確認用レンダリング

def render_preview(path, data, body, passthrough):
    sc = bpy.context.scene
    sc.cycles.samples = 24
    sc.cycles.use_denoising = True
    sc.render.resolution_x, sc.render.resolution_y = 1280, 720
    sc.render.filepath = path
    sc.view_settings.view_transform = 'Filmic' if 'Filmic' in [v.name for v in []] else sc.view_settings.view_transform

    def mk(name, color, metal=0.0, rough=0.5, coat=0.0, alpha=1.0, emit=None):
        m = bpy.data.materials.new(name); m.use_nodes = True
        b = m.node_tree.nodes['Principled BSDF']
        b.inputs['Base Color'].default_value = (*color, 1)
        b.inputs['Metallic'].default_value = metal
        b.inputs['Roughness'].default_value = rough
        b.inputs['Coat Weight'].default_value = coat
        b.inputs['Alpha'].default_value = alpha
        if emit:
            b.inputs['Emission Color'].default_value = (*emit, 1); b.inputs['Emission Strength'].default_value = 1.0
        return m

    M = {
        'paint': mk('paint', (0.55, 0.02, 0.03), 0.5, 0.34, 1.0), 'hood': mk('hood', (0.55, 0.02, 0.03), 0.5, 0.34, 1.0),
        'glassClear': mk('glass', (0.01, 0.015, 0.02), 0, 0.03, 1.0, 0.45), 'trim': mk('trim', (0.01, 0.01, 0.012), 0.2, 0.6),
        'rubber': mk('rubber', (0.008, 0.008, 0.009), 0, 0.9), 'pocket': mk('pocket', (0.004, 0.004, 0.005), 0.2, 0.8),
        'lens': mk('lens', (1, 1, 1), 0, 0.02, 1.0, 0.12), 'chrome': mk('chrome', (0.8, 0.82, 0.85), 1, 0.15),
        'amber': mk('amber', (0.8, 0.3, 0.02), 0, 0.3), 'tail': mk('tail', (0.5, 0.02, 0.02), 0, 0.3),
    }
    dark = mk('dark', (0.012, 0.012, 0.014), 0.2, 0.6)
    lamp = mk('lamp', (0.75, 0.75, 0.72), 0.6, 0.2)
    tailm = mk('tailm', (0.5, 0.03, 0.03), 0.2, 0.25)
    me = body.data
    for i, k in enumerate(BODY_KEYS):
        me.materials[i] = M.get(k, dark)
    for o in sc.objects:
        if o.name.startswith('mirror'):
            for i, k in enumerate(('paint', 'chrome', 'trim')):
                o.data.materials[i] = M[k]
    for key, ob in passthrough:
        ob.data.materials.clear()
        ob.data.materials.append(M.get(key) or (tailm if key.endswith(':t') else lamp if key.startswith('lamp') else M['paint'] if key == 'paintDS' else dark))
        for p in ob.data.polygons:
            p.use_smooth = True
    for o in sc.objects:
        if o.name.startswith('ground'):
            o.data.materials.clear(); o.data.materials.append(mk('gr', (0.18, 0.18, 0.19), 0, 0.5))
        if o.name.startswith('wheel'):
            o.data.materials.clear(); o.data.materials.append(dark)
    w = sc.world; w.use_nodes = True
    nt = w.node_tree
    sky = nt.nodes.new('ShaderNodeTexSky')
    nt.links.new(sky.outputs[0], nt.nodes['Background'].inputs[0])
    nt.nodes['Background'].inputs[1].default_value = 0.35
    for o in list(sc.objects):
        if o.name.startswith('occ'):
            bpy.data.objects.remove(o)
    cam = bpy.data.objects.new('cam', bpy.data.cameras.new('cam')); sc.collection.objects.link(cam)
    cam.data.lens = 55
    cam.location = (5.2, -3.6, 1.35)
    tgt = Vector((0.5, 0, 0.5))
    cam.rotation_euler = (tgt - cam.location).to_track_quat('-Z', 'Y').to_euler()
    sc.camera = cam
    bpy.ops.render.render(write_still=True)


# ---------------------------------------------------------------- 全体

def main():
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]     # blender -b -P sculpt.py -- <入力> <出力> でも動く
    src, dst = args[0], args[1]
    render = args[args.index('--render') + 1] if '--render' in args else None
    t0 = time.time()
    data = json.load(open(src))
    reset_scene()
    body = build_body(data)
    ref = NormalRef(data)
    base = BaseAO(body, bake_ao(data, body, [])['body'])
    inset_glass(body)
    dirs = {i: np.array([1.0, 0, 0]) for i, m in enumerate(data['meshes']) if m.get('cut')} if '--no-cut' in args else cut_pockets(body, data, None if '--no-groove' in args else ref)
    if '--no-ref' not in args:
        finish_normals(body, ref)

    out = Out()
    # ---- 車体以外：ほぼそのまま。掘り込んだ場所の部品は奥へ移し、ライトにはレンズをかぶせる
    extra, passthrough, mirrors = [], [], []
    for i, m in enumerate(data['meshes']):
        if m['body'] or m.get('molding') or m.get('mirrorGlass') or (m.get('lines') and '--no-groove' not in args and '--no-cut' not in args):
            continue                      # 継ぎ目の線は溝に、窓のモールはゴム枠に置き換わった
        if m.get('mirror'):
            c = np.asarray(m['pos'], dtype=np.float64).reshape(-1, 3).mean(axis=0)
            ob, keys = make_mirror('mirror%d' % i, (c[0] + 0.004, c[1] + 0.004, c[2] + m['mirror'] * 0.022), m['mirror'])
            mirrors.append((ob, keys))
            continue
        pos = np.asarray(m['pos'], dtype=np.float64).reshape(-1, 3)
        nor = np.asarray(m['nor'], dtype=np.float64).reshape(-1, 3)
        cut = m.get('cut')
        if cut:
            nb = b2g(dirs[i].reshape(1, 3))[0]
            if cut.get('lens'):
                # もとの位置（表面すれすれ）に透明なレンズ
                out.add('lens', pos - nor * 0.004, nor, m['idx'], order=4)
            if cut.get('drop'):
                continue
            m = data['meshes'][i] = thin_patch(m)
            pos = np.asarray(m['pos'], dtype=np.float64).reshape(-1, 3) - nb * (cut['d'] - 0.003)
        elif m.get('grid'):
            m = data['meshes'][i] = thin_patch(m, across=bool(m.get('sink')))
            pos = np.asarray(m['pos'], dtype=np.float64).reshape(-1, 3)
            nor = np.asarray(m['nor'], dtype=np.float64).reshape(-1, 3)
            if m.get('sink'):
                nb = nor.mean(axis=0); nb /= np.linalg.norm(nb)
                pos = pos - nb * m['sink']
        m['_pos'] = pos
        ob = new_object('p%d' % i, g2b(pos), np.asarray(m['idx']).reshape(-1, 3))
        passthrough.append((m['key'], ob))
        if m['key'] in AO_KEYS:
            extra.append(('p%d' % i, ob))
    ao = bake_ao(data, body, extra)
    export_body(out, body, smooth_ao(body.data, ao['body']), base, ref)
    for i, m in enumerate(data['meshes']):
        if m['body'] or '_pos' not in m:
            continue
        a = None
        if ('p%d' % i) in ao:
            # 角ごとの値を頂点ごとに平均する
            me = bpy.data.objects['p%d' % i].data
            lv = np.zeros(len(me.loops), dtype=np.int32); me.loops.foreach_get('vertex_index', lv)
            s = np.zeros(len(me.vertices)); c = np.zeros(len(me.vertices))
            np.add.at(s, lv, ao['p%d' % i]); np.add.at(c, lv, 1)
            a = tone_ao(s / np.maximum(c, 1), lo=0.3)
        out.add(m['key'], m['_pos'], m['nor'], m['idx'], uv=m['uv'], ao=a, order=m.get('order', 0))
    for ob, keys in mirrors:
        export_object(out, ob, keys)
    size, head = out.write(dst, {'id': data['id']})
    print('%s: %d meshes, %d verts, %.0f KB, %.1f s' % (data['id'], len(head['meshes']), sum(e['nv'] for e in head['meshes']), size / 1024, time.time() - t0))
    if render:
        render_preview(render, data, body, passthrough)


if __name__ == '__main__':
    main()
