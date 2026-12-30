import { Accelerometer } from "expo-sensors";
import { useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import Svg, {
  Circle,
  ClipPath,
  Defs,
  Ellipse,
  LinearGradient,
  Path,
  Rect,
  Stop,
} from "react-native-svg";

// ---------------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------------

const TICK_MS = 33;

// Water
const WATER_LEVEL = 1; // fraction of the tank filled with water
const TANK_MARGIN = 4;

// Tilt spring: how the water follows the phone orientation
const SPRING = 0.012;
const DAMPING = 0.9;

// Surface waves
const WAVE_STRENGTH = 14;
const WAVE_DAMPING = 0.975;
const WAVE_DAMPING_FLAT = 0.88;
const WAVE_SPEED = 0.13;
const MAX_WAVE = 18;
const WAVE_STEPS = 48;

// Jets
const JET_FORCE = 1.7;
const JET_WIDTH = 65;
const JET_REACH = 550;
const JET_SIDE_PUSH = 0.12;
const JET_LEFT_X = 0.25; // horizontal position (0 to 1)
const JET_RIGHT_X = 0.75;
const NOZZLE_BOTTOM_OFFSET = 15;

// Floor: two soft dips so the rings slide towards the nozzles
const FLOOR_EDGE_OFFSET = 36;
const FLOOR_LOW_OFFSET = 12;
const FLOOR_SLOPE_PUSH = 0.035;

// Rods where the rings must land
const ROD_X = [0.3, 0.7]; // two rods, like the real toy
const ROD_HEIGHT = 110;
const ROD_WIDTH = 8;
const ROD_CATCH_WIDTH = 0.35; // fraction of the ring radius
const ROD_CATCH_HEIGHT = 10;

// Rings
const RING_COLORS = ["#FF5252", "#FFCA28", "#66BB6A", "#AB47BC", "#FF8A65"];
const RING_RADIUS = 15;
const RING_COUNT = 10;
const RING_POINTS = 100;
const GLOW_POINTS = 500;
const GLOW_DURATION = 300; // ticks (about 10 seconds)
const RING_GRAVITY = 0.12;
const RING_DRAG = 0.95;
const RING_BOUNCE = 0.35;
const RING_MAX_SPEED = 10;
const WALL_MARGIN = 8;

// Ring rotation
const RING_SPIN_DRAG = 0.94;
const RING_MAX_SPIN = 0.12;
const RING_SPIN_STOP = 0.002;
const RING_SPIN_SPEED = 2; // multiplier applied to the angles each tick
const RING_SPIN_FROM_JET = 0.035;
const RING_SPIN_FROM_TILT = 0.5; // how much phone movement flips the rings
const TILT_DEAD_ZONE = 0.002;
const RING_REST_SPEED = 0.6; // below this speed the ring lies flat
const RING_REST_TILT = 0.004;

// Bubbles
const BUBBLE_RISE_SPEED = 0.65;
const BUBBLE_DRAG = 0.97;
const BUBBLE_SWAY = 0.025;
const BUBBLE_MAX_RADIUS = 9;
const MAX_BUBBLES_PER_JET = 35;
const BUBBLES_PER_PULSE = 3;
const BUBBLE_SPAWN_EVERY = 2; // ticks
const BUBBLE_POP_DISTANCE = 12; // bubbles pop this close to the surface

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type JetSide = "left" | "right";

type Point = {
  x: number;
  y: number;
  intersection?: boolean;
};

type Vec2 = {
  x: number;
  y: number;
};

type Ring = {
  id: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  color: string;

  // Flat rotation and forward/backward flip
  angle: number;
  angularVelocity: number;
  angleX: number;
  angularVelocityX: number;

  // Caught by a rod
  caught: boolean;
  glowTicks: number; // ticks left glowing (0 = not glowing)
  bonus: boolean; // caught while glowing
  rod: number;
  slot: number;
};

type Bubble = {
  id: number;
  source: JetSide;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  phase: number;
};

const JET_POSITIONS: Record<JetSide, number> = {
  left: JET_LEFT_X,
  right: JET_RIGHT_X,
};

// ---------------------------------------------------------------------------
// General helpers
// ---------------------------------------------------------------------------

const TWO_PI = Math.PI * 2;

const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

const wrapAngle = (angle: number) => ((angle % TWO_PI) + TWO_PI) % TWO_PI;

function normalize(x: number, y: number): Vec2 {
  const magnitude = Math.hypot(x, y) || 1;
  return { x: x / magnitude, y: y / magnitude };
}

// ---------------------------------------------------------------------------
// Floor and rods
// ---------------------------------------------------------------------------

function floorY(x: number, width: number, height: number): number {
  const points = [
    { x: 0, y: height - FLOOR_EDGE_OFFSET },
    { x: width * JET_LEFT_X, y: height - FLOOR_LOW_OFFSET },
    { x: width / 2, y: height - FLOOR_EDGE_OFFSET },
    { x: width * JET_RIGHT_X, y: height - FLOOR_LOW_OFFSET },
    { x: width, y: height - FLOOR_EDGE_OFFSET },
  ];
  const px = clamp(x, 0, width);

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];

    if (px <= b.x) {
      const t = (px - a.x) / Math.max(1, b.x - a.x);
      return a.y + (b.y - a.y) * t;
    }
  }

  return height - FLOOR_EDGE_OFFSET;
}

