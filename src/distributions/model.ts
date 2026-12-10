import type {
  CourseDistribution, DistributionAssignment, DistributionGroup, ScoreStatistics,
} from '../../supabase/functions/_shared/providers/canvas-distributions.ts';
import { overallGpa, type CourseLevel } from '../utils/gpa';

export type { CourseDistribution, DistributionAssignment, ScoreStatistics };

type Quantile = (p: number) => number;
type Values = { score: number; possible: number };
interface ModelAssignment extends Values {
  source: DistributionAssignment;
  group: DistributionGroup;
}
export interface ComparedAssignment {
  source: DistributionAssignment;
  group: DistributionGroup;
  score: number;
  possible: number;
  percentile: number;
  median: number;
  publishedMedian: boolean;
  quartiles: boolean;
  dropped: boolean;
  completion: boolean;
}

export interface Rank {
  percentile: number;
  topFrom: number;
  topTo: number;
  matchedGrade: number;
  median: number;
  count: number;
  quartiles: number;
  curves: number[][];
}

export interface GroupStanding {
  id: string;
  name: string;
  weight: number | null;
  grade: number | null;
  average: number | null;
  rank: Rank | null;
}

export interface CourseStanding {
  id: string;
  grade: number | null;
  average: number | null;
  rank: Rank | null;
  groups: GroupStanding[];
  assignments: ComparedAssignment[];
  eligible: number;
  droppedCount: number;
  hasDropRules: boolean;
}

export interface CombinedStanding {
  percentile: number;
  topFrom: number;
  topTo: number;
  rankedCount: number;
  gradedCount: number;
  gpaOnly: boolean;
  average: number | null;
  grade: number | null;
  weightedGpa: number | null;
  unweightedGpa: number | null;
  honors: string | null;
}

const clamp = (n: number, low = 0, high = 1) => Math.max(low, Math.min(high, n));
const avg = (values: number[]) => values.length ? values.reduce((sum, x) => sum + x, 0) / values.length : null;

export function normalCdf(z: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const tail = 0.3989422804014327 * Math.exp(-z * z / 2) * t *
    (0.319381530 + t * (-0.356563782 + t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return z < 0 ? tail : 1 - tail;
}

export function normalQuantile(p: number) {
  let left = -8, right = 8;
  for (let i = 0; i < 28; i++) {
    const middle = (left + right) / 2;
    if (normalCdf(middle) < p) left = middle;
    else right = middle;
  }
  return (left + right) / 2;
}

const scoreTolerance = 1e-8;

// Inverse of a piecewise-linear quantile curve. The middle of a flat
// segment assigns tied scores the same rank rather than choosing one edge.
export function percentileOnCurve(values: number[], target: number): number {
  const end = values.length - 1;
  if (target < values[0] - scoreTolerance) return 0;
  if (target > values[end] + scoreTolerance) return 1;
  let first = 0, last = end;
  while (first < last) {
    const middle = (first + last) >>> 1;
    if (values[middle] < target - scoreTolerance) first = middle + 1;
    else last = middle;
  }
  const lower = first;
  if (Math.abs(values[lower] - target) <= scoreTolerance) {
    last = end;
    while (first < last) {
      const middle = (first + last + 1) >>> 1;
      if (values[middle] <= target + scoreTolerance) first = middle;
      else last = middle - 1;
    }
    return end ? (lower + first) / (2 * end) : 0.5;
  }
  return (lower - 1 + (target - values[lower - 1]) / (values[lower] - values[lower - 1])) / end;
}

function interpolatedQuantile(values: number[], p: number): number {
  const index = clamp(p) * (values.length - 1);
  const low = Math.floor(index);
  return values[low] + (values[Math.ceil(index)] - values[low]) * (index - low);
}

function logGamma(z: number): number {
  const g = 7;
  const p = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028,
    771.32342877765313, -176.61502916214059, 12.507343278686905,
    -0.13857109526572012, 9.9843695780195716e-6, 1.5056327351493116e-7,
  ];
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z);
  const zShift = z - 1;
  let x = p[0];
  for (let i = 1; i < p.length; i++) x += p[i] / (zShift + i);
  const t = zShift + g + 0.5;
  return 0.5 * Math.log(2 * Math.PI) + (zShift + 0.5) * Math.log(t) - t + Math.log(x);
}

