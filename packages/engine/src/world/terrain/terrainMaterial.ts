import * as THREE from 'three';
import { noiseTexture } from '../../render/noiseTexture';

/**
 * Ground for a vertex-coloured terrain: the colours say what the ground is,
 * this adds the grain. Mottled turf on flat ground, banded and cracked rock
 * where it's steep, and a bump that fades out with distance.
 */
export function terrainMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.97, metalness: 0 });
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uNoise = { value: noiseTexture() };
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGround;\nvarying vec3 vUpNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvGround = (modelMatrix * vec4(position, 1.0)).xyz;\nvUpNormal = normal;');
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vGround;\nvarying vec3 vUpNormal;\nuniform sampler2D uNoise;')
      .replace(
        '#include <color_fragment>',
        /* glsl */ `#include <color_fragment>
        vec3 gN = normalize(vUpNormal);
        float gDist = length(vViewPosition);
        float gNear = 1.0 - smoothstep(25.0, 110.0, gDist);
        // Broad patches, so fields aren't one flat green, then finer mottling close by.
        vec4 broad = texture2D(uNoise, vGround.xz / 170.0);
        vec4 mid = texture2D(uNoise, vGround.xz / 23.0);
        vec4 fine = texture2D(uNoise, vGround.xz / 3.1);
        // Rock breaks through in ragged patches rather than along a clean line.
        float steep = smoothstep(0.18, 0.36, 1.0 - gN.y + (mid.g - 0.5) * 0.14 + (broad.b - 0.5) * 0.08);
        float turf = 0.80 + 0.26 * broad.r + 0.20 * (mid.r - 0.35) + (fine.g - 0.5) * 0.34 * gNear;
        vec3 ground = diffuseColor.rgb * turf;
        ground.r *= 0.95 + 0.16 * broad.g;
        // Rock: read the noise from the side the face points, and lay it in bands.
        vec2 side = abs(gN.x) > abs(gN.z) ? vGround.zy : vGround.xy;
        vec4 cracks = texture2D(uNoise, side / vec2(19.0, 11.0));
        vec4 grit = texture2D(uNoise, side / 3.7);
        float band = texture2D(uNoise, vec2(vGround.y / 38.0 + cracks.r * 0.14, vGround.x / 900.0)).r;
        vec3 rock = diffuseColor.rgb * (0.52 + 0.42 * band + 0.42 * cracks.r + (grit.g - 0.5) * 0.4 * gNear);
        rock *= mix(vec3(1.05, 0.99, 0.92), vec3(0.93, 0.98, 1.05), cracks.g);
        diffuseColor.rgb = mix(ground, rock, steep);`,
      )
      .replace(
        '#include <normal_fragment_maps>',
        /* glsl */ `#include <normal_fragment_maps>
        {
          // The noise carries its own slope: tip the normal by it.
          vec2 tilt = ((fine.ba - 0.5) * 0.55 * gNear + (mid.ba - 0.5) * 0.45) * (1.0 - steep);
          vec2 face = ((cracks.ba - 0.5) * 1.5 + (grit.ba - 0.5) * 0.9 * gNear) * steep * (1.0 - smoothstep(250.0, 700.0, gDist));
          vec3 bump = vec3(-tilt.x, 0.0, -tilt.y);
          bump += abs(gN.x) > abs(gN.z) ? vec3(0.0, -face.y, -face.x) : vec3(-face.x, -face.y, 0.0);
          normal = normalize(normal + (viewMatrix * vec4(bump, 0.0)).xyz);
        }`,
      );
  };
  return m;
}