function floorPath(width: number, height: number): string {
  return `M 0 ${height - FLOOR_EDGE_OFFSET}
    L ${width * JET_LEFT_X} ${height - FLOOR_LOW_OFFSET}
    L ${width / 2} ${height - FLOOR_EDGE_OFFSET}
    L ${width * JET_RIGHT_X} ${height - FLOOR_LOW_OFFSET}
    L ${width} ${height - FLOOR_EDGE_OFFSET}
    L ${width} ${height} L 0 ${height} Z`;
}

const rodTopY = (x: number, width: number, height: number) =>
  floorY(x, width, height) - ROD_HEIGHT;

// ---------------------------------------------------------------------------
// Water geometry
// ---------------------------------------------------------------------------

function polygonArea(points: Point[]) {
  if (points.length < 3) return 0;

  let total = 0;

  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];

    total += a.x * b.y - b.x * a.y;
  }

  return Math.abs(total) / 2;
}

// Keeps the part of the polygon on the water side of the surface line
function clipPolygon(
  polygon: Point[],
  gx: number,
  gy: number,
  level: number,
  cx: number,
  cy: number,
): Point[] {
  const result: Point[] = [];

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];

    const da = (a.x - cx) * gx + (a.y - cy) * gy - level;
    const db = (b.x - cx) * gx + (b.y - cy) * gy - level;

    if (da >= 0) {
      result.push(a);
    }

    if (da >= 0 !== db >= 0) {
      const t = da / (da - db);

      result.push({
        x: a.x + (b.x - a.x) * t,
        y: a.y + (b.y - a.y) * t,
        intersection: true,
      });
    }
  }

  return result;
}

function getTankCorners(width: number, height: number): Point[] {
  return [
    { x: TANK_MARGIN, y: TANK_MARGIN },
    { x: width - TANK_MARGIN, y: TANK_MARGIN },
    { x: width - TANK_MARGIN, y: height - TANK_MARGIN },
    { x: TANK_MARGIN, y: height - TANK_MARGIN },
  ];
}

// Finds the surface position that keeps WATER_LEVEL of the tank filled
function findSurfaceLevel(
  corners: Point[],
  g: Vec2,
  cx: number,
  cy: number,
): number {
  const projections = corners.map((p) => (p.x - cx) * g.x + (p.y - cy) * g.y);

  let low = Math.min(...projections) - 1;
  let high = Math.max(...projections) + 1;

  const targetArea = polygonArea(corners) * WATER_LEVEL;

  for (let i = 0; i < 24; i++) {
    const mid = (low + high) / 2;
    const polygon = clipPolygon(corners, g.x, g.y, mid, cx, cy);

    if (polygonArea(polygon) > targetArea) {
      low = mid;
    } else {
      high = mid;
    }
  }

  return (low + high) / 2;
}

// Builds the water shape with waves on the free surface
function createWaterPath(
  width: number,
  height: number,
  gx: number,
  gy: number,
  waveAmplitude: number,
  wavePhase: number,
) {
  const cx = width / 2;
  const cy = height / 2;
  const corners = getTankCorners(width, height);
  const g = normalize(gx, gy);

  const level = findSurfaceLevel(corners, g, cx, cy);
  const polygon = clipPolygon(corners, g.x, g.y, level, cx, cy);

  if (polygon.length === 0) return "";

  let path = `M ${polygon[0].x} ${polygon[0].y}`;

  for (let i = 0; i < polygon.length; i++) {
    const a = polygon[i];
    const b = polygon[(i + 1) % polygon.length];

    // The free surface is the edge between the two clip intersections
    if (a.intersection && b.intersection) {
      for (let j = 1; j <= WAVE_STEPS; j++) {
        const t = j / WAVE_STEPS;

        const x = a.x + (b.x - a.x) * t;
        const y = a.y + (b.y - a.y) * t;

        // Waves fade out at the tank walls
        const envelope = Math.sin(Math.PI * t);
        const wave1 = Math.sin(t * Math.PI * 4 + wavePhase) * waveAmplitude;
        const wave2 =
          Math.sin(t * Math.PI * 7 - wavePhase * 0.65) * waveAmplitude * 0.25;

        const displacement = (wave1 + wave2) * envelope;

        // Move the point along the gravity direction
        path += ` L ${x + g.x * displacement} ${y + g.y * displacement}`;
      }
    } else {
      path += ` L ${b.x} ${b.y}`;
    }
  }

  return path + " Z";
}

