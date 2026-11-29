// solver.ts — Rubik's Cube two-phase solver, written from scratch in this session.
// Implements Herbert Kociemba's two-phase algorithm: phase 1 drives the cube into the
// subgroup <U, D, R2, F2, L2, B2> (all edges and corners oriented, slice edges in place),
// phase 2 finishes inside that subgroup. Coordinates, pruning tables and the IDA*
// search are built here at startup from the cubie model below; the search budget is
// counted in nodes only, never in wall-clock time, so two runs always agree byte for
// byte. No I/O, no randomness, no clock reads anywhere in this file.

export const FACES = 'URFDLB';

// ---------------------------------------------------------------- cubie model
// Corner slots URF UFL ULB UBR DFR DLF DBL DRB (0..7); edge slots
// UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A facelet index is face*9 + row*3
// + col, faces in U,R,F,D,L,B order, rows read top to bottom as seen from outside
// the cube (U seen with F at the bottom of its picture, D with F at the top).

const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7, FR = 8, FL = 9, BL = 10, BR = 11;

const at = (face: string, n: number): number => 9 * FACES.indexOf(face) + (n - 1);

// Which three facelets belong to each corner slot, in the slot's home orientation.
const CORNER_FACELETS: number[][] = [
  [at('U', 9), at('R', 1), at('F', 3)],
  [at('U', 7), at('F', 1), at('L', 3)],
  [at('U', 1), at('L', 1), at('B', 3)],
  [at('U', 3), at('B', 1), at('R', 3)],
  [at('D', 3), at('F', 9), at('R', 7)],
  [at('D', 1), at('L', 9), at('F', 7)],
  [at('D', 7), at('B', 9), at('L', 7)],
  [at('D', 9), at('R', 9), at('B', 7)],
];
// Which two facelets belong to each edge slot.
const EDGE_FACELETS: number[][] = [
  [at('U', 6), at('R', 2)],
  [at('U', 8), at('F', 2)],
  [at('U', 4), at('L', 2)],
  [at('U', 2), at('B', 2)],
  [at('D', 6), at('R', 8)],
  [at('D', 2), at('F', 8)],
  [at('D', 4), at('L', 8)],
  [at('D', 8), at('B', 8)],
  [at('F', 6), at('R', 4)],
  [at('F', 4), at('L', 6)],
  [at('B', 6), at('L', 4)],
  [at('B', 4), at('R', 6)],
];
// The colour letters of the cubie that lives in each slot when solved.
const CORNER_COLORS = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLORS = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

