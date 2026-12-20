/**
 * Soft shadows (see Shadows.js for the two kinds of occluder).
 *
 * Walls, from their edges. Each edge is drawn as a quad covering the region behind it as seen from
 * the light, and every pixel there works out, exactly, how much of the light's disc the edge hides:
 * the angle the edge spans as seen from the pixel, overlapped with the angle the disc spans, weighted
 * by the disc's chord so the penumbra has the smooth profile a round source casts. The penumbra so
 * widens with distance from the wall and narrows to nothing where the shadow starts.
 *   An edge facing away from the light casts the shadow behind the wall. An edge facing the light
 * shades the inside of the wall: the light gets `u_penetration` pixels in and fades out, so walls
 * show a lit rim on the side toward the light and are dark inside.
 * The mask's red channel adds the edges up (clamped when the light is read).
 *
 * Objects, from one convex polygon each, into the green or blue channel: see objectShadowFragment.
 */

const PI = '3.14159265';

const common = `
float chordArea (float x) {
    x = clamp(x, -1.0, 1.0);
    return (x * sqrt(1.0 - x * x) + asin(x)) / ${PI};
}
float signedAngle (vec2 from, vec2 to) {
    return atan(from.x * to.y - from.y * to.x, dot(from, to));
}
float toSegment (vec2 p, vec2 a, vec2 b) {
    vec2 e = b - a;
    float t = clamp(dot(p - a, e) / max(dot(e, e), 0.0001), 0.0, 1.0);
    return length(p - (a + e * t));
}
// How much of the wall's thickness the light has to go through at this pixel: all of it behind an
// edge facing away from the light; behind one facing it, fading in over the penetration depth.
//   The depth is measured from the edge's line. Past an end where the outline turns inward (the
// foot of a slope, an inner corner) the wall goes on under the next face, so there it is measured
// from that face instead (ends: the far ends of the edges before A and after B, or A and B
// themselves at an outer corner). Otherwise light grazing the ground just before the foot of a
// slope would light a long thin wedge under the slope, a few pixels below the ground's line.
float throughWall (vec2 p, vec2 a, vec2 b, vec4 ends, vec2 towardLight, float penetration) {
    vec2 edge = b - a;
    float len = max(length(edge), 0.0001);
    vec2 outward = vec2(edge.y, -edge.x) / len;
    if (dot(outward, towardLight) <= 0.0) return 1.0;
    float along = dot(p - a, edge) / (len * len);
    float depth = abs(dot(p - a, outward));
    if (along > 1.0 && ends.zw != b) depth = toSegment(p, b, ends.zw);
    else if (along < 0.0 && ends.xy != a) depth = toSegment(p, ends.xy, a);
    return smoothstep(0.0, max(penetration, 0.5), depth);
}
`;

const quad = `
    int id = gl_VertexID;
    vec2 p = id == 0 || id == 3 ? a : id == 1 ? b : id == 2 || id == 4 ? b2 : a2;
    gl_Position = vec4(p / u_size * 2.0 - 1.0, 0.0, 1.0);
    v_edge = a_edge;
    v_ends = a_ends;
`;

/* Point light: u_light = centre.xy, source radius, reach (light-buffer pixels). */
const pointShadowVertex = `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_edge; // A.xy, B.xy
layout(location = 1) in vec4 a_ends; // see throughWall
uniform vec4 u_light;
uniform vec2 u_size;
flat out vec4 v_edge;
flat out vec4 v_ends;

vec2 outer (vec2 point, vec2 other, vec2 centre, float radius) {
    // The ray from the far side of the disc through this end bounds the penumbra.
    vec2 across = normalize(vec2(-(point.y - centre.y), point.x - centre.x) + vec2(1e-6));
    if (dot(across, other - point) < 0.0) across = -across;
    return normalize(point - (centre + across * radius));
}

// The ray, stretched so that it gets one unit straight away from the edge.
vec2 extend (vec2 ray, vec2 away) {
    float out_ = dot(ray, away);
    if (out_ < 0.02) {
        ray += away * (0.02 - out_);
        out_ = 0.02;
    }
    return ray / out_;
}

void main() {
    vec2 a = a_edge.xy;
    vec2 b = a_edge.zw;
    // Far enough straight away from the edge, not just along the ray: a long edge the light grazes has
    // rays nearly parallel to it, and a fixed length would end the shadow a little way in. With the
    // light right against a short edge the disc's outer rays can even lean back toward its side.
    vec2 away = normalize(vec2(-(b.y - a.y), b.x - a.x) + vec2(1e-6));
    if (dot(away, (a + b) * 0.5 - u_light.xy) < 0.0) away = -away;
    float far = u_light.w * 2.5;
    vec2 a2 = a + extend(outer(a, b, u_light.xy, u_light.z), away) * far;
    vec2 b2 = b + extend(outer(b, a, u_light.xy, u_light.z), away) * far;
${quad}
}
`;