// ---------------------------------------------------------------------------
// Rings
// ---------------------------------------------------------------------------

function createRings(width: number, height: number): Ring[] {
  const spanX = width - 2 * (WALL_MARGIN + RING_RADIUS);
  const waterSurface = height * (1 - WATER_LEVEL);

  return Array.from({ length: RING_COUNT }, (_, index) => ({
    id: index,

    // Random start position and push, so every game begins differently
    x: WALL_MARGIN + RING_RADIUS + Math.random() * spanX,
    y: waterSurface + RING_RADIUS + 12 + Math.random() * height * 0.5,

    vx: (Math.random() - 0.5) * 4,
    vy: (Math.random() - 0.5) * 2,
    radius: RING_RADIUS,
    color: RING_COLORS[index % RING_COLORS.length],

    angle: Math.random() * TWO_PI,
    angularVelocity: 0,
    angleX: Math.random() * TWO_PI,
    angularVelocityX: 0,

    caught: false,
    glowTicks: 0,
    bonus: false,
    rod: -1,
    slot: 0,
  }));
}

// Eases the ring into a flat pose (lying down, horizontal)
function easeRingFlat(ring: Ring, amount: number) {
  // Nearest "flat" angle (cos = 0) and nearest horizontal angle
  const flatX =
    Math.round((ring.angleX - Math.PI / 2) / Math.PI) * Math.PI + Math.PI / 2;
  const flatZ = Math.round(ring.angle / Math.PI) * Math.PI;

  ring.angleX += (flatX - ring.angleX) * amount;
  ring.angle += (flatZ - ring.angle) * amount;
}

function updateRingSpin(ring: Ring, tiltVx: number, tiltVy: number) {
  ring.angularVelocity *= RING_SPIN_DRAG;
  ring.angularVelocityX *= RING_SPIN_DRAG;

  // Phone movement stirs the water and flips the rings
  const agitation = Math.hypot(tiltVx, tiltVy);

  if (agitation > TILT_DEAD_ZONE) {
    const side = ring.id % 2 === 0 ? 1 : -1;

    ring.angularVelocity += tiltVx * RING_SPIN_FROM_TILT * side;
    ring.angularVelocityX += agitation * RING_SPIN_FROM_TILT * 0.8;
  }

  // Stop tiny rotations completely
  if (Math.abs(ring.angularVelocity) < RING_SPIN_STOP) {
    ring.angularVelocity = 0;
  }

  if (Math.abs(ring.angularVelocityX) < RING_SPIN_STOP) {
    ring.angularVelocityX = 0;
  }

  ring.angularVelocity = clamp(
    ring.angularVelocity,
    -RING_MAX_SPIN,
    RING_MAX_SPIN,
  );
  ring.angularVelocityX = clamp(
    ring.angularVelocityX,
    -RING_MAX_SPIN,
    RING_MAX_SPIN,
  );

  ring.angle = wrapAngle(ring.angle + ring.angularVelocity * RING_SPIN_SPEED);
  ring.angleX = wrapAngle(
    ring.angleX + ring.angularVelocityX * RING_SPIN_SPEED,
  );

  // Extra drag on the flip so it settles faster
  ring.angularVelocityX *= RING_SPIN_DRAG;

  // When the ring is almost still, ease it into a flat resting pose
  const speed = Math.hypot(ring.vx, ring.vy);

  if (speed < RING_REST_SPEED && agitation < RING_REST_TILT) {
    easeRingFlat(ring, 0.08);
  }
}

// A caught ring slides down its rod and rests on the stack
function updateCaughtRing(ring: Ring, width: number, height: number) {
  const x = width * ROD_X[ring.rod];
  const restY = floorY(x, width, height) - 6 - ring.slot * 9;

  ring.x += (x - ring.x) * 0.3;
  ring.vx = 0;
  ring.vy = (ring.vy + 0.15) * 0.92;
  ring.y = Math.min(ring.y + ring.vy, restY);

  if (ring.y >= restY) ring.vy = 0;

  easeRingFlat(ring, 0.15);
}

