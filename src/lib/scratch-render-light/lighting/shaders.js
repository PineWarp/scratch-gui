/**
 * Shaders of the lighting pipeline. See LightingPipeline for how the passes fit together.
 *
 * All of them are GLSL ES 3.00: the pipeline only runs on WebGL 2, where it needs float render
 * targets, several colour attachments per pass and gl_VertexID.
 */

/* A full-screen triangle with no vertex attributes at all. */
/*
 * The stage's own background colour (what shows where no backdrop costume covers it: a new
 * project's blank backdrop is transparent over white), lit like a backdrop lying on the surface:
 * ambient, sky on a floor seen from above, the sun where nothing hides it, and the lights with every
 * shadow that falls on the surface. Without it the empty stage stayed pure white whatever the
 * ambient light was, and a torch on it showed nothing.
 */
const backgroundFragment = `#version 300 es
precision highp float;
uniform vec4 u_background;
uniform sampler2D u_litShadowed;
uniform sampler2D u_litSunMask;
uniform vec2 u_litViewport;
uniform vec3 u_litAmbient;
uniform vec3 u_litSky;
uniform vec3 u_litUp;
uniform vec3 u_litSun;
uniform float u_litSunShadow;
out vec4 o_colour;
void main() {
    vec2 uv = gl_FragCoord.xy / u_litViewport;
    vec4 kept = texture(u_litShadowed, uv);
    float keptLum = dot(kept.rgb, vec3(0.2126, 0.7152, 0.0722));
    vec3 arriving = kept.rgb * clamp(kept.a / max(keptLum, 1e-4), 0.0, 1.0);
    float sunSeen = 1.0;
    if (u_litSunShadow > 0.5) {
        vec4 hidden = clamp(texture(u_litSunMask, uv), 0.0, 1.0);
        sunSeen = (1.0 - hidden.r) * (1.0 - hidden.b) * (1.0 - hidden.g);
    }
    vec3 ambient = max(u_litAmbient + (u_litSky * u_litUp.z * 1.2), 0.0);
    o_colour = vec4(u_background.rgb * (ambient + (u_litSun * sunSeen) + arriving), u_background.a);
}
`;

const fullscreenVertex = `#version 300 es
out vec2 v_uv;
void main() {
    vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    v_uv = p;
    gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`;

/*
 * The light pass: every point or spot light is one instance, drawn as a square around it and added
 * into four targets (a sun or moon is the same everywhere and goes to the sprites as a uniform):
 *   0  irradiance       rgb  light arriving at a surface facing the viewer, ignoring shadows;
 *                       a    its brightness with the shadows that fall on everything (walls and
 *                            objects standing on the surface)
 *   1  direction        xyz  sum of (luminance x unit vector toward the light), w the luminance
 *   2  halo             rgb  light scattered by the air around the source, seen directly
 *   3  shadowed         rgb  irradiance with the walls' shadows;
 *                       a    its brightness with every shadow, floating objects' included
 * Shadows only reach the MASKED variant.
 * The direction target is what lets a sprite shade its edges from a single texture lookup.
 */
const lightVertex = `#version 300 es
precision highp float;
layout(location = 0) in vec4 a_light0; // centre.xy, radius, height            (light-buffer pixels)
layout(location = 1) in vec4 a_light1; // colour x intensity, falloff
layout(location = 2) in vec4 a_light2; // spot / sun direction.xy, cos outer, cos inner
layout(location = 3) in vec4 a_light3; // kind (0 point, 1 spot), halo, where the source itself is
                                       // seen, from the centre (a lantern drawn above its foot)
uniform vec2 u_size;
flat out vec4 v_light0;
flat out vec4 v_light1;
flat out vec4 v_light2;
flat out vec4 v_light3;
void main() {
    int id = gl_VertexID;
    vec2 corner = vec2(
        (id == 1 || id == 4 || id == 5) ? 1.0 : -1.0,
        (id == 2 || id == 3 || id == 5) ? 1.0 : -1.0
    );
    vec2 pixel = a_light0.xy + a_light3.zw * 0.5 + corner * (a_light0.z + length(a_light3.zw) * 0.5);
    gl_Position = vec4(pixel / u_size * 2.0 - 1.0, 0.0, 1.0);
    v_light0 = a_light0;
    v_light1 = a_light1;
    v_light2 = a_light2;
    v_light3 = a_light3;
}
`;