const pointShadowFragment = `#version 300 es
precision highp float;
flat in vec4 v_edge;
flat in vec4 v_ends;
uniform vec4 u_light;
uniform float u_penetration;
out vec4 o_occlusion;
${common}
void main() {
    vec2 p = gl_FragCoord.xy;
    vec2 a = v_edge.xy;
    vec2 b = v_edge.zw;
    vec2 centre = u_light.xy;
    vec2 edge = b - a;
    // Only behind the edge, as seen from the light.
    float sideP = edge.x * (p.y - a.y) - edge.y * (p.x - a.x);
    float sideL = edge.x * (centre.y - a.y) - edge.y * (centre.x - a.x);
    if (sideP * sideL >= 0.0) discard;
    vec2 toLight = centre - p;
    float distance = length(toLight);
    float radius = max(u_light.z, 0.5);
    if (distance <= radius || distance > u_light.w) discard;
    vec2 dir = toLight / distance;
    float spread = radius / distance;
    float ta = signedAngle(dir, a - p);
    float tb = signedAngle(dir, b - p);
    float lo = min(ta, tb);
    float hi = max(ta, tb);
    if (hi - lo >= ${PI}) discard;
    float halfAngle = asin(spread);
    lo = clamp(lo, -halfAngle, halfAngle);
    hi = clamp(hi, -halfAngle, halfAngle);
    float hidden = chordArea(sin(hi) / spread) - chordArea(sin(lo) / spread);
    hidden *= throughWall(p, a, b, v_ends, centre - a, u_penetration);
    o_occlusion = vec4(max(hidden, 0.0), 0.0, 0.0, 0.0);
}
`;

/* Sun or moon: u_sun = unit direction toward it (pixels), half its angular size, far distance. */
const sunShadowVertex = `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_edge;
layout(location = 1) in vec4 a_ends;
uniform vec4 u_sun;
uniform vec2 u_size;
flat out vec4 v_edge;
flat out vec4 v_ends;

vec2 rotate (vec2 v, float angle) {
    float c = cos(angle);
    float s = sin(angle);
    return vec2(c * v.x - s * v.y, s * v.x + c * v.y);
}

vec2 outer (vec2 point, vec2 other) {
    vec2 away = -u_sun.xy;
    vec2 left = rotate(away, u_sun.z);
    vec2 right = rotate(away, -u_sun.z);
    return dot(left, point - other) > dot(right, point - other) ? left : right;
}

void main() {
    vec2 a = a_edge.xy;
    vec2 b = a_edge.zw;
    vec2 a2 = a + outer(a, b) * u_sun.w;
    vec2 b2 = b + outer(b, a) * u_sun.w;
${quad}
}
`;

const sunShadowFragment = `#version 300 es
precision highp float;
flat in vec4 v_edge;
flat in vec4 v_ends;
uniform vec4 u_sun;
uniform float u_penetration;
out vec4 o_occlusion;
${common}
void main() {
    vec2 p = gl_FragCoord.xy;
    vec2 a = v_edge.xy;
    vec2 b = v_edge.zw;
    vec2 dir = u_sun.xy;
    vec2 edge = b - a;
    float sideP = edge.x * (p.y - a.y) - edge.y * (p.x - a.x);
    float sideL = edge.x * dir.y - edge.y * dir.x;
    if (sideP * sideL >= 0.0) discard;
    float halfAngle = max(u_sun.z, 0.001);
    float spread = sin(halfAngle);
    float ta = signedAngle(dir, a - p);
    float tb = signedAngle(dir, b - p);
    float lo = clamp(min(ta, tb), -halfAngle, halfAngle);
    float hi = clamp(max(ta, tb), -halfAngle, halfAngle);
    if (max(ta, tb) - min(ta, tb) >= ${PI}) discard;
    float hidden = chordArea(sin(hi) / spread) - chordArea(sin(lo) / spread);
    hidden *= throughWall(p, a, b, v_ends, dir, u_penetration);
    o_occlusion = vec4(max(hidden, 0.0), 0.0, 0.0, 0.0);
}
`;

