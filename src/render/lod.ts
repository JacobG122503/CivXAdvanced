/** Render level of detail by zoom. (Simulation LOD is the ACTIVE/AGGREGATE region split.) */
export interface Lod {
  buildings: boolean;
  outlines: boolean;
  roads: boolean;
  agents: boolean;
  agentRadius: number;
  markers: boolean;
  markerLabels: boolean;
}

export function lodFor(zoom: number): Lod {
  return {
    buildings: zoom >= 12.5,
    outlines: zoom >= 16,
    roads: zoom >= 12.5,
    agents: zoom >= 8,
    agentRadius: zoom < 10 ? 1.2 : zoom < 13 ? 1.6 : zoom < 15 ? 2.4 : zoom < 17 ? 3.4 : 4.6,
    markers: zoom < 12.5,
    markerLabels: zoom >= 5 && zoom < 12.5,
  };
}