// A falling ring that passes over the top of a rod gets caught
function tryCatchRing(
  ring: Ring,
  rings: Ring[],
  width: number,
  height: number,
) {
  if (ring.vy <= 0) return;

  for (let r = 0; r < ROD_X.length; r++) {
    const x = width * ROD_X[r];
    const topY = rodTopY(x, width, height);

    if (
      Math.abs(ring.x - x) < ring.radius * ROD_CATCH_WIDTH &&
      Math.abs(ring.y - topY) < ROD_CATCH_HEIGHT
    ) {
      ring.caught = true;
      ring.bonus = ring.glowTicks > 0;
      ring.rod = r;
      ring.slot = rings.filter((o) => o.caught && o.rod === r).length;
      return;
    }
  }
}

function collideRingWithWalls(ring: Ring, width: number) {
  const minX = WALL_MARGIN;
  const maxX = width - WALL_MARGIN;

  if (ring.x - ring.radius < minX) {
    ring.x = minX + ring.radius;
    if (ring.vx < 0) ring.vx *= -RING_BOUNCE;
  }

  if (ring.x + ring.radius > maxX) {
    ring.x = maxX - ring.radius;
    if (ring.vx > 0) ring.vx *= -RING_BOUNCE;
  }

  // Ceiling
  if (ring.y - ring.radius < WALL_MARGIN) {
    ring.y = WALL_MARGIN + ring.radius;
    if (ring.vy < 0) ring.vy *= -RING_BOUNCE;
  }
}

function collideRingWithFloor(
  ring: Ring,
  gy: number,
  width: number,
  height: number,
) {
  const bottom = floorY(ring.x, width, height);

  // The floor dips push the rings towards the nozzles
  if (ring.y + ring.radius >= bottom - 3 && gy > 0) {
    const slope =
      floorY(ring.x + 2, width, height) - floorY(ring.x - 2, width, height);
    ring.vx += slope * FLOOR_SLOPE_PUSH * Math.min(1, gy);
  }

  if (ring.y + ring.radius > bottom) {
    ring.y = bottom - ring.radius;
    if (ring.vy > 0) ring.vy *= -RING_BOUNCE;
  }
}

function resolveRingCollisions(rings: Ring[]) {
  for (let i = 0; i < rings.length; i++) {
    for (let j = i + 1; j < rings.length; j++) {
      const a = rings[i];
      const b = rings[j];

      if (a.caught || b.caught) continue;

      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const distance = Math.hypot(dx, dy);
      const minDistance = a.radius + b.radius;

      if (distance >= minDistance) continue;

      // Collision normal
      const nx = distance > 0.0001 ? dx / distance : 1;
      const ny = distance > 0.0001 ? dy / distance : 0;

      // Push the overlapping rings apart
      const overlap = minDistance - distance;

      a.x -= nx * overlap * 0.5;
      a.y -= ny * overlap * 0.5;
      b.x += nx * overlap * 0.5;
      b.y += ny * overlap * 0.5;

      // Only bounce if they are moving towards each other
      const relativeVelocity = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;

      if (relativeVelocity < 0) {
        const impulse = (-(1 + RING_BOUNCE) * relativeVelocity) / 2;

        a.vx -= impulse * nx;
        a.vy -= impulse * ny;
        b.vx += impulse * nx;
        b.vy += impulse * ny;
      }
    }
  }
}

// Makes sure no ring ends up outside the tank
function keepRingsInside(rings: Ring[], width: number, height: number) {
  for (const ring of rings) {
    if (ring.caught) continue;

    ring.x = clamp(
      ring.x,
      WALL_MARGIN + ring.radius,
      width - WALL_MARGIN - ring.radius,
    );

    ring.y = clamp(
      ring.y,
      WALL_MARGIN + ring.radius,
      Math.min(height - WALL_MARGIN, floorY(ring.x, width, height)) -
        ring.radius,
    );
  }
}

function updateRings(
  rings: Ring[],
  gx: number,
  gy: number,
  width: number,
  height: number,
  tiltVx: number,
  tiltVy: number,
) {
  for (const ring of rings) {
    if (ring.caught) {
      updateCaughtRing(ring, width, height);
      continue;
    }

    // Gravity and water resistance
    ring.vx = (ring.vx + gx * RING_GRAVITY) * RING_DRAG;
    ring.vy = (ring.vy + gy * RING_GRAVITY) * RING_DRAG;

    updateRingSpin(ring, tiltVx, tiltVy);

    // Speed limit
    const speed = Math.hypot(ring.vx, ring.vy);

    if (speed > RING_MAX_SPEED) {
      const scale = RING_MAX_SPEED / speed;
      ring.vx *= scale;
      ring.vy *= scale;
    }

    ring.x += ring.vx;
    ring.y += ring.vy;

    tryCatchRing(ring, rings, width, height);
    if (ring.caught) continue;

    collideRingWithWalls(ring, width);
    collideRingWithFloor(ring, gy, width, height);
  }

  resolveRingCollisions(rings);
  keepRingsInside(rings, width, height);
}

