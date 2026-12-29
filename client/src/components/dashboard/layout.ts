/** Where everything stands in the dashboard's picture, and the wires between them. Only numbers: Scene draws them. */

export type Point = [number, number];
/** Part of a wire on one plane: the surface, the far wall of the opening, or its ground. */
export type Plane = 'surface' | 'wall' | 'ground';
/** curve: a start point, then two handles and an end point for each bend. share: of the travel time. */
export interface Piece {
  plane: Plane;
  curve: Point[];
  share: number;
}
export type Wire = Piece[];

/** Places for finished files, and rows of waiting ones. */
export const ROWS = 9;
/** The height that both lists are centred on. */
export const MIDDLE = 182;
export const PITCH = 33;

export interface Layout {
  /** A phone: names become dots, and the drafts stand below the server. */
  small: boolean;
  width: number;
  height: number;
  listWidth: number;
  tests: Point;
  sonar: Point;
  /** Where the wires pass through the surface, down to the server and back up. */
  inlet: number;
  outlet: number;
  /** Where the lane to the drafts runs down, on a phone. */
  lane: number;
  box: { left: number; width: number; height: number; thick: number };
  /** left, top, width and height of the opening */
  hole: [number, number, number, number];
  /** From the far wall to the server box. */
  gap: number;
  depth: number;
  tilt: number;
  /** How far away the eye is. */
  distance: number;
  /** The places of the finished files. */
  out: Point[];
}

export function measure(width: number): Layout {
  const small = width < 560;
  const places = (at: (i: number) => Point) => Array.from({ length: ROWS }, (_, i) => at(i));
  if (small) {
    const tests: Point = [width * 0.45, 84];
    const box = { left: 9, width: width - 44, height: 188, thick: 56 };
    return {
      small, width, height: 560, listWidth: 22, tests, sonar: [width * 0.8, 84],
      inlet: 86, outlet: tests[0] - 60, lane: width - 9,
      box, hole: [0, 196, box.width + 18, 262], gap: 16, depth: 130, tilt: 15, distance: 1500,
      out: places((i) => [13 + (i * (width - 26)) / (ROWS - 1), 528]),
    };
  }
  const roomy = width >= 1100;
  const listWidth = Math.max(118, Math.min(214, width * (roomy ? 0.18 : 0.24)));
  const boxWidth = Math.min(400, width * (roomy ? 0.32 : 0.62));
  const left = roomy ? listWidth + Math.min(70, width * 0.045) : Math.min((width - boxWidth) / 2, listWidth);
  const pad = roomy ? 64 : Math.min(40, left);
  // The checks stand between the server, or the waiting list, and the drafts
  const from = roomy ? left + boxWidth : listWidth;
  const room = width - listWidth - from;
  const testsX = from + room * (roomy ? 0.22 : 0.33);
  return {
    small, width, height: 662, listWidth,
    tests: [testsX, MIDDLE - 18], sonar: [from + room * (roomy ? 0.62 : 0.73), MIDDLE - 18],
    inlet: roomy ? left + 38 : listWidth + 16, outlet: roomy ? from - 46 : Math.max(listWidth + 42, testsX - 66), lane: 0,
    box: { left, width: boxWidth, height: 188, thick: 76 },
    hole: [left - pad, 344, boxWidth + 2 * pad, 304], gap: 16, depth: 215, tilt: 18, distance: 2300,
    out: places((i) => [width - listWidth, MIDDLE + (i - (ROWS - 1) / 2) * PITCH]),
  };
}

/** The point after a share t of a chain of curves. */
export function pointOn(curve: Point[], t: number): Point {
  const bends = (curve.length - 1) / 3;
  const k = Math.min(bends - 1, Math.floor(t * bends));
  const q = t * bends - k;
  const u = 1 - q;
  const [a, b, c, d] = curve.slice(k * 3, k * 3 + 4);
  const mix = (j: 0 | 1) => u * u * u * a[j] + 3 * u * u * q * b[j] + 3 * u * q * q * c[j] + q * q * q * d[j];
  return [mix(0), mix(1)];
}

const straight = (a: Point, b: Point): Point[] => [a, a, b, b];
const onSurface = (curve: Point[]): Wire => [{ plane: 'surface', curve, share: 1 }];
const backwards = (wire: Wire): Wire => wire.map((piece) => ({ ...piece, curve: [...piece.curve].reverse() })).reverse();

/** Down the far wall and over the ground to the server. */
function intoOpening({ hole, depth, gap }: Layout, x: number): Wire {
  const k = x - hole[0];
  return [
    { plane: 'wall', curve: straight([k, 0], [k, depth]), share: 0.34 },
    { plane: 'ground', curve: straight([k, 0], [k, gap]), share: 0.05 },
  ];
}

/** From the edge of the opening down a lane at the right to a draft, on a phone. */
function lane({ lane: k, hole, out }: Layout, i: number): Point[] {
  const [x, y] = out[i];
  const end = hole[1] + hole[3];
  return [[k, hole[1]], [k, hole[1] + 60], [k, end - 60], [k, end - 10], [k, end + 28], [x, end + 24], [x, y - 11]];
}

export const wires = {
  /** Out of the waiting list, over the edge and down to the server. */
  toServer(at: Layout, [x, y]: Point): Wire {
    const k = at.inlet;
    const edge = at.hole[1];
    return [{ plane: 'surface', curve: [[x, y], [k, y], [k, y + (edge - y) * 0.3], [k, edge]], share: 0.61 }, ...intoOpening(at, k)];
  },
  /** Out of the server, up the wall, over the edge and forward into the tests. */
  toTests(at: Layout): Wire {
    const k = at.outlet;
    const edge = at.hole[1];
    const [x, y] = at.tests;
    return [...backwards(intoOpening(at, k)), { plane: 'surface', curve: [[k, edge], [k, edge - 60], [k, y], [x - 38, y]], share: 0.61 }];
  },
  /** From the tests back to the server, for a second try. */
  back(at: Layout): Wire {
    const k = at.outlet - 18;
    const edge = at.hole[1];
    const [x, y] = at.tests;
    return [{ plane: 'surface', curve: [[x - 38, y - 16], [k, y - 16], [k, edge - 60], [k, edge]], share: 0.61 }, ...intoOpening(at, k)];
  },
  toSonar: ({ tests, sonar }: Layout): Wire => onSurface(straight([tests[0] + 38, tests[1]], [sonar[0] - 38, sonar[1]])),
  toDraft(at: Layout, i: number): Wire {
    const [x, y]: Point = [at.sonar[0] + 38, at.sonar[1]];
    if (at.small) return onSurface([[x, y], [at.lane, y], [at.lane, y + 20], ...lane(at, i)]);
    const end = at.out[i];
    const mid = (x + end[0]) / 2;
    return onSurface([[x, y], [mid, y], [mid, end[1]], end]);
  },
  /** A file whose tests failed goes over the second check, to the list on the right. */
  toNeedsYou(at: Layout, i: number): Wire {
    const [x, y] = at.tests;
    const up = y - 66;
    const s = at.sonar[0];
    const over: Point[] = [[x, y - 38], [x, up + 6], [x + 14, up], [x + 40, up], [x + 60, up], [s - 20, up], [s + 14, up]];
    if (at.small) return onSurface([...over, [at.lane, up], [at.lane, y], ...lane(at, i)]);
    const end = at.out[i];
    const mid = (s + 38 + end[0]) / 2;
    return onSurface([...over, [mid + 10, up], [mid, end[1]], end]);
  },
};
