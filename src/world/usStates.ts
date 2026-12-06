/**
 * US state outlines (src/data/us-states.json: us-atlas's states-10m TopoJSON, drawn from the US
 * Census Bureau's cartographic boundaries), for telling which state a town is in.
 */
import { feature } from 'topojson-client';
import type { Topology, GeometryCollection } from 'topojson-specification';

export function usStates(topo: unknown): { name: string; polygons: number[][][][] }[] {
  const t = topo as Topology<{ states: GeometryCollection<{ name: string }> }>;
  const fc = feature(t, t.objects.states);
  return fc.features.map((f) => {
    const g = f.geometry;
    const polygons = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
    return { name: f.properties?.name ?? '', polygons: polygons as number[][][][] };
  });
}