const lightFragment = `#version 300 es
precision highp float;
flat in vec4 v_light0;
flat in vec4 v_light1;
flat in vec4 v_light2;
flat in vec4 v_light3;
layout(location = 0) out vec4 o_light;
layout(location = 1) out vec4 o_direction;
layout(location = 2) out vec4 o_halo;
layout(location = 3) out vec4 o_shadowed;
#ifdef MASKED
// This light's own shadow mask (Shadows.js): how much of it each pixel has hidden by walls (r),
// by objects floating above the surface (g), by objects standing on it (b), and by those as the
// other objects take them (a).
uniform sampler2D u_mask;
#endif

float luminance (vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

void main() {
    vec3 colour = v_light1.rgb;
    vec2 toLight = v_light0.xy - gl_FragCoord.xy;
    float distance = length(toLight);
    float d = distance / max(v_light0.z, 0.001);
    float dh = length(v_light0.xy + v_light3.zw - gl_FragCoord.xy) / max(v_light0.z, 0.001);
    if (d >= 1.0 && dh >= 1.0) discard;
    d = min(d, 1.0);

    // A bright core with a long soft tail, forced to exactly zero at the radius.
    float window = 1.0 - d * d;
    window *= window;
    float attenuation = window / (1.0 + v_light1.w * 4.0 * d * d);

    float cone = 1.0;
    if (v_light3.x > 0.5) {
        vec2 away = distance > 0.5 ? -toLight / distance : v_light2.xy;
        cone = smoothstep(v_light2.z, v_light2.w, dot(away, v_light2.xy));
    }
    vec3 irradiance = colour * attenuation * cone;
    float amount = luminance(irradiance);
    vec3 toward = normalize(vec3(toLight, v_light0.w));
    float visible = 1.0;
    float floating = 1.0;
    float standing = 1.0;
    float forObjects = 1.0;
#ifdef MASKED
    vec4 hidden = clamp(texelFetch(u_mask, ivec2(gl_FragCoord.xy), 0), 0.0, 1.0);
    visible = 1.0 - hidden.r;
    floating = 1.0 - hidden.g;
    standing = 1.0 - hidden.b;
    forObjects = 1.0 - hidden.a;
#endif
    // Versions of the light: without shadows (for sprites that take none, or one value for the
    // whole sprite; see sprite.frag), with the walls' shadows (rgb), and -- as brightnesses in
    // alpha -- with the shadows of objects standing on the surface, which fall on everything, and
    // with those of objects floating above it too, which only fall on the surface itself.
    o_light = vec4(irradiance, amount * visible * forObjects);
    o_shadowed = vec4(irradiance * visible, amount * visible * standing * floating);
    o_direction = vec4(toward * amount, amount);

    // The glow of the air around the source: a tight bright core plus a wide faint bloom of
    // scattered light. A spot scatters along its beam instead, which is what makes a torch beam
    // visible in the dark.
    float halo = v_light3.y;
    vec3 scattered = vec3(0.0);
    if (halo > 0.0 && dh < 1.0) {
        float fade = (1.0 - dh) * (1.0 - dh);
        float amountInAir = v_light3.x > 0.5 ?
            cone * fade * 0.14 :
            exp(-dh * dh * 30.0) * 0.32 + fade * fade * fade * 0.05;
        scattered = colour * amountInAir * halo;
    }
    // The air behind an occluder is dark too, which is what makes the shafts between them.
    o_halo = vec4(scattered * visible, 0.0);
}
`;

/*
 * Bloom, after Jimenez, "Next generation post processing in Call of Duty: Advanced Warfare":
 * a 13-tap downsample into a mip chain, then a tent-filtered upsample back up it.
 */
const bloomPrefilterFragment = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_colour;
uniform sampler2D u_scene;
uniform sampler2D u_halo;
uniform vec2 u_texel;
uniform float u_threshold;
uniform float u_knee;

vec3 fetch (vec2 uv) {
    return texture(u_scene, uv).rgb + texture(u_halo, uv).rgb;
}

// Weighs a group of taps down by its brightness so a single hot pixel cannot flicker as a
// big bloom spot (the "Karis average").
vec3 group (vec3 a, vec3 b, vec3 c, vec3 d) {
    vec4 w = 1.0 / (1.0 + vec4(
        max(a.r, max(a.g, a.b)), max(b.r, max(b.g, b.b)),
        max(c.r, max(c.g, c.b)), max(d.r, max(d.g, d.b))
    ));
    return (a * w.x + b * w.y + c * w.z + d * w.w) / max(dot(w, vec4(1.0)), 0.0001);
}