function betaContinuedFraction(a: number, b: number, x: number): number {
  const maxIter = 200;
  const eps = 3e-12;
  const fpMin = 1e-30;
  const qab = a + b, qap = a + 1, qam = a - 1;
  let c = 1;
  let d = 1 - (qab * x) / qap;
  if (Math.abs(d) < fpMin) d = fpMin;
  d = 1 / d;
  let h = d;
  for (let m = 1; m <= maxIter; m++) {
    const m2 = 2 * m;
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2));
    d = 1 + aa * d; if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c; if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d; h *= d * c;
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2));
    d = 1 + aa * d; if (Math.abs(d) < fpMin) d = fpMin;
    c = 1 + aa / c; if (Math.abs(c) < fpMin) c = fpMin;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < eps) break;
  }
  return h;
}

function regIncBeta(x: number, a: number, b: number): number {
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  const bt = Math.exp(logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x));
  if (x < (a + 1) / (a + b + 2)) return (bt * betaContinuedFraction(a, b, x)) / a;
  return 1 - (bt * betaContinuedFraction(b, a, 1 - x)) / b;
}

function betaQuantile(u: number, a: number, b: number): number {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  let lo = 0, hi = 1;
  for (let i = 0; i < 35; i++) {
    const mid = 0.5 * (lo + hi);
    if (regIncBeta(mid, a, b) < u) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

function assignmentCurve(stats: ScoreStatistics, possible: number) {
  const mean = stats.mean;
  let low = stats.low ?? Math.min(0, mean);
  let high = stats.high ?? Math.max(possible, mean);
  if (high < low) [low, high] = [high, low];
  if (mean < low) low = mean;
  if (mean > high) high = mean;

  const quartiles = stats.median !== null && stats.lowerQuartile !== null && stats.upperQuartile !== null;
  const span = high - low;
  if (span <= 1e-9) {
    return {
      quartiles,
      quantile: () => mean,
      percentile: (score: number) =>
        score < mean - 1e-9 ? 0 : score > mean + 1e-9 ? 1 : 0.5,
    };
  }

  let q1: number;
  let median: number;
  let q3: number;
  if (quartiles) {
    q1 = clamp(stats.lowerQuartile!, low, high);
    median = clamp(stats.median!, q1, high);
    q3 = clamp(stats.upperQuartile!, median, high);
  } else {
    const normMean = clamp((mean - low) / span, 0.02, 0.98);
    const kappa = 5;
    const alpha = Math.max(0.5, kappa * normMean);
    const beta = Math.max(0.5, kappa * (1 - normMean));
    q1 = low + span * betaQuantile(0.25, alpha, beta);
    median = low + span * betaQuantile(0.5, alpha, beta);
    q3 = low + span * betaQuantile(0.75, alpha, beta);
  }

  const m1 = 0.5 * (q1 + median);
  const m2 = 0.5 * (median + q3);
  const priorAlpha = 0.6;
  const evalMean = (lambda: number) => {
    const alphaL = clamp(priorAlpha * Math.exp(-lambda), 0.08, 12);
    const alphaU = clamp(priorAlpha * Math.exp(lambda), 0.08, 12);
    const m0 = low + (q1 - low) / (1 + alphaL);
    const m3 = high - (high - q3) / (1 + alphaU);
    return { alphaL, alphaU, estMean: 0.25 * (m0 + m1 + m2 + m3) };
  };

  let lamLo = -3, lamHi = 3;
  for (let i = 0; i < 30; i++) {
    const lamMid = 0.5 * (lamLo + lamHi);
    if (evalMean(lamMid).estMean < mean) lamLo = lamMid;
    else lamHi = lamMid;
  }
  const { alphaL, alphaU } = evalMean(0.5 * (lamLo + lamHi));

  const quantile = (uRaw: number): number => {
    const u = clamp(uRaw, 0, 1);
    if (u <= 0.25) return low + (q1 - low) * Math.pow(u / 0.25, alphaL);
    if (u <= 0.5) return q1 + (median - q1) * ((u - 0.25) / 0.25);
    if (u <= 0.75) return median + (q3 - median) * ((u - 0.5) / 0.25);
    return high - (high - q3) * Math.pow((1 - u) / 0.25, alphaU);
  };

  const knots = [low, q1, median, q3, high];
  const knotUs = [0, 0.25, 0.5, 0.75, 1];
  const tol = 1e-9;
  const invSegment = (segIdx: number, x: number): number => {
    if (segIdx === 0) {
      const d = q1 - low;
      return d <= tol ? 0 : 0.25 * Math.pow(clamp((x - low) / d, 0, 1), 1 / alphaL);
    }
    if (segIdx === 1) {
      const d = median - q1;
      return d <= tol ? 0.25 : 0.25 + 0.25 * clamp((x - q1) / d, 0, 1);
    }
    if (segIdx === 2) {
      const d = q3 - median;
      return d <= tol ? 0.5 : 0.5 + 0.25 * clamp((x - median) / d, 0, 1);
    }
    const d = high - q3;
    return d <= tol ? 0.75 : 1 - 0.25 * Math.pow(clamp((high - x) / d, 0, 1), 1 / alphaU);
  };

  const percentile = (x: number): number => {
    if (x < low - tol) return 0;
    if (x > high + tol) return 1;
    let lowU = 0;
    for (let k = 0; k < 4; k++) {
      if (knots[k + 1] < x - tol) lowU = knotUs[k + 1];
      else if (knots[k] < x - tol) { lowU = invSegment(k, x); break; }
      else break;
    }
    let highU = 1;
    for (let k = 3; k >= 0; k--) {
      if (knots[k] > x + tol) highU = knotUs[k];
      else if (knots[k + 1] > x + tol) { highU = invSegment(k, x); break; }
      else break;
    }
    if (highU < lowU) highU = lowU;
    return 0.5 * (lowU + highU);
  };

  return { quartiles, quantile, percentile };
}

function sumPoints(items: Values[]): Values {
  return items.reduce((sum, item) => ({
    score: sum.score + item.score, possible: sum.possible + item.possible,
  }), { score: 0, possible: 0 });
}

function inGrade(assignment: DistributionAssignment) {
  return !assignment.excused && !assignment.omitFromFinal && assignment.possible !== null;
}

function selectDrops(items: ModelAssignment[], group: DistributionGroup): Set<string> {
  const remaining = [...items];
  const dropped = new Set<string>();
  const protectedIds = new Set(group.neverDrop);
  const sum = sumPoints(remaining);
  const available = remaining.filter((item) => !protectedIds.has(item.source.id)).length;
  const minRemaining = Math.max(1, remaining.length - available);
  const rules = [{ count: group.dropLowest, sign: 1 }, { count: group.dropHighest, sign: -1 }];
  for (const { count, sign } of rules) {
    for (let drop = 0; drop < count && remaining.length > minRemaining; drop++) {
      let pick: ModelAssignment | null = null;
      let best = -Infinity;
      for (const item of remaining) {
        if (protectedIds.has(item.source.id) || sum.possible <= item.possible) continue;
        const result = sign * ((sum.score - item.score) / (sum.possible - item.possible));
        if (result > best) { pick = item; best = result; }
      }
      if (!pick) break;
      dropped.add(pick.source.id);
      remaining.splice(remaining.indexOf(pick), 1);
      sum.possible -= pick.possible;
      sum.score -= pick.score;
    }
  }
  return dropped;
}

interface WeightedAssignment extends ModelAssignment { scale: number }

function withWeights(items: ModelAssignment[], weighted: boolean, onlyGraded: boolean): WeightedAssignment[] {
  const totals = new Map<string, number>();
  let totalPossible = 0;
  for (const item of items) {
    totals.set(item.group.id, (totals.get(item.group.id) ?? 0) + item.possible);
    totalPossible += item.possible;
  }
  if (!weighted) return totalPossible > 0 ? items.map((item) => ({ ...item, scale: 100 / totalPossible })) : [];

  let activeWeight = 0;
  for (const group of new Set(items.map((item) => item.group))) {
    if (totals.get(group.id)) activeWeight += group.weight;
  }
  if (!activeWeight) return [];
  const normalizer = onlyGraded ? Math.min(activeWeight, 100) : 100;
  return items.flatMap((item) => {
    const points = totals.get(item.group.id) ?? 0;
    return points > 0 && item.group.weight > 0
      ? [{ ...item, scale: 100 * item.group.weight / normalizer / points }]
      : [];
  });
}

function weightedValue(items: WeightedAssignment[], read: (item: WeightedAssignment) => number) {
  return items.length ? items.reduce((total, item) => total + item.scale * read(item), 0) : null;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function midRankPercentile(samples: Float64Array, target: number): number {
  const n = samples.length;
  const tol = 1e-9;
  let below = 0;
  let equal = 0;
  for (let i = 0; i < n; i++) {
    const v = samples[i];
    if (v < target - tol) below++;
    else if (v <= target + tol) equal++;
  }
  return (below + 0.5 * equal) / n;
}

const correlations = [0.35, 0.55, 0.75];
const grid = Array.from({ length: 101 }, (_, index) => index / 100);
const simulationCount = 1000;
let cachedStratifiedLatent: Float64Array | null = null;

function getStratifiedLatent(): Float64Array {
  if (cachedStratifiedLatent) return cachedStratifiedLatent;
  const half = simulationCount / 2;
  const arr = new Float64Array(simulationCount);
  for (let m = 0; m < half; m++) {
    const uPos = normalQuantile((m + 0.5) / simulationCount);
    arr[2 * m] = uPos;
    arr[2 * m + 1] = -uPos;
  }
  cachedStratifiedLatent = arr;
  return arr;
}

function simulatedStandings(items: { quantile: Quantile; scale: number }[], target: number): {
  curves: number[][];
  percentiles: number[];
  median: number;
} {
  const half = simulationCount / 2;
  const uLatent = getStratifiedLatent();
  const rng = mulberry32(0x5ca1ab1e);
  const nItems = items.length;
  const eps = new Float64Array(simulationCount * nItems);
  for (let i = 0; i < nItems; i++) {
    for (let m = 0; m < half; m++) {
      let u1 = rng();
      if (u1 < 1e-12) u1 = 1e-12;
      const u2 = rng();
      const z = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      eps[(2 * m) * nItems + i] = z;
      eps[(2 * m + 1) * nItems + i] = -z;
    }
  }

  const sums = correlations.map((rho) => {
    const shared = Math.sqrt(rho);
    const independent = Math.sqrt(1 - rho);
    const totals = new Float64Array(simulationCount);
    for (let s = 0; s < simulationCount; s++) {
      const uVal = shared * uLatent[s];
      const rowOffset = s * nItems;
      let total = 0;
      for (let i = 0; i < nItems; i++) {
        total += items[i].scale * items[i].quantile(normalCdf(uVal + independent * eps[rowOffset + i]));
      }
      totals[s] = total;
    }
    return totals;
  });

  const percentiles = sums.map((scores) => midRankPercentile(scores, target));
  const curves = sums.map((scores) => {
    scores.sort();
    const sorted = Array.from(scores);
    return grid.map((p) => interpolatedQuantile(sorted, p));
  });
  const mid = simulationCount / 2;
  const median = 0.5 * (sums[1][mid - 1] + sums[1][mid]);
  return { curves, percentiles, median };
}

function rankAt(rank: Rank, score: number, percentiles = rank.curves.map((curve) => percentileOnCurve(curve, score))): Rank {
  const tops = percentiles.map((p) => (1 - p) * 100);
  return {
    ...rank,
    matchedGrade: score,
    percentile: percentiles[1],
    topFrom: Math.min(...tops),
    topTo: Math.max(...tops),
  };
}

function rankAssignments(weighted: WeightedAssignment[]): Rank | null {
  const items = weighted.flatMap((item) => {
    const stats = item.source.statistics;
    const curve = stats && assignmentCurve(stats, item.possible);
    return curve && item.possible > 0 ? [{ ...item, ...curve }] : [];
  });
  if (!items.length) return null;
  const matchedGrade = items.reduce((sum, item) => sum + item.scale * item.score, 0);
  const single = items.length === 1 ? items[0] : null;
  if (single) {
    const curves = correlations.map(() => grid.map((p) => single.scale * single.quantile(p)));
    const exactSingle = correlations.map(() => single.percentile(single.score));
    return rankAt({
      percentile: 0.5, topFrom: 50, topTo: 50, matchedGrade,
      median: single.scale * single.quantile(0.5), count: 1,
      quartiles: single.quartiles ? 1 : 0, curves,
    }, matchedGrade, exactSingle);
  }
  const { curves, percentiles, median } = simulatedStandings(items, matchedGrade);
  return rankAt({
    percentile: 0.5, topFrom: 50, topTo: 50, matchedGrade,
    median, count: items.length, quartiles: items.filter((item) => item.quartiles).length, curves,
  }, matchedGrade, percentiles);
}

export function summarizeCourse(data: CourseDistribution, onlyGraded = true, overrides: Record<string, number> = {}): CourseStanding {
  const earned: ModelAssignment[] = [];
  const published: ModelAssignment[] = [];
  const compared: ComparedAssignment[] = [];
  let droppedCount = 0;
  const useOverride = Object.keys(overrides).length > 0;

  const groupProfiles = data.groups.map((group): GroupStanding => {
    const gradeable = group.assignments.flatMap((source) => {
      const score = overrides[source.id] ?? source.score;
      if (!inGrade(source) || (score === null && onlyGraded)) return [];
      return [{ source, group, score: score ?? 0, possible: source.possible! }];
    });
    const dropped = selectDrops(gradeable, group);
    droppedCount += dropped.size;
    const active = gradeable.filter((item) => !dropped.has(item.source.id));
    const withStatistics = active.filter((item) => item.possible > 0 && item.source.statistics &&
      assignmentCurve(item.source.statistics, item.possible) !== null);
    earned.push(...active);
    published.push(...withStatistics);
    for (const source of group.assignments) {
      const score = overrides[source.id] ?? source.score;
      if (score === null || !source.statistics || !source.possible || source.excused || source.omitFromFinal) continue;
      const curve = assignmentCurve(source.statistics, source.possible);
      if (!curve) continue;
      const median = source.statistics.median ?? curve.quantile(0.5);
      const completion = source.statistics.low !== null && source.statistics.high !== null &&
        (source.statistics.high - source.statistics.low) / source.possible <= 0.05 &&
        source.statistics.mean / source.possible >= 0.95;
      compared.push({
        source, group, score, possible: source.possible,
        percentile: curve.percentile(score), median, quartiles: curve.quartiles,
        publishedMedian: source.statistics.median !== null, dropped: dropped.has(source.id), completion,
      });
    }
    const assignments = withWeights(withStatistics, false, onlyGraded);
    return {
      id: group.id, name: group.name, weight: data.weighted ? group.weight : null,
      grade: weightedValue(withWeights(active, false, onlyGraded), (item) => item.score),
      average: weightedValue(assignments, (item) => item.source.statistics!.mean),
      rank: rankAssignments(assignments),
    };
  });

  // Class comparisons use the same set of published work on both sides.
  // An unpublished or ungraded group cannot contribute to this comparison.
  const matched = withWeights(published, data.weighted, true);
  return {
    id: data.id,
    grade: useOverride
      ? weightedValue(withWeights(earned, data.weighted, onlyGraded), (item) => item.score)
      : onlyGraded ? data.currentScore : data.finalScore,
    average: weightedValue(matched, (item) => item.source.statistics!.mean),
    rank: rankAssignments(matched),
    groups: groupProfiles.filter((group) => group.grade !== null || group.average !== null),
    assignments: compared,
    droppedCount,
    eligible: earned.filter((item) => item.possible > 0 && item.source.score !== null &&
      (!data.weighted || item.group.weight > 0)).length,
    hasDropRules: data.groups.some((group) => group.dropLowest > 0 || group.dropHighest > 0),
  };
}

export const topPercentText = (percentile: number) =>
  `Top ${Math.max(1, Math.min(100, Math.round((1 - percentile) * 100)))}%`;

export const percentileText = (percentile: number) => {
  const n = Math.round(percentile * 100);
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] ?? 'th');
  return `${n}${suffix}`;
};

export function comparisonMargin(assignment: ComparedAssignment) {
  return (assignment.score - assignment.median) / assignment.possible * 100;
}

export function estimateCourseAt(course: CourseStanding, grade: number): CourseStanding {
  if (course.grade === null || Math.abs(grade - course.grade) < 1e-8) return course;
  return {
    ...course, grade,
    rank: course.rank ? rankAt(course.rank, course.rank.matchedGrade + grade - course.grade) : null,
  };
}

const selectivity: Record<Exclude<CourseLevel, 'Free'>, { center: number; scale: number }> = {
  Regular: { center: 0, scale: 1 }, Honors: { center: 0.30, scale: 0.88 }, AP: { center: 0.55, scale: 0.80 },
};

export function combineStandings(rows: { standing: CourseStanding; level: CourseLevel; schoolGpaModel: boolean }[]): CombinedStanding | null {
  const courses = rows.filter(({ level }) => level !== 'Free');
  const schoolModel = courses.length > 0 && courses.every(({ schoolGpaModel }) => schoolGpaModel);
  const graded = courses.filter(({ standing }) => standing.grade !== null);
  const ranked = courses.filter(({ standing }) => standing.rank !== null);
  const weightedGpa = schoolModel ? overallGpa(graded.map(({ standing, level }) => ({ score: standing.grade, level }))) : null;
  const unweightedGpa = schoolModel ? overallGpa(graded.map(({ standing }) => ({ score: standing.grade, level: 'Regular' }))) : null;
  if (!ranked.length && weightedGpa === null) return null;

  const gpaDeviation = weightedGpa === null ? null : (weightedGpa - 3.77) / 0.42;
  const zGpa = gpaDeviation === null ? null : gpaDeviation > 1.5
    ? 1.5 + 1.1 * Math.tanh((gpaDeviation - 1.5) / 1.1)
    : gpaDeviation < -1.5 ? -1.5 + 1.3 * Math.tanh((gpaDeviation + 1.5) / 1.3) : gpaDeviation;

  function combinedZ(percentile: (rank: Rank) => number, correlation: number) {
    const z = ranked.map(({ standing, level }) => {
      const value = normalQuantile(clamp(percentile(standing.rank!), 0.005, 0.995));
      const pool = schoolModel && level !== 'Free' ? selectivity[level] : selectivity.Regular;
      return pool.center + pool.scale * value;
    });
    if (!z.length) return zGpa ?? 0;
    const aggregate = (avg(z) ?? 0) / Math.sqrt((1 + (z.length - 1) * correlation) / z.length);
    return zGpa === null ? aggregate : 0.75 * aggregate + 0.25 * zGpa;
  }

  const center = combinedZ((rank) => rank.percentile, 0.35);
  const alternatives = ranked.length === 1
    ? [
        combinedZ((rank) => 1 - rank.topFrom / 100, 0.35),
        combinedZ((rank) => 1 - rank.topTo / 100, 0.35),
      ]
    : ranked.length > 1
      ? [0.2, 0.5].map((rho) => combinedZ((rank) => rank.percentile, rho))
      : [center - 0.25, center + 0.25];
  const tops = [center, ...alternatives].map((z) => (1 - normalCdf(z)) * 100);
  return {
    percentile: normalCdf(center), topFrom: Math.min(...tops), topTo: Math.max(...tops),
    rankedCount: ranked.length, gradedCount: graded.length, gpaOnly: !ranked.length,
    average: avg(ranked.flatMap(({ standing }) => standing.average === null ? [] : [standing.average])),
    grade: avg(graded.map(({ standing }) => standing.grade!)),
    weightedGpa, unweightedGpa,
    honors: weightedGpa === null ? null : weightedGpa >= 4 ? 'First Honors' :
      weightedGpa >= 3.7 ? 'Second Honors' : weightedGpa >= 3.3 ? 'Honor Roll' : null,
  };
}
