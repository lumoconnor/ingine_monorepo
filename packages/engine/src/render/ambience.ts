import * as THREE from 'three';

/**
 * Shader inputs every outdoor material shares: the clock that drives wind,
 * waves and clouds, how dark it is, and the colours of the sky (water mirrors
 * them). DayNight writes them; without it they stay at midday.
 */
export const Ambience = {
  /** Seconds, for anything that sways or flows. */
  time: { value: 0 },
  /** 0 by day, 1 in the middle of the night. */
  night: { value: 0 },
  /** Direction to the sun (also below the horizon). */
  sunDir: { value: new THREE.Vector3(0.49, 0.81, 0.33).normalize() },
  sunColor: { value: new THREE.Color(1, 0.94, 0.86) },
  zenith: { value: new THREE.Color(0x3f7fc4) },
  horizon: { value: new THREE.Color(0x9cc4e4) },
};