void main() {
    vec2 t = u_texel;
    vec3 a = fetch(v_uv + t * vec2(-2.0, 2.0));
    vec3 b = fetch(v_uv + t * vec2(0.0, 2.0));
    vec3 c = fetch(v_uv + t * vec2(2.0, 2.0));
    vec3 d = fetch(v_uv + t * vec2(-2.0, 0.0));
    vec3 e = fetch(v_uv);
    vec3 f = fetch(v_uv + t * vec2(2.0, 0.0));
    vec3 g = fetch(v_uv + t * vec2(-2.0, -2.0));
    vec3 h = fetch(v_uv + t * vec2(0.0, -2.0));
    vec3 i = fetch(v_uv + t * vec2(2.0, -2.0));
    vec3 j = fetch(v_uv + t * vec2(-1.0, 1.0));
    vec3 k = fetch(v_uv + t * vec2(1.0, 1.0));
    vec3 l = fetch(v_uv + t * vec2(-1.0, -1.0));
    vec3 m = fetch(v_uv + t * vec2(1.0, -1.0));
    vec3 colour = group(j, k, l, m) * 0.5 +
        group(a, b, d, e) * 0.125 + group(b, c, e, f) * 0.125 +
        group(d, e, g, h) * 0.125 + group(e, f, h, i) * 0.125;

    // Soft threshold: only what is brighter than the threshold blooms, easing in over the knee
    // above it -- never below, so an unlit frame of ordinary colours gains no glow at all.
    float brightness = max(colour.r, max(colour.g, colour.b));
    float soft = clamp(brightness - u_threshold, 0.0, 2.0 * u_knee);
    soft = soft * soft / (4.0 * u_knee + 0.0001);
    float weight = max(soft, brightness - u_threshold - u_knee) / max(brightness, 0.0001);
    o_colour = vec4(colour * weight, 1.0);
}
`;

const bloomDownFragment = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_colour;
uniform sampler2D u_source;
uniform vec2 u_texel;
void main() {
    vec2 t = u_texel;
    vec3 a = texture(u_source, v_uv + t * vec2(-2.0, 2.0)).rgb;
    vec3 b = texture(u_source, v_uv + t * vec2(0.0, 2.0)).rgb;
    vec3 c = texture(u_source, v_uv + t * vec2(2.0, 2.0)).rgb;
    vec3 d = texture(u_source, v_uv + t * vec2(-2.0, 0.0)).rgb;
    vec3 e = texture(u_source, v_uv).rgb;
    vec3 f = texture(u_source, v_uv + t * vec2(2.0, 0.0)).rgb;
    vec3 g = texture(u_source, v_uv + t * vec2(-2.0, -2.0)).rgb;
    vec3 h = texture(u_source, v_uv + t * vec2(0.0, -2.0)).rgb;
    vec3 i = texture(u_source, v_uv + t * vec2(2.0, -2.0)).rgb;
    vec3 j = texture(u_source, v_uv + t * vec2(-1.0, 1.0)).rgb;
    vec3 k = texture(u_source, v_uv + t * vec2(1.0, 1.0)).rgb;
    vec3 l = texture(u_source, v_uv + t * vec2(-1.0, -1.0)).rgb;
    vec3 m = texture(u_source, v_uv + t * vec2(1.0, -1.0)).rgb;
    vec3 colour = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
    o_colour = vec4(colour, 1.0);
}
`;

const bloomUpFragment = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_colour;
uniform sampler2D u_source;
uniform vec2 u_texel;
uniform float u_weight;
void main() {
    vec2 t = u_texel;
    vec3 colour = texture(u_source, v_uv + t * vec2(-1.0, 1.0)).rgb +
        texture(u_source, v_uv + t * vec2(0.0, 1.0)).rgb * 2.0 +
        texture(u_source, v_uv + t * vec2(1.0, 1.0)).rgb +
        texture(u_source, v_uv + t * vec2(-1.0, 0.0)).rgb * 2.0 +
        texture(u_source, v_uv).rgb * 4.0 +
        texture(u_source, v_uv + t * vec2(1.0, 0.0)).rgb * 2.0 +
        texture(u_source, v_uv + t * vec2(-1.0, -1.0)).rgb +
        texture(u_source, v_uv + t * vec2(0.0, -1.0)).rgb * 2.0 +
        texture(u_source, v_uv + t * vec2(1.0, -1.0)).rgb;
    o_colour = vec4(colour / 16.0 * u_weight, 1.0);
}
`;

/*
 * The final pass: scene + scattered light + bloom, exposed, tone mapped and graded, written to the
 * ordinary 8-bit framebuffer the rest of the renderer (and the post effects) read from.
 */
const compositeFragment = `#version 300 es
precision highp float;
in vec2 v_uv;
out vec4 o_colour;
uniform sampler2D u_scene;
uniform sampler2D u_halo;
uniform sampler2D u_light;
uniform sampler2D u_bloom;
uniform sampler2D u_sunMask;
uniform vec3 u_sunHaze;
uniform float u_bloomStrength;
uniform float u_haze;
uniform vec3 u_hazeTint;
uniform float u_exposure;
uniform vec3 u_balance;
uniform float u_saturation;
uniform float u_contrast;
uniform float u_vignette;
uniform vec3 u_vignetteTint;
uniform float u_aspect;
uniform int u_tonemap;

