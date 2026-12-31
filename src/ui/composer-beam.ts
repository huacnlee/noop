// The light that runs along the composer's edge while something is under way: two glints on the glass's own rim, opposite
// each other as on a real bevel, the second one fainter. A crisp line on the edge and nothing inside it: a glow over the
// glass reads as a smudge.
// `duration` is the shortest time it shows; it keeps running until `until` (seconds of the shader's clock, far away while
// whatever it stands for is still going), then fades out.
export const composerBeam = /* wgsl */ `
struct Uniforms { radius: f32, head: vec4f, tail: vec4f, duration: f32, until: f32 }

// How lit the rim is, \`behind\` being the share of the outline since the head passed (0 at the head, 1 just before it).
fn glint(behind: f32) -> f32 {
  let trail = 1.0 - clamp(behind / 0.30, 0.0, 1.0);
  return max(trail * trail, smoothstep(0.985, 1.0, behind));
}

fn shade(uv: vec2f) -> vec4f {
  let halfSize = nsh.size * 0.5;
  let radius = min(uniforms.radius, min(halfSize.x, halfSize.y));
  let p = (uv - 0.5) * nsh.size;
  // Fold the rounded rectangle into one quadrant. Measure from the top midpoint, along the straight edge, around the
  // quarter circle and down to the side midpoint.
  let straight = halfSize - radius;
  let q = abs(p) - straight;
  let depth = radius - length(max(q, vec2f(0.0))) - min(max(q.x, q.y), 0.0);
  let quarter = straight.x + 1.5707963 * radius + straight.y;
  var arc = abs(p.x);
  if (q.x > 0.0 && q.y > 0.0) {
    arc = straight.x + radius * atan2(q.x, q.y);
  } else if (q.x > q.y) {
    arc = quarter - abs(p.y);
  }
  if (p.y > 0.0) { arc = 2.0 * quarter - arc; }
  if (p.x < 0.0) { arc = 4.0 * quarter - arc; }

  let t = nsh.time / uniforms.duration;
  let behind = fract(t * 0.7 - arc / (4.0 * quarter));
  let first = glint(behind);
  let light = max(first, 0.5 * glint(fract(behind + 0.5)));
  // A line of 1.25 points on the edge itself, antialiased over half a point (one pixel at 2x).
  let line = smoothstep(-0.25, 0.25, depth) * (1.0 - smoothstep(1.0, 1.5, depth));
  let color = mix(uniforms.tail.rgb, uniforms.head.rgb, first * first);
  let fade = smoothstep(0.0, 0.1, t) * (1.0 - smoothstep(uniforms.until - 0.18 * uniforms.duration, uniforms.until, nsh.time));
  return vec4f(color, 0.9 * light * line * fade);
}`;

/** The light's colors: white cooling to clear blue on dark glass, clear blue on white glass, where white would not show. */
export const beamColors = (dark: boolean) => (dark ? { head: "#ffffff", tail: "#7ab8ff" } : { head: "#0a6be0", tail: "#6db1ff" });
