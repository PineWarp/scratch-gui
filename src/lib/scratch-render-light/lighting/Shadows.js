const twgl = require('twgl.js');

const shaders = require('./shadowShaders');

// A.xy, B.xy, then the far ends of the edges it turns into at an inner corner (shadowShaders.js).
const FLOATS_PER_EDGE = 8;
const FLOATS_PER_SHADOW = 16;
// Corners of one object as it comes in (costume hulls can have many; they are thinned out).
const MAX_POLYGON = 32;
// Corners of one shadow: the hull of two copies of the object.
const MAX_HULL = MAX_POLYGON * 2;
// Texels in one row of the polygon texture: the shadow, then the object's own footprint.
const ROW = MAX_HULL + MAX_POLYGON;
// How close to a light's height an object may reach before its shadow is taken as endless.
const NEAR_LIGHT = 0.95;
// An upright figure's depth, when not given: this share of its smaller side, at least this many
// stage units. Its own shadows, as other objects read them, leave alone a thin strip along its
// lowest line, where it takes its light (sprite.frag): from this far in front of it (a sprite's
// picture often has a little room below its feet) to this far behind.
const UPRIGHT_MIN_DEPTH = 4;
const UPRIGHT_DEPTH = 0.35;
const UPRIGHT_FRONT = 6;
const UPRIGHT_STRIP = 4;
// A light straight above an upright figure as tall as the light is hung on it (a lantern on its
// post) or passing over its head: the figure's shadow would be a box as big as the figure around its
// feet. It fades out over this many stage units as the light's foot comes onto the figure's strip,
// the more the closer the figure's top is to the light (from the first share of the light's height
// to the second).
const OVERHEAD_FADE = 12;
const OVERHEAD_FROM = 0.6;
const OVERHEAD_TO = 0.85;
// Mask channels an object's shadow goes into (see LightingPipeline and sprite.frag).
const FLOATING = 1;
const GROUNDED = 2;
const UPRIGHT = 3;

// Outline -> where each of its edges runs on at either end (Shadows._linkOutlines).
const NEIGHBOURS = new WeakMap();

const smoothstep = (a, b, x) => {
    const t = Math.min(Math.max((x - a) / (b - a), 0), 1);
    return t * t * (3 - (2 * t));
};

/**
 * Occluders and the shadow masks drawn from them (see shadowShaders.js for the maths).
 *
 * Every view is a picture of some surface the light lands on, and a height axis coming out of it
 * toward the viewer: in a side-on view the surface is the back wall and height is how far in front
 * of it something stands; seen from above, the surface is the ground and height is height. So the
 * same few kinds of occluder cover both:
 *
 *  - Walls: solid all the way up (or, from above, taller than the light). They block light within
 *    the picture, and light gets only a few pixels into the side facing it -- the lit rim of the
 *    ground, a dungeon wall dark behind its lit face. Drawn from edges into the mask's red channel.
 *  - Objects: a footprint standing between `z0` and `z1` above the surface. From a light `h` above
 *    it, the shadow is the footprint projected from the light at every height in between: the hull
 *    of the copies at the two ends. A post on the ground casts a streak from its foot; a table top
 *    or a tree canopy a copy of itself, offset and softer. Objects on the surface (`z0` = 0) do not
 *    shadow their own footprint.
 *  - Upright figures (the three-quarter view of an RPG): a silhouette standing on the ground at
 *    its lowest point, every point of it as high as it is drawn above that. Its shadow is that
 *    silhouette laid down on the ground away from the light.
 *
 * Shadows of objects go into the green channel when they float (everything under them is on the
 * surface, so only what lies on it takes them) and blue when they stand on it; alpha is the same
 * shadows as other objects take them, without each caster's own feet (an upright figure takes its
 * light from there, and must not stand in its own shadow). Every shadow is worked out on the CPU as
 * one convex polygon per light and object, and drawn in one instanced call per light.
 *
 * Occluders carry an owner: a light never takes shadows from its own owner (a torch's collider
 * would otherwise swallow its own light), nor from a wall it sits inside.
 */
class Shadows {
    constructor (gl) {
        this._gl = gl;
        this._occluders = [];
        this._walls = [];
        this._objects = [];
        this._view = 'side';
        this._edges = new Float32Array(4096 * FLOATS_PER_EDGE);
        this._edgeCount = 0;
        this._shadowData = new Float32Array(256 * FLOATS_PER_SHADOW);
        this._rowData = new Float32Array(256 * ROW * 2);
        this._shadowCount = 0;
        this._rowCapacity = 0;
        this._points = new Float64Array(MAX_HULL * 2 * 2);
        this._hull = new Float64Array(MAX_HULL * 2 * 2);
        this._near = new Float64Array(MAX_POLYGON * 2);
        this._far = new Float64Array(MAX_POLYGON * 2);
        this._order = [];
        this._programs = null;
        this._vao = null;
        this._buffer = null;
        this.stats = {occluders: 0, edges: 0, shadows: 0};
    }

    /**
     * @param {Array<object>} list Closed polygons, as flat [x, y, ...] in stage coordinates (any
     *   winding): `{owner, points, kind: 'wall' | 'object', z0, z1, upright}`. `z0` / `z1` are the
     *   heights (stage units) an object stands between; a wall's `z1` may be finite from above.
     *   `depth` is taken for `z0` when that is missing. An upright polygon may give `base`, the
     *   stage y its whole figure stands on (otherwise its own lowest point), and `thickness`, how deep
     *   it is front to back (stage units; otherwise guessed from its outline).
     */
    setOccluders (list) {
        this._occluders = Array.isArray(list) ? list.filter(o => o && o.points && o.points.length >= 6) : [];
        this.stats.occluders = this._occluders.length;
        Shadows._linkOutlines(this._occluders);
    }