// Keeps one random free ring glowing for a limited time
function updateGlow(rings: Ring[]) {
  const free = rings.filter((ring) => !ring.caught);
  const glowing = free.find((ring) => ring.glowTicks > 0);

  if (glowing) {
    glowing.glowTicks -= 1;
    return;
  }

  if (free.length > 0) {
    const next = free[Math.floor(Math.random() * free.length)];
    next.glowTicks = GLOW_DURATION;
  }
}

// Water jets push the rings up and make them spin
function applyWaterJets(
  rings: Ring[],
  width: number,
  height: number,
  active: Record<JetSide, boolean>,
) {
  const nozzleY = height - NOZZLE_BOTTOM_OFFSET;

  for (const side of ["left", "right"] as JetSide[]) {
    if (!active[side]) continue;

    const jetX = width * JET_POSITIONS[side];

    for (const ring of rings) {
      if (ring.caught) continue;

      const dx = ring.x - jetX;
      const dy = nozzleY - ring.y;

      // Only affects rings above the nozzle, close to the jet center
      if (dy < 0 || dy > JET_REACH) continue;
      if (Math.abs(dx) > JET_WIDTH) continue;

      const horizontalFactor = 1 - Math.abs(dx) / JET_WIDTH;
      const verticalFactor = 1 - dy / JET_REACH;
      const force = JET_FORCE * horizontalFactor * verticalFactor;

      // Push up
      ring.vy -= force;

      // Torque from the jet
      const spinDirection =
        Math.abs(dx) < 1 ? (ring.id % 2 === 0 ? 1 : -1) : Math.sign(dx);

      ring.angularVelocity += spinDirection * force * RING_SPIN_FROM_JET;
      ring.angularVelocityX += force * RING_SPIN_FROM_JET * 0.45;

      // Small sideways push
      ring.vx += (dx / JET_WIDTH) * force * JET_SIDE_PUSH;
    }
  }
}

// ---------------------------------------------------------------------------
// Bubbles
// ---------------------------------------------------------------------------

let bubbleIdCounter = 0;

function createJetBubble(x: number, height: number, source: JetSide): Bubble {
  return {
    id: bubbleIdCounter++,
    source,
    x: x + (Math.random() - 0.5) * 18,
    y: height - NOZZLE_BOTTOM_OFFSET,
    vx: (Math.random() - 0.5) * 0.7,
    vy: -1.5 - Math.random() * 1.5,
    radius: 2 + Math.random() * 4,
    phase: Math.random() * TWO_PI,
  };
}

function spawnJetBubbles(
  bubbles: Bubble[],
  source: JetSide,
  width: number,
  height: number,
) {
  const current = bubbles.filter((b) => b.source === source).length;
  const amount = Math.min(BUBBLES_PER_PULSE, MAX_BUBBLES_PER_JET - current);

  for (let i = 0; i < amount; i++) {
    bubbles.push(
      createJetBubble(width * JET_POSITIONS[source], height, source),
    );
  }
}

function updateBubbles(
  bubbles: Bubble[],
  width: number,
  height: number,
  gx: number,
  gy: number,
): Bubble[] {
  const g = normalize(gx, gy);
  const cx = width / 2;
  const cy = height / 2;

  const surfaceLevel = findSurfaceLevel(
    getTankCorners(width, height),
    g,
    cx,
    cy,
  );

  for (const bubble of bubbles) {
    // Air rises against gravity, bigger bubbles rise faster
    const buoyancy = 0.04 + bubble.radius * 0.012;
    bubble.vx -= g.x * buoyancy;
    bubble.vy -= g.y * buoyancy;

    // Water resistance
    bubble.vx *= BUBBLE_DRAG;
    bubble.vy *= BUBBLE_DRAG;

    // Bubbles grow a little while rising (less pressure)
    bubble.radius = Math.min(bubble.radius * 1.0015, BUBBLE_MAX_RADIUS);

    // Wobble: small bubbles wiggle faster, big ones wiggle wider
    bubble.phase += 0.04 + 0.12 / bubble.radius;
    const sway =
      Math.sin(bubble.phase) * BUBBLE_SWAY * (0.6 + bubble.radius * 0.15);

    // Apply the wobble sideways, perpendicular to gravity
    bubble.vx += -g.y * sway;
    bubble.vy += g.x * sway;

    // Speed limit
    const speed = Math.hypot(bubble.vx, bubble.vy);
    const maxSpeed = BUBBLE_RISE_SPEED * 3;

    if (speed > maxSpeed) {
      bubble.vx *= maxSpeed / speed;
      bubble.vy *= maxSpeed / speed;
    }

    bubble.x += bubble.vx;
    bubble.y += bubble.vy;

    bubble.x = clamp(bubble.x, bubble.radius + 8, width - bubble.radius - 8);
    bubble.y = clamp(bubble.y, bubble.radius + 8, height - bubble.radius - 8);
  }

  // Remove the bubbles that reached the surface (or the top of a full tank)
  return bubbles.filter((bubble) => {
    const projection = (bubble.x - cx) * g.x + (bubble.y - cy) * g.y;
    return projection - bubble.radius > surfaceLevel + BUBBLE_POP_DISTANCE;
  });
}

