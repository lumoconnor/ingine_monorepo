import type { LightSpot } from '@ingine/engine/render/LightPool';
import type { WorldMap } from './WorldGen';

/** Everything in the world that glows: camp fires, and after dark a lamp by each door and over each well. */
export function lightSpots(map: WorldMap): LightSpot[] {
  const out: LightSpot[] = [];
  for (const o of map.outposts) {
    if (o.fire) out.push({ x: o.fire.x, y: o.fire.y + 0.9, z: o.fire.z, color: 0xff9a4a, intensity: 16, distance: 16, flicker: 1 });
  }
  for (const st of map.settlements) {
    for (const b of st.buildings) {
      if (!b.enterable) continue;
      // Just outside, over the door.
      const r = b.d / 2 + 0.9;
      out.push({ x: b.x + Math.sin(b.yaw) * r, y: b.floorY + 2.5, z: b.z + Math.cos(b.yaw) * r, color: 0xffb060, intensity: 9, distance: 12, nightOnly: true, flicker: 0.3 });
    }
    for (const p of st.props) {
      if (p.kind === 'well') out.push({ x: p.x, y: p.y + 2.1, z: p.z, color: 0xffb060, intensity: 14, distance: 17, nightOnly: true, flicker: 0.3 });
    }
  }
  return out;
}
