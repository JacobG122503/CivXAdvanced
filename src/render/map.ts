/**
 * MapLibre with the Esri World Imagery satellite basemap (plus optional Esri place labels),
 * and a deck.gl overlay on top for everything the simulation draws.
 */
import maplibregl, { type Map as MLMap } from 'maplibre-gl';
import { MapboxOverlay } from '@deck.gl/mapbox';

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const tiles = (service: string) => [`${ESRI}/${service}/MapServer/tile/{z}/{y}/{x}`];

export function createMap(container: HTMLElement): { map: MLMap; overlay: MapboxOverlay } {
  const map = new maplibregl.Map({
    container,
    style: {
      version: 8,
      sources: {
        sat: {
          type: 'raster',
          tiles: tiles('World_Imagery'),
          tileSize: 256,
          maxzoom: 19,
          attribution:
            'Imagery © <a href="https://www.esri.com" target="_blank" rel="noreferrer">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
        },
        labels: {
          type: 'raster',
          tiles: tiles('Reference/World_Boundaries_and_Places'),
          tileSize: 256,
          maxzoom: 19,
        },
        osm: {
          type: 'geojson',
          data: { type: 'FeatureCollection', features: [] },
          attribution:
            'Map data © <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OpenStreetMap contributors</a> (ODbL) | Buildings and addresses: <a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noreferrer">Overture Maps Foundation</a>, Microsoft, Google, Esri, US DOT NAD, OpenAddresses',
        },
      },
      layers: [
        { id: 'bg', type: 'background', paint: { 'background-color': '#03060c' } },
        { id: 'sat', type: 'raster', source: 'sat', paint: { 'raster-brightness-max': 0.82, 'raster-saturation': -0.2, 'raster-fade-duration': 150 } },
        { id: 'labels', type: 'raster', source: 'labels', paint: { 'raster-opacity': 0.85 } },
      ],
    },
    // No default place: the whole Earth until you choose where to begin.
    center: [10, 25],
    zoom: 1.6,
    maxZoom: 20,
    maxPitch: 70,
    attributionControl: { compact: false },
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');
  // The OSM attribution must show even though the data is drawn by deck.gl, so it rides on a dummy layer.
  map.on('load', () => {
    map.addLayer({ id: 'osm-attr', type: 'circle', source: 'osm', paint: { 'circle-radius': 0 } });
  });

  const overlay = new MapboxOverlay({ interleaved: false, layers: [] });
  map.addControl(overlay as unknown as maplibregl.IControl);
  return { map, overlay };
}

export function setLabels(map: MLMap, on: boolean) {
  if (map.getLayer('labels')) map.setLayoutProperty('labels', 'visibility', on ? 'visible' : 'none');
}