// ---------------------------------------------------------------------------
// Drawing components
// ---------------------------------------------------------------------------

function RodView({ x, base }: { x: number; base: number }) {
  const top = base - ROD_HEIGHT;

  return (
    <>
      {/* Base on the floor */}
      <Ellipse
        cx={x}
        cy={base + 1}
        rx={ROD_WIDTH + 3}
        ry={3.5}
        fill="#6E9AAE"
      />

      {/* Rod body */}
      <Rect
        x={x - ROD_WIDTH / 2}
        y={top}
        width={ROD_WIDTH}
        height={ROD_HEIGHT + 2}
        rx={ROD_WIDTH / 2}
        fill="#D9E6EC"
        stroke="#8FB4C4"
        strokeWidth={1.5}
      />

      {/* Shine on the rod */}
      <Rect
        x={x - ROD_WIDTH / 2 + 1.5}
        y={top + 4}
        width={2}
        height={ROD_HEIGHT - 8}
        rx={1}
        fill="#FFFFFF"
        opacity={0.7}
      />

      {/* Top cap */}
      <Circle
        cx={x}
        cy={top}
        r={ROD_WIDTH / 2 + 1.5}
        fill="#FFCA28"
        stroke="#B28704"
        strokeWidth={1.5}
      />
    </>
  );
}

function BubbleView({ bubble }: { bubble: Bubble }) {
  return (
    <>
      <Circle
        cx={bubble.x}
        cy={bubble.y}
        r={bubble.radius}
        fill="#DDF9FF"
        fillOpacity={0.12}
        stroke="#FFFFFF"
        strokeWidth={1.3}
        strokeOpacity={0.7}
      />
      {/* Highlight */}
      <Circle
        cx={bubble.x - bubble.radius * 0.3}
        cy={bubble.y - bubble.radius * 0.3}
        r={Math.max(1, bubble.radius * 0.2)}
        fill="#FFFFFF"
        opacity={0.85}
      />
    </>
  );
}

// Flat when resting, face-on when tumbling
function RingView({ ring }: { ring: Ring }) {
  // 1 = seen face-on, 0.45 = lying flat
  const tilt = Math.max(0.45, Math.abs(Math.cos(ring.angleX)));
  const rx = ring.radius;
  const ry = ring.radius * tilt;
  const rotation = (ring.angle * 180) / Math.PI;
  const origin = `${ring.x}, ${ring.y}`;
  const ringWidth = 7;

  return (
    <>
      {/* Contact shadow on the floor */}
      <Ellipse
        cx={ring.x}
        cy={ring.y + 4}
        rx={rx}
        ry={ry}
        rotation={rotation}
        origin={origin}
        fill="none"
        stroke="#0B3550"
        strokeWidth={ringWidth}
        opacity={0.3}
      />

      {/* Glow halo */}
      {(ring.bonus || (!ring.caught && ring.glowTicks > 0)) && (
        <>
          <Ellipse
            cx={ring.x}
            cy={ring.y}
            rx={rx}
            ry={ry}
            rotation={rotation}
            origin={origin}
            fill="none"
            stroke="#FFF59D"
            strokeWidth={ringWidth + 14}
            opacity={0.3}
          />
          <Ellipse
            cx={ring.x}
            cy={ring.y}
            rx={rx}
            ry={ry}
            rotation={rotation}
            origin={origin}
            fill="none"
            stroke="#FFFDE7"
            strokeWidth={ringWidth + 6}
            opacity={0.75}
          />
        </>
      )}

      {/* Colored plastic body */}
      <Ellipse
        cx={ring.x}
        cy={ring.y}
        rx={rx}
        ry={ry}
        rotation={rotation}
        origin={origin}
        fill="none"
        stroke={ring.color}
        strokeWidth={ringWidth}
      />

      {/* Shine on top of the plastic */}
      <Ellipse
        cx={ring.x}
        cy={ring.y - 1.5}
        rx={rx}
        ry={ry}
        rotation={rotation}
        origin={origin}
        fill="none"
        stroke="#FFFFFF"
        strokeWidth={2}
        opacity={0.5}
      />
    </>
  );
}