float luminance (vec3 c) {
    return dot(c, vec3(0.2126, 0.7152, 0.0722));
}

// Keeps every colour the artist drew exactly as drawn; only light brighter than white is
// handled, by keeping its hue and letting it burn out toward white the hotter it gets.
vec3 keepColours (vec3 c) {
    float peak = max(c.r, max(c.g, c.b));
    if (peak <= 1.0) return c;
    float heat = 1.0 - 1.0 / peak;
    return mix(c / peak, vec3(1.0), heat * 0.6);
}

// Filmic: an ACES fit applied in linear light, for moodier high-contrast looks.
vec3 filmic (vec3 c) {
    vec3 x = pow(max(c, 0.0), vec3(2.2)) * 1.25;
    x = clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
    return pow(x, vec3(1.0 / 2.2));
}

float hash (vec2 p) {
    return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453);
}

void main() {
    vec4 scene = texture(u_scene, v_uv);
    vec3 c = scene.rgb;
    vec3 light = texture(u_light, v_uv).rgb;
    c += texture(u_halo, v_uv).rgb;
    c += light * u_hazeTint * u_haze;
    // Sunlight scattered by the air where it is not blocked: the shafts through a window.
    c += u_sunHaze * (1.0 - clamp(texture(u_sunMask, v_uv).r, 0.0, 1.0));
    c += texture(u_bloom, v_uv).rgb * u_bloomStrength;
    c *= u_exposure * u_balance;
    c = u_tonemap == 1 ? filmic(c) : keepColours(c);

    float grey = luminance(c);
    c = mix(vec3(grey), c, u_saturation);
    c = (c - 0.5) * u_contrast + 0.5;

    vec2 q = (v_uv - 0.5) * vec2(u_aspect, 1.0) * 2.0;
    float edge = smoothstep(0.55, 1.6, length(q) / max(sqrt(u_aspect * u_aspect + 1.0) * 0.72, 0.001));
    c = mix(c, c * u_vignetteTint, edge * u_vignette);

    // Dither away the banding of smooth dark gradients in an 8-bit target.
    c += (hash(gl_FragCoord.xy) - 0.5) / 255.0;
    c = clamp(c, 0.0, 1.0);
    o_colour = vec4(min(c, vec3(max(scene.a, 0.0))), scene.a);
}
`;

/* The same light, reading its shadow mask: drawn one light at a time, after its mask. */
/**
 * A light with its own shader: the author writes `vec3 light(Light l)` and it replaces how the light
 * falls off. Everything else (shadows, direction, the glow in the air) stays the light's own.
 * The extension checks the code first (fx-core/src/shader-check.js); `#line 1` puts compile errors on the author's own lines.
 * @param {string} code The author's GLSL.
 * @returns {string} The masked light fragment shader with it in.
 */
const customLightFragment = code => lightFragment
    .replace('#version 300 es\n', '#version 300 es\n#define MASKED\n')
    .replace('float luminance (vec3 c) {', `uniform float u_time;
uniform vec4 u_params;
struct Light {
    vec2 offset;    // where this pixel is, from the light, in radii: -1..1
    float distance; // how far, in radii: 0 at the light, 1 at its edge
    float angle;    // direction from the light, radians
    vec3 color;     // the light's colour x intensity
    float falloff;  // the light's falloff setting
    float cone;     // 1 inside a spot's cone, 0 outside; always 1 for a point light
    vec3 result;    // what it would have been without this shader
};
#define time u_time
float param (int i) { return u_params[i < 0 ? 0 : i > 3 ? 3 : i]; }
#line 1
${code}
float luminance (vec3 c) {`)
    .replace('vec3 irradiance = colour * attenuation * cone;', `Light lightInfo;
    lightInfo.offset = (gl_FragCoord.xy - v_light0.xy) / max(v_light0.z, 0.001);
    lightInfo.distance = d;
    lightInfo.angle = atan(lightInfo.offset.y, lightInfo.offset.x);
    lightInfo.color = colour;
    lightInfo.falloff = v_light1.w;
    lightInfo.cone = cone;
    lightInfo.result = colour * attenuation * cone;
    vec3 irradiance = max(light(lightInfo), vec3(0.0)) * window;`);

const lightMaskedFragment = lightFragment.replace('#version 300 es\n', '#version 300 es\n#define MASKED\n');

module.exports = {
    customLightFragment,
    backgroundFragment,
    fullscreenVertex,
    lightVertex,
    lightFragment,
    lightMaskedFragment,
    bloomPrefilterFragment,
    bloomDownFragment,
    bloomUpFragment,
    compositeFragment
};