interface Turn {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

// The six clockwise quarter turns, as cubie permutations plus orientation deltas.
// A turn moves the cubie at slot m.cp[to] into slot `to`; its orientation changes
// by m.co[to] (corners, mod 3) / m.eo[to] (edges, mod 2).
export const BASIC: Turn[] = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

/** A cube in cubie form: corner permutation/orientation (8) and edge permutation/orientation (12). */
export class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];

  constructor(o?: Cube) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }

  clone(): Cube {
    return new Cube(this);
  }

  /** Applies turn m to the corners only. */
  multiplyCorners(m: Turn): Cube {
    const cp = new Array<number>(8);
    const co = new Array<number>(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }

  /** Applies turn m to the edges only. */
  multiplyEdges(m: Turn): Cube {
    const ep = new Array<number>(12);
    const eo = new Array<number>(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }

  /** Applies move number m (face*3 + power: 0 quarter, 1 half, 2 counter-quarter). */
  turn(m: number): Cube {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.multiplyCorners(face).multiplyEdges(face);
    return this;
  }

  apply(moves: number[]): Cube {
    for (const m of moves) this.turn(m);
    return this;
  }

  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }

  /** The 54-letter facelet string of this cube. */
  toFacelets(): string {
    const out = new Array<string>(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++)
      for (let n = 0; n < 3; n++)
        out[CORNER_FACELETS[i][(n + this.co[i]) % 3]] = CORNER_COLORS[this.cp[i]][n];
    for (let i = 0; i < 12; i++)
      for (let n = 0; n < 2; n++)
        out[EDGE_FACELETS[i][(n + this.eo[i]) % 2]] = EDGE_COLORS[this.ep[i]][n];
    return out.join('');
  }

  /** The cube a facelet string names, or null when it names no reachable cube. */
  static fromFacelets(s: string): Cube | null {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set<number>();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELETS[i][ori]] !== 'U' && s[CORNER_FACELETS[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELETS[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELETS[i][(ori + 2) % 3]];
      const j = CORNER_COLORS.findIndex(
        (cc) => cc[0] === s[CORNER_FACELETS[i][ori]] && cc[1] === col1 && cc[2] === col2,
      );
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELETS[i][0]];
      const b = s[EDGE_FACELETS[i][1]];
      let j = EDGE_COLORS.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLORS.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

/** The name of move number m: U, U2, U', R, ... */
export const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

/** A move string (whitespace-separated) as move numbers, or null on a bad token. */
export function parseMoves(text: string): number[] | null {
  const out: number[] = [];
  for (const tok of text.split(/\s+/)) {
    if (tok === '') continue;
    const m = /^([URFDLB])([2']?)$/.exec(tok);
    if (m === null) return null;
    out.push(FACES.indexOf(m[1]) * 3 + (m[2] === '' ? 0 : m[2] === '2' ? 1 : 2));
  }
  return out;
}

// ---------------------------------------------------------------- coordinates
// A coordinate is one number that captures part of the cube: the corner twist
// (base-3 number of the first seven corner orientations, 2187 values), the edge
// flip (base-2 of the first eleven edge orientations, 2048 values), and
// permutation indices for a chosen run of cubies (a combination part — which
// slots the cubies occupy — times a factorial part — their order). The search
// below only ever moves coordinates through precomputed tables, never cubes.

const choose = (n: number, k: number): number => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
};
const factorial = (n: number): number => {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
};
const rotateLeft = (a: number[], l: number, r: number): void => {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
};
const rotateRight = (a: number[], l: number, r: number): void => {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
};

interface Coord {
  get(cube: Cube): number;
  set(cube: Cube, index: number): Cube;
}

// Permutation index for the cubies start..end of the corners (cp) or edges (ep).
// fromEnd picks the combination from the far end of the slots instead of the near
// end; that is how the slice-edge coordinate counts. get/set are inverses.
function permutationIndex(corners: boolean, start: number, end: number, fromEnd = false): Coord {
  const span = end - start;
  const maxB = factorial(span + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array<number>(span + 1).fill(0);
  return {
    set(cube: Cube, index: number): Cube {
      for (let i = 0; i <= span; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= span; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(our, 0, j);
          k--;
        }
      }
      let x = span;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = choose(maxAll - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[span - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = choose(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
    get(cube: Cube): number {
      const perm = cube[name];
      for (let i = 0; i <= span; i++) our[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += choose(maxAll - j, x + 1);
            our[span - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += choose(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = span; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotateLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD: Record<string, Coord> = {
  twist: {
    set(cube: Cube, twist: number): Cube {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube: Cube, flip: number): Cube {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};

const cornerParity = (cube: Cube): number => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables
const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495; // combinations of 4 slice edges among 12 slots
const N_SLICE2 = 24; // orders of the 4 slice edges once they sit in the slice
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

// A quarter turn flips corner parity; a half turn does not. Rows: parity 0/1.
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

// Moves allowed after a move of face `last` (6 = none yet): never the same face
// twice running, and opposite faces only in the order U-then-D, R-then-L, F-then-B
// (the two orders reach the same cube, so one of them is dropped).
const NEXT1: Int8Array[] = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let face = 0; face < 6; face++)
    if (last === 6 || (face !== last && face !== last - 3))
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2: Int8Array[] = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))),
);

interface Tables {
  twist: Int32Array;
  flip: Int32Array;
  FRtoBR: Int32Array;
  URFtoDLF: Int32Array;
  URtoDF: Int32Array;
  URtoUL: Int32Array;
  UBtoDF: Int32Array;
  merge: Int32Array;
  sliceTwist: Uint8Array;
  sliceFlip: Uint8Array;
  sliceURFtoDLFParity: Uint8Array;
  sliceURtoDFParity: Uint8Array;
}

let T: Tables | null = null;

// Move table for one coordinate: table[coord*18 + move] = the coordinate after
// the move. Built by setting a fresh cube to each coordinate value and turning it.
function moveTable(corners: boolean, coord: string, size: number): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        if (corners) cube.multiplyCorners(BASIC[j]);
        else cube.multiplyEdges(BASIC[j]);
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      if (corners) cube.multiplyCorners(BASIC[j]);
      else cube.multiplyEdges(BASIC[j]);
    }
  }
  return table;
}

// Pruning table: the fewest moves that reach coordinate 0 from each value,
// found by breadth-first search outward from 0 over the given moves.
function pruningTable(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

/** Builds every table once (about a second or two); later calls are no-ops. */
export function initTables(): Tables {
  if (T) return T;
  const twist = moveTable(true, 'twist', N_TWIST);
  const flip = moveTable(false, 'flip', N_FLIP);
  const FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  const URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  const URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  const URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  const UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  // Merge: the URtoDF coordinate of a cube whose UR/UF/UL edges sit as URtoUL
  // says and whose UB/DF/DB edges sit as UBtoDF says (only the 336 values each
  // coordinate takes inside the phase-2 subgroup are combined).
  const merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            v = -1;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const allMoves = Array.from({ length: 18 }, (_, m) => m);
  // Phase-1 pruning: how far (twist, slice) and (flip, slice) are from the subgroup.
  const sliceTwist = pruningTable(N_SLICE1 * N_TWIST, allMoves, (i, m) => {
    const slice = i % N_SLICE1;
    const tw = (i / N_SLICE1) | 0;
    return twist[tw * 18 + m] * N_SLICE1 + ((FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  const sliceFlip = pruningTable(N_SLICE1 * N_FLIP, allMoves, (i, m) => {
    const slice = i % N_SLICE1;
    const fl = (i / N_SLICE1) | 0;
    return flip[fl * 18 + m] * N_SLICE1 + ((FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  // Phase-2 pruning: how far (URFtoDLF, slice-permutation, parity) and
  // (URtoDF, slice-permutation, parity) are from solved, inside phase-2 moves.
  const sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (URFtoDLF[c * 18 + m] * N_SLICE2 + FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  const sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (URtoDF[c * 18 + m] * N_SLICE2 + FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T = { twist, flip, FRtoBR, URFtoDLF, URtoDF, URtoUL, UBtoDF, merge, sliceTwist, sliceFlip, sliceURFtoDLFParity, sliceURtoDFParity };
  return T;
}

// ---------------------------------------------------------------- the search
export interface SolveOptions {
  maxLength?: number;
  nodes?: number;
  first?: boolean;
}
export interface SolveResult {
  moves: number[] | null;
  nodes: number;
}

/**
 * The shortest solution of `cube` this search finds within maxLength moves and
 * a budget of `nodes` search nodes. Phase 1 is an iterative-deepening search
 * into the subgroup; every phase-1 solution it meets starts a phase-2 search
 * for the remaining moves, and the best total found so far caps both. With
 * `first` it stops at the first solution (the quick fallback); otherwise it
 * keeps going for shorter ones until the node budget is spent. Deterministic:
 * the move order is fixed and the budget is counted in nodes, never in time.
 */
export function solve(cube: Cube, { maxLength = 22, nodes = Infinity, first = false }: SolveOptions = {}): SolveResult {
  const t = initTables();
  const twist = t.twist;
  const flip = t.flip;
  const frtobrT = t.FRtoBR;
  const urftodlfT = t.URFtoDLF;
  const urtodfT = t.URtoDF;
  const urtoulT = t.URtoUL;
  const ubtodfT = t.UBtoDF;
  const mergeT = t.merge;
  const sliceTwistT = t.sliceTwist;
  const sliceFlipT = t.sliceFlip;
  const sliceURFtoDLFT = t.sliceURFtoDLFParity;
  const sliceURtoDFT = t.sliceURtoDFParity;

  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = maxLength + 1;
  let spent = 0;
  let stop = false;

  // Lower bounds on the moves still needed: phase 1 from (flip, twist, slice),
  // phase 2 from (URtoDF, URFtoDLF, slice-permutation, parity).
  const dist1 = (fl: number, tw: number, sl: number): number => {
    const a = sliceFlipT[N_SLICE1 * fl + sl];
    const b = sliceTwistT[N_SLICE1 * tw + sl];
    return a > b ? a : b;
  };
  const dist2 = (urtodf: number, urftodlf: number, fr: number, pa: number): number => {
    const a = sliceURtoDFT[(N_SLICE2 * urtodf + fr) * 2 + pa];
    const b = sliceURFtoDLFT[(N_SLICE2 * urftodlf + fr) * 2 + pa];
    return a > b ? a : b;
  };

  function phase2(depth: number, togo: number, urtodf: number, urftodlf: number, fr: number, parity: number, last: number): boolean {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    const d = dist2(urtodf, urftodlf, fr, parity);
    if (togo === 0) return d === 0;
    if (d > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, urtodfT[urtodf * 18 + m], urftodlfT[urftodlf * 18 + m], frtobrT[fr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let urftodlf = urftodlf0;
    let fr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = urftodlfT[urftodlf * 18 + m];
      fr = frtobrT[fr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = urtoulT[urtoul * 18 + m];
      ubtodf = ubtodfT[ubtodf * 18 + m];
    }
    const urtodf = mergeT[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, fr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, fr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, fl: number, tw: number, slice: number, last: number): void {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    const d = dist1(fl, tw, slice);
    if (togo === 0) {
      // A phase-1 solution must not end on a phase-2 move: that move belongs
      // to phase 2 instead, so ending here would only duplicate solutions.
      if (d === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (d > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, flip[fl * 18 + m], twist[tw * 18 + m], (frtobrT[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ---------------------------------------------------------------- rotations
// A whole-cube rotation is a 3x3 signed permutation matrix on (x, y, z), with
// x toward R, y toward U, z toward F. Rotating the cube and renaming the colours
// so the centres match the faces again gives another valid facelet string for
// the same physical scramble seen from another angle; solving that string and
// mapping the moves back solves the original cube. The two-phase search cares
// which axis is U/D, so the six axis choices search genuinely different trees.

const FACE_NORMALS: Record<string, number[]> = {
  U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1],
};
// Position (x, y, z) of the facelet at (row, col) of each face, rows and columns
// as seen from outside the cube (U with F at the bottom, D with F at the top).
function faceletPos(face: string, r: number, c: number): number[] {
  switch (face) {
    case 'U': return [c - 1, 1, r - 1];
    case 'R': return [1, 1 - r, 1 - c];
    case 'F': return [c - 1, 1 - r, 1];
    case 'D': return [c - 1, -1, 1 - r];
    case 'L': return [-1, 1 - r, c - 1];
    default: return [1 - c, 1 - r, -1]; // B
  }
}
// (row, col) of a facelet at position (x, y, z) on the given face.
function posToRowCol(face: string, x: number, y: number, z: number): [number, number] {
  switch (face) {
    case 'U': return [z + 1, x + 1];
    case 'R': return [1 - y, 1 - z];
    case 'F': return [1 - y, x + 1];
    case 'D': return [1 - z, x + 1];
    case 'L': return [1 - y, z + 1];
    default: return [1 - y, 1 - x]; // B
  }
}
const NORMAL_TO_FACE: Record<string, string> = {
  '0,1,0': 'U', '1,0,0': 'R', '0,0,1': 'F', '0,-1,0': 'D', '-1,0,0': 'L', '0,0,-1': 'B',
};
const applyMat = (m: number[], p: number[]): number[] => [
  m[0] * p[0] + m[1] * p[1] + m[2] * p[2],
  m[3] * p[0] + m[4] * p[1] + m[5] * p[2],
  m[6] * p[0] + m[7] * p[1] + m[8] * p[2],
];
const transposeMat = (m: number[]): number[] => [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
const matMul = (a: number[], b: number[]): number[] => {
  const o = new Array<number>(9);
  for (let r = 0; r < 3; r++)
    for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
};

// The 24 rotations, generated from a quarter turn about the R axis (U -> F)
// and a quarter turn about the U axis (F -> R).
export const ROTATIONS: number[][] = (() => {
  const rx = [1, 0, 0, 0, 0, -1, 0, 1, 0];
  const ry = [0, 0, 1, 0, 1, 0, -1, 0, 0];
  const out: number[][] = [];
  const seen = new Set<string>();
  const queue: number[][] = [[1, 0, 0, 0, 1, 0, 0, 0, 1]];
  seen.add(queue[0].join(','));
  while (queue.length > 0) {
    const m = queue.shift()!;
    out.push(m);
    for (const g of [rx, ry]) {
      const nm = matMul(g, m);
      const k = nm.join(',');
      if (!seen.has(k)) {
        seen.add(k);
        queue.push(nm);
      }
    }
  }
  return out;
})();

// Six axis orientations: which face plays the role of U (U, F, D, B, L, R).
export const AXES: number[][] = (() => {
  const rx = [1, 0, 0, 0, 0, -1, 0, 1, 0];
  const rz = [0, -1, 0, 1, 0, 0, 0, 0, 1];
  const id = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const rx2 = matMul(rx, rx);
  return [id, rx, rx2, matMul(rx, rx2), rz, transposeMat(rz)];
})();

/** The facelet string of the cube rotated by matrix M (colours renamed so the centres match the faces). */
export function rotateString(S: string, M: number[]): string {
  const Mi = transposeMat(M);
  const out = new Array<string>(54);
  for (let fi = 0; fi < 6; fi++) {
    const f2 = FACES[fi];
    const n2 = FACE_NORMALS[f2];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const p2 = faceletPos(f2, r, c);
        const p1 = applyMat(Mi, p2);
        const n1 = applyMat(Mi, n2);
        const f1 = NORMAL_TO_FACE[n1.join(',')];
        const [r1, c1] = posToRowCol(f1, p1[0], p1[1], p1[2]);
        const oldIdx = FACES.indexOf(f1) * 9 + r1 * 3 + c1;
        const oldLetter = S[oldIdx];
        const newLetter = NORMAL_TO_FACE[applyMat(M, FACE_NORMALS[oldLetter]).join(',')];
        out[fi * 9 + r * 3 + c] = newLetter;
      }
    }
  }
  return out.join('');
}

/** Maps a move number from the rotated frame back to the original frame. */
export function mapMoveBack(m: number, M: number[]): number {
  const Mi = transposeMat(M);
  const f2 = FACES[(m / 3) | 0];
  const f1 = NORMAL_TO_FACE[applyMat(Mi, FACE_NORMALS[f2]).join(',')];
  return FACES.indexOf(f1) * 3 + (m % 3);
}