    /**
     * Which edge each outline edge runs on into at either end. The outside of a run of joined walls
     * comes in as loose edges, several polygons' worth, and the lit rim needs to know where the
     * ground turns at an inner corner (see throughWall in shadowShaders.js). Worked out once per
     * outline (they stay the same until the tile map changes), in stage coordinates.
     * @param {Array<object>} occluders The occluders; those with an `outline` get their neighbours.
     */
    static _linkOutlines (occluders) {
        const fresh = occluders.filter(o => Array.isArray(o.outline) && !NEIGHBOURS.has(o.outline));
        if (fresh.length === 0) return;
        // Corner -> the edge ends sitting on it. A corner where more than two edges meet (two
        // blocks touching at a point) has no single way on.
        const corners = new Map();
        const key = (x, y) => `${Math.round(x * 100)},${Math.round(y * 100)}`;
        const at = (x, y, line, i, end) => {
            const k = key(x, y);
            const list = corners.get(k);
            if (list) list.push(line, i, end);
            else corners.set(k, [line, i, end]);
        };
        for (const o of fresh) {
            const line = o.outline;
            const ends = new Float32Array(line.length).fill(NaN);
            NEIGHBOURS.set(line, ends);
            for (let i = 0; i + 3 < line.length; i += 4) {
                if (Math.abs(line[i + 2] - line[i]) + Math.abs(line[i + 3] - line[i + 1]) < 1e-6) continue;
                at(line[i], line[i + 1], line, i, 0);
                at(line[i + 2], line[i + 3], line, i, 2);
            }
        }
        for (const list of corners.values()) {
            if (list.length !== 6) continue;
            for (let s = 0; s < 6; s += 3) {
                const line = list[s];
                const i = list[s + 1];
                const end = list[s + 2];
                const other = list[3 - s];
                const j = list[4 - s];
                // The far end of the other edge.
                const far = list[5 - s] === 0 ? 2 : 0;
                const ends = NEIGHBOURS.get(line);
                ends[i + end] = other[j + far];
                ends[i + end + 1] = other[j + far + 1];
            }
        }
    }

    get empty () {
        return this._occluders.length === 0;
    }