function JetButton({
  active,
  onChange,
}: {
  active: boolean;
  onChange: (pressed: boolean) => void;
}) {
  return (
    <Pressable
      style={[styles.waterButton, active && styles.buttonPressed]}
      onPressIn={() => onChange(true)}
      onPressOut={() => onChange(false)}
    >
      <View style={styles.buttonInner} />
    </Pressable>
  );
}

// ---------------------------------------------------------------------------
// Main component
// ---------------------------------------------------------------------------

export default function WaterGame() {
  const [size, setSize] = useState({ width: 320, height: 600 });
  const [surface, setSurface] = useState("");
  const [rings, setRings] = useState<Ring[]>([]);
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [activeJets, setActiveJets] = useState({ left: false, right: false });

  // Water orientation (spring towards the phone gravity)
  const targetGravity = useRef<Vec2>({ x: 0, y: 1 });
  const gravity = useRef<Vec2>({ x: 0, y: 1 });
  const velocity = useRef<Vec2>({ x: 0, y: 0 });
  const isPhoneFlat = useRef(false);

  // Waves
  const waveEnergy = useRef(0);
  const wavePhase = useRef(0);

  // Game objects (mutable, copied to state each tick)
  const ringsRef = useRef<Ring[]>([]);
  const ringsInitialized = useRef(false);
  const bubblesRef = useRef<Bubble[]>([]);
  const jetBubbleCounter = useRef(0);
  const jetsPressed = useRef({ left: false, right: false });

  const score = rings.reduce((total, ring) => {
    if (!ring.caught) return total;
    return total + (ring.bonus ? GLOW_POINTS : RING_POINTS);
  }, 0);

  const setJet = (side: JetSide, pressed: boolean) => {
    jetsPressed.current[side] = pressed;
    setActiveJets((prev) => ({ ...prev, [side]: pressed }));
  };

  useEffect(() => {
    Accelerometer.setUpdateInterval(TICK_MS);

    const subscription = Accelerometer.addListener(({ x, y, z }) => {
      const gx = x;
      const gy = -y;
      const magnitude = Math.hypot(gx, gy);

      // Detect when the phone is almost lying flat
      isPhoneFlat.current = Math.abs(z) > 0.85;

      if (isPhoneFlat.current) {
        // Keep the water at the bottom of the screen
        targetGravity.current = { x: 0, y: 1 };
        return;
      }

      // Ignore unstable readings
      if (magnitude > 0.15) {
        targetGravity.current = { x: gx / magnitude, y: gy / magnitude };
      }
    });

    const tick = () => {
      const g = gravity.current;
      const v = velocity.current;
      const target = targetGravity.current;

      // Spring movement with damping
      v.x = (v.x + (target.x - g.x) * SPRING) * DAMPING;
      v.y = (v.y + (target.y - g.y) * SPRING) * DAMPING;

      g.x += v.x;
      g.y += v.y;

      // Part of the movement is transferred to the waves
      const movement = Math.hypot(v.x, v.y);

      waveEnergy.current += movement * WAVE_STRENGTH;
      waveEnergy.current *= isPhoneFlat.current
        ? WAVE_DAMPING_FLAT
        : WAVE_DAMPING;
      waveEnergy.current = clamp(waveEnergy.current, 0, MAX_WAVE);
      wavePhase.current += WAVE_SPEED;

      setSurface(
        createWaterPath(
          size.width,
          size.height,
          g.x,
          g.y,
          waveEnergy.current,
          wavePhase.current,
        ),
      );

      // Rings
      if (ringsInitialized.current) {
        applyWaterJets(
          ringsRef.current,
          size.width,
          size.height,
          jetsPressed.current,
        );

        updateGlow(ringsRef.current);

        updateRings(
          ringsRef.current,
          g.x,
          g.y,
          size.width,
          size.height,
          v.x,
          v.y,
        );

        setRings(ringsRef.current.map((ring) => ({ ...ring })));
      }

      // Bubbles
      jetBubbleCounter.current++;

      if (jetBubbleCounter.current >= BUBBLE_SPAWN_EVERY) {
        jetBubbleCounter.current = 0;

        for (const side of ["left", "right"] as JetSide[]) {
          if (jetsPressed.current[side]) {
            spawnJetBubbles(bubblesRef.current, side, size.width, size.height);
          }
        }
      }

      bubblesRef.current = updateBubbles(
        bubblesRef.current,
        size.width,
        size.height,
        g.x,
        g.y,
      );

      setBubbles(bubblesRef.current.map((bubble) => ({ ...bubble })));
    };

    const timer = setInterval(tick, TICK_MS);

    return () => {
      subscription.remove();
      clearInterval(timer);
    };
  }, [size.width, size.height]);

  return (
    <View style={styles.container}>
      {/* Water tank */}
      <View
        style={styles.tank}
        onLayout={(event) => {
          const { width, height } = event.nativeEvent.layout;

          if (width !== size.width || height !== size.height) {
            setSize({ width, height });
          }

          if (!ringsInitialized.current && width > 100 && height > 100) {
            const initialRings = createRings(width, height);

            ringsRef.current = initialRings;
            setRings(initialRings.map((ring) => ({ ...ring })));
            ringsInitialized.current = true;
          }
        }}
      >
        <Svg
          width="100%"
          height="100%"
          viewBox={`0 0 ${size.width} ${size.height}`}
        >
          <Defs>
            <ClipPath id="waterClip">
              <Rect
                x={4}
                y={4}
                width={Math.max(0, size.width - 8)}
                height={Math.max(0, size.height - 8)}
                rx={20}
              />
            </ClipPath>
            <LinearGradient id="waterGradient" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0" stopColor="#72E6FA" />
              <Stop offset="0.5" stopColor="#31BCEB" />
              <Stop offset="1" stopColor="#087DB8" />
            </LinearGradient>
          </Defs>

          {/* Tank background and water */}
          <Rect width={size.width} height={size.height} fill="#E8FAFF" />
          <Path
            d={surface}
            fill="url(#waterGradient)"
            clipPath="url(#waterClip)"
          />

          {/* Sloped floor, no visible pipes */}
          <Path
            d={floorPath(size.width, size.height)}
            fill="#9AC7D7"
            stroke="#D4F3FB"
            strokeWidth={3}
          />

          {/* Rods standing on the floor */}
          {ROD_X.map((position, index) => {
            const x = size.width * position;
            return (
              <RodView
                key={`rod-${index}`}
                x={x}
                base={floorY(x, size.width, size.height)}
              />
            );
          })}

          {/* Discreet nozzles above the buttons */}
          {(["left", "right"] as JetSide[]).map((side) => (
            <Ellipse
              key={`nozzle-${side}`}
              cx={size.width * JET_POSITIONS[side]}
              cy={size.height - NOZZLE_BOTTOM_OFFSET}
              rx={9}
              ry={3}
              fill="#256D91"
              stroke="#D2F7FF"
              strokeWidth={1.5}
            />
          ))}

          {/* Bubbles */}
          {bubbles.map((bubble) => (
            <BubbleView key={`bubble-${bubble.id}`} bubble={bubble} />
          ))}

          {/* Rings */}
          {rings.map((ring) => (
            <RingView key={`ring-${ring.id}`} ring={ring} />
          ))}

          {/* Glass reflection and tank frame */}
          <Rect
            x={18}
            y={18}
            width={8}
            height={Math.max(0, size.height - 36)}
            rx={4}
            fill="#FFFFFF"
            opacity={0.25}
          />
          <Rect
            x={3}
            y={3}
            width={Math.max(0, size.width - 6)}
            height={Math.max(0, size.height - 6)}
            rx={22}
            fill="none"
            stroke="#A8D8E7"
            strokeWidth={6}
          />
        </Svg>

        {/* Score */}
        <Text style={styles.score}>{score}</Text>
      </View>

      {/* Control panel with the jet buttons */}
      <View style={styles.controlPanel}>
        <JetButton
          active={activeJets.left}
          onChange={(pressed) => setJet("left", pressed)}
        />
        <JetButton
          active={activeJets.right}
          onChange={(pressed) => setJet("right", pressed)}
        />
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------
// Styles
// ---------------------------------------------------------------------------

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: "#E8FAFF",
  },

  tank: {
    flex: 1,
    overflow: "hidden",
  },

  score: {
    position: "absolute",
    top: 60,
    alignSelf: "center",
    fontSize: 36,
    fontWeight: "bold",
    color: "#0B3550",
  },

  controlPanel: {
    height: 115,
    backgroundColor: "#B8D6E2",
    borderTopWidth: 5,
    borderTopColor: "#8BAAB9",
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
    paddingBottom: 8,
  },

  waterButton: {
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: "#E53935",
    borderWidth: 6,
    borderColor: "#B71C1C",
    alignItems: "center",
    justifyContent: "center",
    elevation: 6,
  },

  buttonInner: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: "#FF6659",
    borderWidth: 2,
    borderColor: "#FFB4AC",
  },

  buttonPressed: {
    backgroundColor: "#C62828",
    transform: [{ scale: 0.92 }],
  },
});