/*
 * An object's shadow: one convex polygon per light and object, worked out on the CPU (Shadows.js),
 * covered with a soft edge -- the part of a disc as wide as the penumbra that the polygon covers,
 * from the signed distance to it. The penumbra grows with how far the light has carried the shadow
 * from the object: sharp at a post's foot, soft at the end of its streak.
 *   The polygons sit one per row in u_polygons (light-buffer pixels): the shadow's corners, then
 * from texel 64 the object's own footprint, which a shadow never covers (an object standing on the
 * surface does not darken itself).
 */
const objectShadowVertex = `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_bounds; // where the shadow lands, padded: min.xy, max.xy
layout(location = 1) in vec4 a_info;   // row, shadow corners, footprint corners, kind (Shadows.js)
layout(location = 2) in vec4 a_softA;  // origin.xy, then direction.xy -- or, from a point, how much is kept
layout(location = 3) in vec4 a_softB;  // mode (0 from a point, 1 along the direction), rate, start, least
uniform vec2 u_size;
flat out vec4 v_info;
flat out vec4 v_softA;
flat out vec4 v_softB;
void main() {
    int id = gl_VertexID;
    vec2 corner = vec2(
        (id == 1 || id == 4 || id == 5) ? 1.0 : 0.0,
        (id == 2 || id == 3 || id == 5) ? 1.0 : 0.0
    );
    vec2 p = mix(a_bounds.xy, a_bounds.zw, corner);
    gl_Position = vec4(p / u_size * 2.0 - 1.0, 0.0, 1.0);
    v_info = a_info;
    v_softA = a_softA;
    v_softB = a_softB;
}
`;

const objectShadowFragment = `#version 300 es
precision highp float;
uniform highp sampler2D u_polygons;
flat in vec4 v_info;
flat in vec4 v_softA;
flat in vec4 v_softB;
out vec4 o_occlusion;
${common}
// Signed distance outside a convex polygon (negative inside), from its edges' outward normals.
float outsideOf (vec2 p, int row, int from, int count) {
    vec2 first = texelFetch(u_polygons, ivec2(from, row), 0).xy;
    vec2 a = first;
    float outside = -1e9;
    for (int i = 1; i <= 64; i++) {
        if (i > count) break;
        vec2 b = i == count ? first : texelFetch(u_polygons, ivec2(from + i, row), 0).xy;
        vec2 edge = b - a;
        float len = length(edge);
        if (len >= 0.0001) outside = max(outside, dot(vec2(edge.y, -edge.x) / len, p - a));
        a = b;
    }
    return outside;
}
void main() {
    vec2 p = gl_FragCoord.xy;
    int row = int(v_info.x + 0.5);
    float along = v_softB.x < 0.5 ? length(p - v_softA.xy) : dot(p - v_softA.xy, v_softA.zw);
    float penumbra = max(max(v_softB.w, v_softB.y * (along - v_softB.z)), 0.75);
    float covered = 0.5 - chordArea(outsideOf(p, row, 0, int(v_info.y + 0.5)) / penumbra);
    if (v_softB.x < 0.5) covered *= v_softA.z;
    // Without the caster's own footprint: what the objects read (b is what the surface shows).
    float kept = covered;
    int foot = int(v_info.z + 0.5);
    if (foot >= 3) {
        kept *= 0.5 + chordArea(outsideOf(p, row, 64, foot) / 0.75);
    }
    if (covered <= 0.002) discard;
    // 1 floating: only on the surface (g). 2 standing on it: its footprint is hidden under it anyway,
    // so left alone for both (b, a). 3 upright: the surface shows the whole shadow, starting at its
    // feet; its own feet, where it takes its light, are left alone for the objects (a).
    int kind = int(v_info.w + 0.5);
    o_occlusion = kind == 1 ? vec4(0.0, covered, 0.0, 0.0) :
        kind == 2 ? vec4(0.0, 0.0, kept, kept) : vec4(0.0, 0.0, covered, kept);
}
`;

module.exports = {
    pointShadowVertex,
    pointShadowFragment,
    sunShadowVertex,
    sunShadowFragment,
    objectShadowVertex,
    objectShadowFragment
};