    _init () {
        if (this._programs) return true;
        const gl = this._gl;
        let error = '';
        const make = (vs, fs) => twgl.createProgramInfo(gl, [vs, fs], message => {
            error = String(message);
        });
        this._programs = {
            point: make(shaders.pointShadowVertex, shaders.pointShadowFragment),
            sun: make(shaders.sunShadowVertex, shaders.sunShadowFragment),
            object: make(shaders.objectShadowVertex, shaders.objectShadowFragment)
        };
        if (error || Object.values(this._programs).some(p => !p)) {
            this.error = error || 'shadow shaders failed to compile';
            return false;
        }
        this._vao = gl.createVertexArray();
        this._buffer = gl.createBuffer();
        gl.bindVertexArray(this._vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._buffer);
        for (let a = 0; a < 2; a++) {
            gl.enableVertexAttribArray(a);
            gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS_PER_EDGE * 4, a * 16);
            gl.vertexAttribDivisor(a, 1);
        }
        // Object shadows: one instance each, four vec4 attributes.
        this._objectVao = gl.createVertexArray();
        this._objectBuffer = gl.createBuffer();
        gl.bindVertexArray(this._objectVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._objectBuffer);
        for (let a = 0; a < 4; a++) {
            gl.enableVertexAttribArray(a);
            gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS_PER_SHADOW * 4, a * 16);
            gl.vertexAttribDivisor(a, 1);
        }
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        this._polygonTexture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, this._polygonTexture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null);
        return true;
    }

    /**
     * Take the polygons into light-buffer pixels, wound counter-clockwise, with their bounds.
     * @param {Float32Array} projection The projection matrix.
     * @param {number} width Light buffer width.
     * @param {number} height Light buffer height.
     * @param {number} unit Light-buffer pixels per stage unit.
     * @param {string} view 'side', 'top' or 'oblique'.
     */
    prepare (projection, width, height, unit, view) {
        this._edgeCount = 0;
        this._shadowCount = 0;
        this._walls.length = 0;
        this._objects.length = 0;
        this._view = view === 'top' || view === 'oblique' ? view : 'side';
        this._unit = unit;
        const side = this._view === 'side';
        for (const occluder of this._occluders) {
            const src = occluder.points;
            let n = Math.floor(src.length / 2);
            const wall = occluder.kind !== 'object';
            // Object shadows are built from the whole polygon and drawn by one fragment shader
            // that takes at most MAX_POLYGON corners: thin out anything bigger. From above, walls
            // lower than a light are drawn the same way.
            const step = (!wall || !side) && n > MAX_POLYGON ? Math.ceil(n / MAX_POLYGON) : 1;
            n = Math.floor(n / step);
            const pts = new Float32Array(n * 2);
            let minX = Infinity;
            let minY = Infinity;
            let maxX = -Infinity;
            let maxY = -Infinity;
            let area = 0;
            let sx = 0;
            let sy = 0;
            for (let i = 0; i < n; i++) {
                const x = src[i * step * 2];
                const y = src[(i * step * 2) + 1];
                const px = ((((projection[0] * x) + (projection[4] * y) + projection[12]) * 0.5) + 0.5) * width;
                const py = ((((projection[1] * x) + (projection[5] * y) + projection[13]) * 0.5) + 0.5) * height;
                pts[i * 2] = px;
                pts[(i * 2) + 1] = py;
                sx += px;
                sy += py;
                minX = Math.min(minX, px);
                minY = Math.min(minY, py);
                maxX = Math.max(maxX, px);
                maxY = Math.max(maxY, py);
            }
            n = Shadows._clean(pts, n);
            for (let i = 0, j = n - 1; i < n; j = i++) {
                area += (pts[j * 2] * pts[(i * 2) + 1]) - (pts[i * 2] * pts[(j * 2) + 1]);
            }
            if (n < 3 || Math.abs(area) < 1e-3) continue;
            const reversed = area < 0;
            if (reversed) Shadows._reverse(pts, n);
            const lowest = Math.max(0, Number(occluder.z0 ?? occluder.depth) || 0);
            const top = Number(occluder.z1);
            const z1 = Number.isFinite(top) ? Math.max(lowest, top) : Infinity;
            const poly = {
                owner: occluder.owner,
                pts: pts.subarray(0, n * 2),
                n,
                minX,
                minY,
                maxX,
                maxY,
                cx: sx / n,
                cy: sy / n,
                z0: lowest * unit,
                // Side on, a wall fills the whole depth of the scene whatever it says.
                z1: wall && side ? Infinity : z1 * unit,
                upright: !wall && !side && Boolean(occluder.upright),
                base: minY
            };
            // An upright figure made of several shapes (a trunk, a canopy) stands on one line: the
            // lowest point of the whole figure, given in stage units.
            if (poly.upright && Number.isFinite(Number(occluder.base))) {
                const bx = src[0];
                const by = Number(occluder.base);
                const ground = ((((projection[1] * bx) + (projection[5] * by) + projection[13]) * 0.5) + 0.5) * height;
                poly.base = Math.min(minY, ground);
            }
            if (!wall && !Number.isFinite(poly.z1)) poly.z1 = poly.z0;
            if (poly.upright) {
                // How deep it is front to back: given, or a guess from its outline (a fence is thin,
                // a tree round).
                const thick = Number(occluder.thickness);
                poly.back = thick > 0 ? thick * unit :
                    Math.max(Math.min(maxX - minX, maxY - minY) * UPRIGHT_DEPTH, UPRIGHT_MIN_DEPTH * unit);
            }
            // A run of joined walls (a tile map's) gives its outside: edges inside the ground would
            // shade from there as well, and draw a lit rim along every seam.
            poly.outline = null;
            if (Array.isArray(occluder.outline)) {
                const line = occluder.outline;
                const far = NEIGHBOURS.get(line);
                const out = new Float32Array(line.length);
                const on = new Float32Array(line.length);
                for (let i = 0; i < line.length; i += 2) {
                    const x = line[i];
                    const y = line[i + 1];
                    out[i] = ((((projection[0] * x) + (projection[4] * y) + projection[12]) * 0.5) + 0.5) * width;
                    out[i + 1] = ((((projection[1] * x) + (projection[5] * y) + projection[13]) * 0.5) + 0.5) * height;
                    const fx = far ? far[i] : NaN;
                    const fy = far ? far[i + 1] : NaN;
                    on[i] = ((((projection[0] * fx) + (projection[4] * fy) + projection[12]) * 0.5) + 0.5) * width;
                    on[i + 1] = ((((projection[1] * fx) + (projection[5] * fy) + projection[13]) * 0.5) + 0.5) * height;
                }
                // Same winding as the polygon: which way an edge runs says which side faces out.
                if (reversed) {
                    for (const list of [out, on]) {
                        for (let i = 0; i < list.length; i += 4) {
                            const ax = list[i];
                            const ay = list[i + 1];
                            list[i] = list[i + 2];
                            list[i + 1] = list[i + 3];
                            list[i + 2] = ax;
                            list[i + 3] = ay;
                        }
                    }
                }
                poly.outline = out;
                poly.outlineOn = on;
            }
            (wall ? this._walls : this._objects).push(poly);
        }
        // The strip each upright figure takes its light from (sprite.frag): its own shadows, as other
        // objects read them, leave it alone. It runs the width of the whole figure -- every shape of
        // a tree, canopy and trunk -- with some room for the soft edge, but is thin, so that the
        // shadow on the ground does not look cut.
        const spans = new Map();
        for (const poly of this._objects) {
            if (!poly.upright) continue;
            const span = spans.get(poly.owner) || [Infinity, -Infinity, poly.base];
            span[0] = Math.min(span[0], poly.minX);
            span[1] = Math.max(span[1], poly.maxX);
            span[2] = Math.min(span[2], poly.base);
            spans.set(poly.owner, span);
        }
        for (const poly of this._objects) {
            if (!poly.upright) continue;
            const [minX, maxX, base] = spans.get(poly.owner);
            const front = base - (UPRIGHT_FRONT * unit);
            const behind = base + (UPRIGHT_STRIP * unit);
            const left = minX - (3 * unit);
            const right = maxX + (3 * unit);
            poly.standing = {n: 4, pts: new Float32Array([left, front, right, front, right, behind, left, behind])};
        }
    }

    /**
     * Drop repeated corners (a costume outline often ends on its first point again) and corners on a
     * straight line. Both leave edges with no direction, and an edge with no direction would read
     * as facing away from every light, splitting the lit side of the outline in two -- the shadow
     * built from it is then not convex, and mostly vanishes.
     * @param {Float32Array} pts x, y per corner; compacted in place.
     * @param {number} n How many corners.
     * @returns {number} How many are left.
     */
    static _clean (pts, n) {
        let changed = true;
        while (changed && n >= 3) {
            changed = false;
            let k = 0;
            for (let i = 0; i < n; i++) {
                const px = pts[(((i + n - 1) % n) * 2)];
                const py = pts[(((i + n - 1) % n) * 2) + 1];
                const x = pts[i * 2];
                const y = pts[(i * 2) + 1];
                const nx = pts[(((i + 1) % n) * 2)];
                const ny = pts[(((i + 1) % n) * 2) + 1];
                const ax = x - px;
                const ay = y - py;
                const bx = nx - x;
                const by = ny - y;
                const same = (ax * ax) + (ay * ay) < 0.04;
                const lengths = Math.sqrt(((ax * ax) + (ay * ay)) * ((bx * bx) + (by * by)));
                const straight = Math.abs((ax * by) - (ay * bx)) < 1e-3 * lengths;
                if (same || (straight && (ax * bx) + (ay * by) > 0)) {
                    changed = true;
                    continue;
                }
                pts[k * 2] = x;
                pts[(k * 2) + 1] = y;
                k++;
            }
            n = k;
        }
        return n;
    }

    static _reverse (pts, n) {
        for (let i = 0, j = n - 1; i < j; i++, j--) {
            const x = pts[i * 2];
            const y = pts[(i * 2) + 1];
            pts[i * 2] = pts[j * 2];
            pts[(i * 2) + 1] = pts[(j * 2) + 1];
            pts[j * 2] = x;
            pts[(j * 2) + 1] = y;
        }
    }

    /**
     * One wall edge, A to B (counter-clockwise: the wall is on its left), and the far ends of the
     * edges before and after it (NaN when not known). Where the outline turns inward at an end --
     * an inner corner, the foot of a slope -- the wall carries on past that end, and the edge takes
     * the one it turns into along; at an outer corner or a straight join it takes nothing (the
     * shader then measures the rim from the edge's own line, as before).
     * @param {number} ax A x.
     * @param {number} ay A y.
     * @param {number} bx B x.
     * @param {number} by B y.
     * @param {number} px Far end of the edge before A, x.
     * @param {number} py Far end of the edge before A, y.
     * @param {number} nx Far end of the edge after B, x.
     * @param {number} ny Far end of the edge after B, y.
     */
    _push (ax, ay, bx, by, px, py, nx, ny) {
        const need = (this._edgeCount + 1) * FLOATS_PER_EDGE;
        if (need > this._edges.length) {
            const bigger = new Float32Array(this._edges.length * 2);
            bigger.set(this._edges);
            this._edges = bigger;
        }
        const ex = bx - ax;
        const ey = by - ay;
        // Turning right (clockwise) by more than a degree or so is an inner corner.
        const inward = (ux, uy, vx, vy) => ((ux * vy) - (uy * vx)) <
            -0.02 * Math.sqrt(((ux * ux) + (uy * uy)) * ((vx * vx) + (vy * vy)));
        const before = !Number.isNaN(px) && inward(ax - px, ay - py, ex, ey);
        const after = !Number.isNaN(nx) && inward(ex, ey, nx - bx, ny - by);
        const o = this._edgeCount * FLOATS_PER_EDGE;
        this._edges[o] = ax;
        this._edges[o + 1] = ay;
        this._edges[o + 2] = bx;
        this._edges[o + 3] = by;
        this._edges[o + 4] = before ? px : ax;
        this._edges[o + 5] = before ? py : ay;
        this._edges[o + 6] = after ? nx : bx;
        this._edges[o + 7] = after ? ny : by;
        this._edgeCount++;
    }

    /**
     * Push one edge of a wall's outline.
     * @param {object} poly The wall.
     * @param {number} i Offset of the edge in its outline.
     */
    _pushOutlineEdge (poly, i) {
        const line = poly.outline;
        const on = poly.outlineOn;
        this._push(line[i], line[i + 1], line[i + 2], line[i + 3], on[i], on[i + 1], on[i + 2], on[i + 3]);
    }

    /**
     * Push one edge of a wall's polygon.
     * @param {object} poly The wall.
     * @param {number} i The edge runs from corner i to corner i + 1.
     */
    _pushPolygonEdge (poly, i) {
        const p = poly.pts;
        const n = poly.n;
        const h = (i + n - 1) % n;
        const j = (i + 1) % n;
        const k = (i + 2) % n;
        this._push(p[i * 2], p[(i * 2) + 1], p[j * 2], p[(j * 2) + 1],
            p[h * 2], p[(h * 2) + 1], p[k * 2], p[(k * 2) + 1]);
    }

    static _inside (poly, x, y) {
        let inside = false;
        const p = poly.pts;
        for (let i = 0, j = poly.n - 1; i < poly.n; j = i++) {
            const xi = p[i * 2];
            const yi = p[(i * 2) + 1];
            const xj = p[j * 2];
            const yj = p[(j * 2) + 1];
            if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi) / (yj - yi)) + xi)) inside = !inside;
        }
        return inside;
    }

    /**
     * Gather the wall edges within reach of a point light: all of them, since the side facing the
     * light shades the inside of the wall and the side facing away casts the shadow. Seen from
     * above, a wall lower than the light is left to collectObjectsForPoint instead.
     * @param {number} cx Light x.
     * @param {number} cy Light y.
     * @param {number} reach Light radius.
     * @param {*} owner The light's owner, whose own walls cast nothing.
     * @param {number} heightPx How high the light is.
     * @returns {?{start: number, count: number}} Its slice of the edge buffer, or null.
     */
    collectPoint (cx, cy, reach, owner, heightPx) {
        const start = this._edgeCount;
        for (const poly of this._walls) {
            if (owner !== null && typeof owner !== 'undefined' && poly.owner === owner) continue;
            if (poly.z1 < heightPx * NEAR_LIGHT) continue;
            if (poly.maxX < cx - reach || poly.minX > cx + reach || poly.maxY < cy - reach || poly.minY > cy + reach) {
                continue;
            }
            if (cx >= poly.minX && cx <= poly.maxX && cy >= poly.minY && cy <= poly.maxY &&
                Shadows._inside(poly, cx, cy)) continue;
            const line = poly.outline;
            if (line) {
                for (let i = 0; i < line.length; i += 4) {
                    const ax = line[i];
                    const ay = line[i + 1];
                    const ex = line[i + 2] - ax;
                    const ey = line[i + 3] - ay;
                    const len2 = (ex * ex) + (ey * ey) || 1;
                    const t = Math.max(0, Math.min(1, (((cx - ax) * ex) + ((cy - ay) * ey)) / len2));
                    const dx = ax + (ex * t) - cx;
                    const dy = ay + (ey * t) - cy;
                    if ((dx * dx) + (dy * dy) <= reach * reach) this._pushOutlineEdge(poly, i);
                }
                continue;
            }
            const p = poly.pts;
            for (let i = 0; i < poly.n; i++) {
                const j = (i + 1) % poly.n;
                const ax = p[i * 2];
                const ay = p[(i * 2) + 1];
                const bx = p[j * 2];
                const by = p[(j * 2) + 1];
                const ex = bx - ax;
                const ey = by - ay;
                const len2 = (ex * ex) + (ey * ey) || 1;
                const t = Math.max(0, Math.min(1, (((cx - ax) * ex) + ((cy - ay) * ey)) / len2));
                const dx = ax + (ex * t) - cx;
                const dy = ay + (ey * t) - cy;
                if ((dx * dx) + (dy * dy) > reach * reach) continue;
                this._pushPolygonEdge(poly, i);
            }
        }
        const count = this._edgeCount - start;
        return count > 0 ? {start, count} : null;
    }

    /**
     * Where a light should cast from when it has poked into a wall (a lantern held against one): the
     * nearest point just outside. Casting from inside would leave that one wall out and let the
     * neighbours shade the rest, which lights up a slab of solid ground.
     * @param {number} cx Light x.
     * @param {number} cy Light y.
     * @param {*} owner The light's owner, whose own walls do not count.
     * @param {number} limit How far it may move; deeper than this it stays where it is.
     * @returns {?Array<number>} [x, y], or null when it is not inside anything.
     */
    outOfWalls (cx, cy, owner, limit) {
        let x = cx;
        let y = cy;
        let moved = false;
        for (let turn = 0; turn < 4; turn++) {
            let inside = null;
            for (const poly of this._walls) {
                if (owner !== null && typeof owner !== 'undefined' && poly.owner === owner) continue;
                if (x >= poly.minX && x <= poly.maxX && y >= poly.minY && y <= poly.maxY && Shadows._inside(poly, x, y)) {
                    inside = poly;
                    break;
                }
            }
            if (!inside) break;
            const p = inside.pts;
            let best = Infinity;
            let bx = x;
            let by = y;
            for (let i = 0; i < inside.n; i++) {
                const j = (i + 1) % inside.n;
                const ex = p[j * 2] - p[i * 2];
                const ey = p[(j * 2) + 1] - p[(i * 2) + 1];
                const len2 = (ex * ex) + (ey * ey) || 1;
                const t = Math.max(0, Math.min(1, (((x - p[i * 2]) * ex) + ((y - p[(i * 2) + 1]) * ey)) / len2));
                const qx = p[i * 2] + (ex * t);
                const qy = p[(i * 2) + 1] + (ey * t);
                const d = ((qx - x) * (qx - x)) + ((qy - y) * (qy - y));
                if (d < best) {
                    best = d;
                    bx = qx;
                    by = qy;
                }
            }
            const d = Math.sqrt(best) || 1;
            x = bx + (((bx - x) / d) * 1.5);
            y = by + (((by - y) / d) * 1.5);
            moved = true;
        }
        if (!moved || Math.hypot(x - cx, y - cy) > limit) return null;
        return [x, y];
    }

    /**
     * Gather every wall edge for the sun. Only side on: from above, walls are as high as they are
     * and their sun shadows are finite (collectObjectsForSun).
     * @returns {?{start: number, count: number}} Its slice of the edge buffer, or null.
     */
    collectSun () {
        if (this._view !== 'side') return null;
        const start = this._edgeCount;
        for (const poly of this._walls) {
            if (poly.outline) {
                for (let i = 0; i < poly.outline.length; i += 4) this._pushOutlineEdge(poly, i);
                continue;
            }
            for (let i = 0; i < poly.n; i++) this._pushPolygonEdge(poly, i);
        }
        const count = this._edgeCount - start;
        return count > 0 ? {start, count} : null;
    }

    /* ---------------------------------------------------------------- object shadows */

    /**
     * The convex hull of `count` points in `this._points`, counter-clockwise, into `this._hull`
     * (monotone chain).
     * @param {number} count How many points.
     * @returns {number} How many corners the hull has.
     */
    _hullOf (count) {
        const p = this._points;
        const order = this._order;
        order.length = count;
        for (let i = 0; i < count; i++) order[i] = i;
        order.sort((a, b) => (p[a * 2] - p[b * 2]) || (p[(a * 2) + 1] - p[(b * 2) + 1]));
        const h = this._hull;
        let k = 0;
        const cross = (o, a, b) => ((h[(a * 2)] - h[o * 2]) * (p[(b * 2) + 1] - h[(o * 2) + 1])) -
            ((h[(a * 2) + 1] - h[(o * 2) + 1]) * (p[b * 2] - h[o * 2]));
        const put = i => {
            h[k * 2] = p[i * 2];
            h[(k * 2) + 1] = p[(i * 2) + 1];
            k++;
        };
        for (let n = 0; n < count; n++) {
            const i = order[n];
            while (k >= 2 && cross(k - 2, k - 1, i) <= 1e-9) k--;
            put(i);
        }
        const lower = k + 1;
        for (let n = count - 2; n >= 0; n--) {
            const i = order[n];
            while (k >= lower && cross(k - 2, k - 1, i) <= 1e-9) k--;
            put(i);
        }
        return Math.max(0, k - 1);
    }

    /**
     * The hull of two copies of a convex polygon into `this._hull`, without sorting: an edge facing
     * the light keeps its near copy, one facing away its far copy, and where the two meet the
     * outline runs from one copy to the other.
     * @param {object} poly The object (counter-clockwise).
     * @param {Float64Array} near Its near copy, x, y per corner.
     * @param {Float64Array} far Its far copy.
     * @param {number} tx Toward the light: a direction (sun), or the light's position (point).
     * @param {number} ty The same, y.
     * @param {boolean} point Whether (tx, ty) is a position.
     * @returns {number} How many corners the hull has.
     */
    _prismHull (poly, near, far, tx, ty, point) {
        const src = poly.pts;
        const n = poly.n;
        const h = this._hull;
        const faces = this._faces || (this._faces = new Uint8Array(MAX_POLYGON * 4));
        for (let i = 0; i < n; i++) {
            const j = i + 1 < n ? i + 1 : 0;
            const ax = src[i * 2];
            const ay = src[(i * 2) + 1];
            // Outward normal of a counter-clockwise edge: (dy, -dx).
            const nx = src[(j * 2) + 1] - ay;
            const ny = -(src[j * 2] - ax);
            const dx = point ? tx - ax : tx;
            const dy = point ? ty - ay : ty;
            faces[i] = (nx * dx) + (ny * dy) > 0 ? 1 : 0;
        }
        // An edge with no length faces nowhere: it takes the facing of the edge before it, so the
        // lit side stays in one piece and the hull stays convex.
        for (let i = 0; i < n; i++) {
            const j = i + 1 < n ? i + 1 : 0;
            if (Math.abs(src[j * 2] - src[i * 2]) + Math.abs(src[(j * 2) + 1] - src[(i * 2) + 1]) < 1e-4) {
                faces[i] = faces[i > 0 ? i - 1 : n - 1];
            }
        }
        let k = 0;
        const put = (from, i) => {
            h[k * 2] = from[i * 2];
            h[(k * 2) + 1] = from[(i * 2) + 1];
            k++;
        };
        for (let i = 0; i < n; i++) {
            const before = faces[i > 0 ? i - 1 : n - 1];
            const after = faces[i];
            if (before && after) {
                put(near, i);
            } else if (!before && !after) {
                put(far, i);
            } else if (before) {
                put(near, i);
                put(far, i);
            } else {
                put(far, i);
                put(near, i);
            }
        }
        return k;
    }

    /**
     * Queue one shadow: the hull in `this._hull`, the footprint to leave out (or none), which
     * channel, and how its edge softens.
     * @param {number} corners Hull corners.
     * @param {?object} foot The object whose own footprint the shadow leaves alone.
     * @param {number} channel FLOATING, GROUNDED or UPRIGHT (shadowShaders.js).
     * @param {Array<number>} soft [origin x, origin y, direction x, direction y, mode (0 point,
     *   1 sun), rate, start, least]: the penumbra is max(least, rate * (distance - start)), the
     *   distance measured from the origin (point) or along the direction (sun).
     * @param {Array<number>} clip min.xy, max.xy the shadow has to reach into.
     */
    _queue (corners, foot, channel, soft, clip) {
        if (corners < 3) return;
        const h = this._hull;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let widest = soft[7];
        for (let i = 0; i < corners; i++) {
            const x = h[i * 2];
            const y = h[(i * 2) + 1];
            minX = Math.min(minX, x);
            minY = Math.min(minY, y);
            maxX = Math.max(maxX, x);
            maxY = Math.max(maxY, y);
            const ox = x - soft[0];
            const oy = y - soft[1];
            const along = soft[4] < 0.5 ?
                Math.sqrt((ox * ox) + (oy * oy)) :
                ((x - soft[0]) * soft[2]) + ((y - soft[1]) * soft[3]);
            widest = Math.max(widest, soft[5] * (along - soft[6]));
        }
        const pad = widest + 1;
        minX -= pad;
        minY -= pad;
        maxX += pad;
        maxY += pad;
        if (maxX < clip[0] || minX > clip[2] || maxY < clip[1] || minY > clip[3]) return;
        const row = this._shadowCount;
        const need = (row + 1) * FLOATS_PER_SHADOW;
        if (need > this._shadowData.length) {
            const bigger = new Float32Array(this._shadowData.length * 2);
            bigger.set(this._shadowData);
            this._shadowData = bigger;
        }
        if ((row + 1) * ROW * 2 > this._rowData.length) {
            const bigger = new Float32Array(this._rowData.length * 2);
            bigger.set(this._rowData);
            this._rowData = bigger;
        }
        const r = this._rowData;
        const base = row * ROW * 2;
        for (let i = 0; i < corners * 2; i++) r[base + i] = h[i];
        const footCount = foot ? foot.n : 0;
        if (foot) r.set(foot.pts, base + (MAX_HULL * 2));
        const d = this._shadowData;
        const o = row * FLOATS_PER_SHADOW;
        d[o] = minX;
        d[o + 1] = minY;
        d[o + 2] = maxX;
        d[o + 3] = maxY;
        d[o + 4] = row;
        d[o + 5] = corners;
        d[o + 6] = footCount;
        d[o + 7] = channel;
        for (let i = 0; i < 8; i++) d[o + 8 + i] = soft[i];
        this._shadowCount++;
    }

    /**
     * Where a point `z` above the surface lands, projected from a light `h` above it: the factor
     * to scale its offset from the light's foot by.
     * @param {number} z Height of the point.
     * @param {number} h Height of the light.
     * @returns {number} The factor.
     */
    static _fromLight (z, h) {
        return h / (h - Math.min(z, h * NEAR_LIGHT));
    }

    /**
     * How much of an upright figure's shadow a point light keeps: less as the light comes straight
     * above the figure, when the figure reaches up near the light (see OVERHEAD_FADE).
     * @param {object} poly The upright occluder.
     * @param {number} cx Light foot x.
     * @param {number} cy Light foot y.
     * @param {number} heightPx How high the light is.
     * @param {number} unit Light-buffer pixels per stage unit.
     * @returns {number} 0 (no shadow) to 1.
     */
    static _overhead (poly, cx, cy, heightPx, unit) {
        const tall = (poly.maxY - poly.base) / Math.max(heightPx, 1e-3);
        const reach = smoothstep(OVERHEAD_FROM, OVERHEAD_TO, tall);
        if (reach <= 0) return 1;
        const p = poly.standing.pts;
        const dx = Math.max(p[0] - cx, 0, cx - p[2]);
        const dy = Math.max(p[1] - cy, 0, cy - p[5]);
        const near = 1 - smoothstep(0, OVERHEAD_FADE * unit, Math.sqrt((dx * dx) + (dy * dy)));
        return 1 - (near * reach);
    }

    /**
     * The thickness, front to back, given to an upright silhouette: half its width, or more.
     * @param {object} poly The occluder.
     * @returns {number} Thickness in light-buffer pixels.
     */
    static _thickness (poly) {
        return poly.back;
    }

    /**
     * Queue the object shadows a point light casts within its reach.
     * @param {number} cx Light x (its foot, straight below it).
     * @param {number} cy Light y.
     * @param {number} reach Light radius.
     * @param {number} heightPx How high the light is.
     * @param {number} sourceRadius Light source radius.
     * @param {*} owner The light's owner, whose own objects cast nothing.
     * @returns {?{start: number, count: number}} Its slice of the object shadows, or null.
     */
    collectObjectsForPoint (cx, cy, reach, heightPx, sourceRadius, owner) {
        const start = this._shadowCount;
        const clip = [cx - reach, cy - reach, cx + reach, cy + reach];
        const hasOwner = owner !== null && typeof owner !== 'undefined';
        const p = this._points;
        const near = this._near;
        const far = this._far;
        const soft = [cx, cy, 0, 0, 0, 0, 0, 0];
        const each = (poly, isWall) => {
            if (hasOwner && poly.owner === owner) return;
            if (poly.maxX < clip[0] - reach || poly.minX > clip[2] + reach ||
                poly.maxY < clip[1] - reach || poly.minY > clip[3] + reach) return;
            if (isWall && poly.z1 >= heightPx * NEAR_LIGHT) return;
            if (poly.z0 >= heightPx * NEAR_LIGHT) return;
            const src = poly.pts;
            let count = 0;
            const footX = poly.cx;
            let footY = poly.cy;
            if (poly.upright) {
                // Every corner stands as high as it is drawn above the lowest point, on the ground
                // at that lowest line; a second copy stands a little further back, so the shadow of
                // something round is not a sliver when the light is off to its side.
                const base = poly.base;
                const back = Shadows._thickness(poly);
                footY = base + (back / 2);
                for (let i = 0; i < poly.n; i++) {
                    const x = src[i * 2];
                    const z = src[(i * 2) + 1] - base;
                    const k = Shadows._fromLight(z, heightPx);
                    for (let b = 0; b < 2; b++) {
                        const gy = base + (b * back);
                        p[count * 2] = cx + ((x - cx) * k);
                        p[(count * 2) + 1] = cy + ((gy - cy) * k);
                        count++;
                    }
                }
            }
            let corners;
            if (poly.upright) {
                soft[2] = Shadows._overhead(poly, cx, cy, heightPx, this._unit);
                if (soft[2] <= 0.002) return;
                corners = this._hullOf(count);
            } else {
                soft[2] = 1;
                const k0 = Shadows._fromLight(poly.z0, heightPx);
                const k1 = Shadows._fromLight(poly.z1, heightPx);
                for (let i = 0; i < poly.n; i++) {
                    const x = src[i * 2] - cx;
                    const y = src[(i * 2) + 1] - cy;
                    near[i * 2] = cx + (x * k0);
                    near[(i * 2) + 1] = cy + (y * k0);
                    far[i * 2] = cx + (x * k1);
                    far[(i * 2) + 1] = cy + (y * k1);
                }
                corners = this._prismHull(poly, near, far, cx, cy, true);
            }
            // Sharp where it touches the object, softer the further the light carries it.
            const fx = footX - cx;
            const fy = footY - cy;
            const sharp = Math.max(1, Math.sqrt((fx * fx) + (fy * fy)));
            const grounded = poly.upright || poly.z0 < 0.5;
            soft[5] = sourceRadius / sharp;
            soft[6] = sharp;
            soft[7] = grounded ? 0 : sourceRadius * (Shadows._fromLight(poly.z0, heightPx) - 1);
            const own = poly.upright ? poly.standing : (grounded ? poly : null);
            this._queue(corners, own, poly.upright ? UPRIGHT : (grounded ? GROUNDED : FLOATING), soft, clip);
        };
        for (const poly of this._objects) each(poly, false);
        if (this._view !== 'side') {
            for (const poly of this._walls) each(poly, true);
        }
        const count = this._shadowCount - start;
        return count > 0 ? {start, count} : null;
    }

    /**
     * Queue the object shadows from the sun: every point of an object slides away from it by its
     * height / tan(elevation), and the edge softens with the sun's own size the further it goes.
     * Seen from above, walls are objects of their own height here.
     * @param {number} dx Sun direction x (toward it).
     * @param {number} dy Sun direction y.
     * @param {number} elevation Sun elevation (radians).
     * @param {number} halfAngle Half the sun's angular size (radians).
     * @param {number} width Light buffer width.
     * @param {number} height Light buffer height.
     * @returns {?{start: number, count: number}} Its slice of the object shadows, or null.
     */
    collectObjectsForSun (dx, dy, elevation, halfAngle, width, height) {
        const start = this._shadowCount;
        const clip = [0, 0, width, height];
        const lift = Math.max(Math.tan(elevation), 0.05);
        // Far enough to leave the screen: endless walls and very tall things.
        const longest = Math.hypot(width, height) * 1.5;
        const rate = Math.tan(halfAngle) / Math.max(Math.cos(elevation), 0.05);
        const awayX = -dx;
        const awayY = -dy;
        const p = this._points;
        const near = this._near;
        const far = this._far;
        const soft = [0, 0, awayX, awayY, 1, rate, 0, 0];
        const each = poly => {
            const src = poly.pts;
            let count = 0;
            const footX = poly.cx;
            let footY = poly.cy;
            if (poly.upright) {
                const base = poly.base;
                const back = Shadows._thickness(poly);
                footY = base + (back / 2);
                for (let i = 0; i < poly.n; i++) {
                    const x = src[i * 2];
                    const along = Math.min((src[(i * 2) + 1] - base) / lift, longest);
                    for (let b = 0; b < 2; b++) {
                        p[count * 2] = x + (awayX * along);
                        p[(count * 2) + 1] = base + (b * back) + (awayY * along);
                        count++;
                    }
                }
            }
            let corners;
            if (poly.upright) {
                corners = this._hullOf(count);
            } else {
                const s0 = Math.min(poly.z0 / lift, longest);
                const s1 = Math.min(poly.z1 / lift, longest);
                if (s1 <= 0) return;
                for (let i = 0; i < poly.n; i++) {
                    const x = src[i * 2];
                    const y = src[(i * 2) + 1];
                    near[i * 2] = x + (awayX * s0);
                    near[(i * 2) + 1] = y + (awayY * s0);
                    far[i * 2] = x + (awayX * s1);
                    far[(i * 2) + 1] = y + (awayY * s1);
                }
                corners = this._prismHull(poly, near, far, dx, dy, false);
            }
            // Measured along the shadow from the far edge of the footprint, where it starts sharp.
            let edge = -Infinity;
            for (let i = 0; i < poly.n; i++) {
                edge = Math.max(edge, ((src[i * 2] - footX) * awayX) + ((src[(i * 2) + 1] - footY) * awayY));
            }
            const grounded = poly.upright || poly.z0 < 0.5;
            soft[0] = footX;
            soft[1] = footY;
            soft[6] = poly.upright ? 0 : edge;
            soft[7] = grounded ? 0 : rate * Math.min(poly.z0 / lift, longest);
            const own = poly.upright ? poly.standing : (grounded ? poly : null);
            this._queue(corners, own, poly.upright ? UPRIGHT : (grounded ? GROUNDED : FLOATING), soft, clip);
        };
        for (const poly of this._objects) each(poly);
        if (this._view !== 'side') {
            for (const poly of this._walls) each(poly);
        }
        const count = this._shadowCount - start;
        return count > 0 ? {start, count} : null;
    }

    /* ---------------------------------------------------------------- GPU */

    /**
     * Send this frame's gathered edges and object shadows to the GPU.
     * @returns {boolean} false if the shadow shaders could not be set up.
     */
    upload () {
        if (!this._init()) return false;
        const gl = this._gl;
        gl.bindBuffer(gl.ARRAY_BUFFER, this._buffer);
        gl.bufferData(gl.ARRAY_BUFFER, this._edges.subarray(0, Math.max(1, this._edgeCount) * FLOATS_PER_EDGE),
            gl.STREAM_DRAW);
        const rows = this._shadowCount;
        if (rows > 0) {
            gl.bindBuffer(gl.ARRAY_BUFFER, this._objectBuffer);
            gl.bufferData(gl.ARRAY_BUFFER, this._shadowData.subarray(0, rows * FLOATS_PER_SHADOW), gl.STREAM_DRAW);
            gl.bindTexture(gl.TEXTURE_2D, this._polygonTexture);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            if (rows > this._rowCapacity) {
                this._rowCapacity = Math.max(rows, this._rowCapacity * 2, 64);
                gl.texImage2D(gl.TEXTURE_2D, 0, gl.RG32F, ROW, this._rowCapacity, 0, gl.RG, gl.FLOAT, null);
            }
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, ROW, rows, gl.RG, gl.FLOAT,
                this._rowData.subarray(0, rows * ROW * 2));
            gl.bindTexture(gl.TEXTURE_2D, null);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
        this.stats.edges = this._edgeCount;
        this.stats.shadows = rows;
        return true;
    }

    _drawSlice (program, slice, uniforms) {
        const gl = this._gl;
        gl.useProgram(program.program);
        twgl.setUniforms(program, uniforms);
        gl.bindVertexArray(this._vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._buffer);
        const offset = slice.start * FLOATS_PER_EDGE * 4;
        for (let a = 0; a < 2; a++) {
            gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS_PER_EDGE * 4, offset + (a * 16));
        }
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, slice.count);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }

    /**
     * Add one point light's wall occlusion into the bound (cleared) mask target.
     * @param {{start: number, count: number}} slice Its edges.
     * @param {number} cx Light x.
     * @param {number} cy Light y.
     * @param {number} sourceRadius Light source radius.
     * @param {number} reach Light radius.
     * @param {number} penetration How far light gets into a wall facing it.
     * @param {number} width Light buffer width.
     * @param {number} height Light buffer height.
     */
    drawPoint (slice, cx, cy, sourceRadius, reach, penetration, width, height) {
        this._drawSlice(this._programs.point, slice, {
            u_light: [cx, cy, sourceRadius, reach],
            u_penetration: penetration,
            u_size: [width, height]
        });
    }

    /**
     * Add the sun's wall occlusion into the bound (cleared) mask target.
     * @param {{start: number, count: number}} slice Its edges.
     * @param {number} dx Sun direction x.
     * @param {number} dy Sun direction y.
     * @param {number} halfAngle Half the sun's angular size (radians).
     * @param {number} penetration How far light gets into a wall facing it.
     * @param {number} width Light buffer width.
     * @param {number} height Light buffer height.
     */
    drawSun (slice, dx, dy, halfAngle, penetration, width, height) {
        this._drawSlice(this._programs.sun, slice, {
            u_sun: [dx, dy, halfAngle, Math.hypot(width, height) * 1.5],
            u_penetration: penetration,
            u_size: [width, height]
        });
    }

    /**
     * Add a slice of the queued object shadows into the bound mask target (green and blue).
     * @param {{start: number, count: number}} slice Which of them.
     * @param {number} width Light buffer width.
     * @param {number} height Light buffer height.
     */
    drawObjects (slice, width, height) {
        const gl = this._gl;
        const program = this._programs.object;
        gl.useProgram(program.program);
        twgl.setUniforms(program, {u_size: [width, height], u_polygons: this._polygonTexture});
        gl.bindVertexArray(this._objectVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this._objectBuffer);
        for (let a = 0; a < 4; a++) {
            gl.vertexAttribPointer(a, 4, gl.FLOAT, false, FLOATS_PER_SHADOW * 4,
                (slice.start * FLOATS_PER_SHADOW * 4) + (a * 16));
        }
        gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, slice.count);
        gl.bindVertexArray(null);
        gl.bindBuffer(gl.ARRAY_BUFFER, null);
    }

    get hasObjects () {
        return this._objects.length > 0 || (this._view !== 'side' && this._walls.length > 0);
    }

    dispose () {
        const gl = this._gl;
        if (this._programs) {
            for (const p of Object.values(this._programs)) {
                if (p) gl.deleteProgram(p.program);
            }
        }
        if (this._vao) gl.deleteVertexArray(this._vao);
        if (this._objectVao) gl.deleteVertexArray(this._objectVao);
        if (this._buffer) gl.deleteBuffer(this._buffer);
        if (this._objectBuffer) gl.deleteBuffer(this._objectBuffer);
        if (this._polygonTexture) gl.deleteTexture(this._polygonTexture);
        this._programs = null;
        this._vao = null;
        this._objectVao = null;
        this._buffer = null;
        this._objectBuffer = null;
        this._polygonTexture = null;
        this._rowCapacity = 0;
    }

    /**
     * The context was lost and has come back: every GL object is already gone, so forget them
     * without deleting (deleting an object of the lost context is an error). They are made again
     * on first use.
     */
    forgetContext () {
        this._programs = null;
        this._vao = null;
        this._objectVao = null;
        this._buffer = null;
        this._objectBuffer = null;
        this._polygonTexture = null;
        this._rowCapacity = 0;
    }
}

Shadows.MAX_POLYGON = MAX_POLYGON;

module.exports = Shadows;
