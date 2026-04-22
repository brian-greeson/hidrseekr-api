import * as turf from "@turf/turf";
import type { Feature, Geometry, Polygon, MultiPolygon } from "geojson";
import type { Coordinate, GeoJSONGeometry, LockedHidingCircle, RegionSnapshot } from "./types.js";

type PolygonalFeature = Feature<Polygon | MultiPolygon>;

export const toPosition = (coordinate: Coordinate): [number, number] => [
  coordinate.longitude,
  coordinate.latitude,
];

export function distanceMeters(a: Coordinate, b: Coordinate): number {
  return turf.distance(turf.point(toPosition(a)), turf.point(toPosition(b)), { units: "meters" });
}

export function circleGeometry(center: Coordinate, radiusMeters: number, steps = 96): GeoJSONGeometry {
  const feature = turf.circle(toPosition(center), radiusMeters, {
    units: "meters",
    steps,
  }) as PolygonalFeature;
  return normalizePolygonalGeometry(feature.geometry);
}

export function coordinateInGeometry(coordinate: Coordinate, geometry: GeoJSONGeometry): boolean {
  return turf.booleanPointInPolygon(turf.point(toPosition(coordinate)), toFeature(geometry));
}

export function coordinateInCircle(coordinate: Coordinate, circle: LockedHidingCircle): boolean {
  return distanceMeters(coordinate, circle.center) <= circle.radius_m;
}

export function coordinateInAllCircles(coordinate: Coordinate, circles: LockedHidingCircle[]): boolean {
  return circles.every((circle) => coordinateInCircle(coordinate, circle));
}

export function shrinkRadiusFromNearestDistance(nearestSeekerDistanceM: number): number {
  if (!Number.isFinite(nearestSeekerDistanceM) || nearestSeekerDistanceM >= 5000) {
    return 5000;
  }
  if (nearestSeekerDistanceM >= 1000) {
    return 1000 + ((nearestSeekerDistanceM - 1000) / 4000) * 4000;
  }
  if (nearestSeekerDistanceM >= 100) {
    return 3 + ((nearestSeekerDistanceM - 100) / 900) * 997;
  }
  return 3;
}

export function emptyRegionSnapshot(now: string, start: Coordinate, maxRadiusM: number): RegionSnapshot {
  const playArea = circleGeometry(start, maxRadiusM);
  return {
    updated_at: now,
    version: 1,
    play_area: playArea,
    excluded_regions: [],
    remaining_regions: [playArea],
  };
}

export function halfPlaneGeometries(playArea: GeoJSONGeometry, orientation: "east-west" | "north-south"): {
  yes: GeoJSONGeometry;
  no: GeoJSONGeometry;
} {
  const [minX, minY, maxX, maxY] = turf.bbox(toFeature(playArea));
  const midX = (minX + maxX) / 2;
  const midY = (minY + maxY) / 2;

  if (orientation === "east-west") {
    return {
      yes: normalizePolygonalGeometry(turf.bboxPolygon([minX, minY, midX, maxY]).geometry),
      no: normalizePolygonalGeometry(turf.bboxPolygon([midX, minY, maxX, maxY]).geometry),
    };
  }

  return {
    yes: normalizePolygonalGeometry(turf.bboxPolygon([minX, midY, maxX, maxY]).geometry),
    no: normalizePolygonalGeometry(turf.bboxPolygon([minX, minY, maxX, midY]).geometry),
  };
}

export function circleSplitGeometries(playArea: GeoJSONGeometry, center: Coordinate, radiusM: number): {
  yes: GeoJSONGeometry;
  no: GeoJSONGeometry;
} {
  const circle = circleGeometry(center, radiusM);
  return {
    yes: circle,
    no: differenceGeometry(playArea, circle) ?? playArea,
  };
}

export function applyAnswerRegion(
  snapshot: RegionSnapshot,
  selectedRegion: GeoJSONGeometry,
  now: string,
): RegionSnapshot {
  const nextRemaining = snapshot.remaining_regions
    .map((region) => intersectGeometry(region, selectedRegion))
    .filter((region): region is GeoJSONGeometry => Boolean(region));

  const newlyExcluded = snapshot.remaining_regions
    .map((region) => differenceGeometry(region, selectedRegion))
    .filter((region): region is GeoJSONGeometry => Boolean(region));

  return {
    updated_at: now,
    version: snapshot.version + 1,
    play_area: snapshot.play_area,
    excluded_regions: [...snapshot.excluded_regions, ...newlyExcluded],
    remaining_regions: nextRemaining.length > 0 ? nextRemaining : [],
  };
}

export function intersectGeometry(a: GeoJSONGeometry, b: GeoJSONGeometry): GeoJSONGeometry | null {
  const result = turf.intersect(turf.featureCollection([toFeature(a), toFeature(b)]));
  return result ? normalizePolygonalGeometry(result.geometry) : null;
}

export function differenceGeometry(a: GeoJSONGeometry, b: GeoJSONGeometry): GeoJSONGeometry | null {
  const result = turf.difference(turf.featureCollection([toFeature(a), toFeature(b)]));
  return result ? normalizePolygonalGeometry(result.geometry) : null;
}

export function toFeature(geometry: GeoJSONGeometry): PolygonalFeature {
  return turf.feature(geometry as Geometry) as PolygonalFeature;
}

function normalizePolygonalGeometry(geometry: Geometry): GeoJSONGeometry {
  if (geometry.type !== "Polygon" && geometry.type !== "MultiPolygon") {
    throw new Error(`Expected polygonal geometry, received ${geometry.type}.`);
  }

  return {
    type: geometry.type,
    coordinates: geometry.coordinates as unknown[],
  };
}
