/**
 * MapLibre with the Esri World Imagery satellite basemap (plus optional Esri place labels),
 * and a deck.gl overlay on top for everything the simulation draws. A world built from scratch
 * shows the bare land instead: elevation shaded and coloured (sea, lowland greens, upland browns,
 * snow on the peaks), with nothing anyone made.
 */
import maplibregl, { type Map as MLMap } from 'maplibre-gl';
import { MapboxOverlay } from '@deck.gl/mapbox';

const ESRI = 'https://server.arcgisonline.com/ArcGIS/rest/services';
const TERRARIUM = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const DEM_ATTR =
  'Terrain: <a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md" target="_blank" rel="noreferrer">Mapzen Terrain Tiles</a> (SRTM, ETOPO1, GMTED and others) on AWS';
const dem = () => ({ type: 'raster-dem' as const, tiles: [TERRARIUM], tileSize: 256, maxzoom: 15, encoding: 'terrarium' as const, attribution: DEM_ATTR });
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
        dem: dem(),
        dem2: dem(),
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
        {
          id: 'relief',
          type: 'color-relief',
          source: 'dem',
          layout: { visibility: 'none' },
          paint: {
            'color-relief-color': [
              'interpolate', ['linear'], ['elevation'],
              -11000, '#0a1e33', -3000, '#123150', -200, '#1d4a6c', -30, '#2a6283', -6.5, '#3a7393',
              -6, '#7c9a5c', 0, '#7f9d5e', 100, '#86a262', 300, '#8fa666', 600, '#99a96a', 1000, '#a3ab70', 1500, '#a9a774',
              2200, '#8f9466', 2800, '#8b8370', 3300, '#a39d93', 3900, '#d9d7d2', 4600, '#f6f6f4', 7000, '#ffffff',
            ],
          },
        } as never,
        {
          id: 'hills',
          type: 'hillshade',
          source: 'dem2',
          layout: { visibility: 'none' },
          paint: { 'hillshade-exaggeration': 0.55, 'hillshade-shadow-color': '#2b2a26', 'hillshade-highlight-color': '#fffdf0', 'hillshade-accent-color': '#3a3a30' },
        },
      ],
    },
    // No default place: the whole Earth until you choose where to begin.
    center: [10, 25],
    zoom: 1.6,
    maxZoom: 20,
    maxPitch: 70,
    attributionControl: false,
  });
  map.addControl(new maplibregl.NavigationControl({ visualizePitch: true }), 'bottom-right');
  map.addControl(new maplibregl.ScaleControl({ unit: 'metric' }), 'bottom-right');

  const overlay = new MapboxOverlay({ interleaved: false, layers: [] });
  map.addControl(overlay as unknown as maplibregl.IControl);
  return { map, overlay };
}

/** Satellite imagery of the real world, or the bare land for a world built from scratch. */
export function setBasemap(map: MLMap, scratch: boolean) {
  const vis = (id: string, on: boolean) => map.getLayer(id) && map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  vis('sat', !scratch);
  vis('relief', scratch);
  vis('hills', scratch);
  if (scratch) vis('labels', false);
}

export function setLabels(map: MLMap, on: boolean) {
  if (map.getLayer('labels')) map.setLayoutProperty('labels', 'visibility', on ? 'visible' : 'none');
}
