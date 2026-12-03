import type { StyleSpecification } from 'maplibre-gl';
import type { BasemapId } from '../state/app.ts';

export interface Basemap {
  id: BasemapId;
  label: string;
  style: string | StyleSpecification;
  /** Fontstack available on this style's glyph server, for our own labels. */
  font: string[];
  fontBold: string[];
  dark: boolean;
}

const OFM_GLYPHS = 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf';

const satellite: StyleSpecification = {
  version: 8,
  glyphs: OFM_GLYPHS,
  sources: {
    esri: {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 19,
      attribution:
        'Imagery &copy; <a href="https://www.esri.com/">Esri</a>, Maxar, Earthstar Geographics, and the GIS User Community',
    },
    esriLabels: {
      type: 'raster',
      tiles: ['https://server.arcgisonline.com/ArcGIS/rest/services/Reference/World_Boundaries_and_Places/MapServer/tile/{z}/{y}/{x}'],
      tileSize: 256,
      maxzoom: 19,
    },
  },
  layers: [
    { id: 'bg', type: 'background', paint: { 'background-color': '#05080c' } },
    { id: 'esri', type: 'raster', source: 'esri', paint: { 'raster-saturation': -0.15, 'raster-brightness-max': 0.85 } },
    { id: 'esri-labels', type: 'raster', source: 'esriLabels', paint: { 'raster-opacity': 0.85 } },
  ],
};

export const BASEMAPS: Basemap[] = [
  {
    id: 'dark',
    label: 'Dark',
    style: 'https://basemaps.cartocdn.com/gl/dark-matter-gl-style/style.json',
    font: ['Montserrat Medium'],
    fontBold: ['Montserrat SemiBold'],
    dark: true,
  },
  {
    id: 'light',
    label: 'Light',
    style: 'https://basemaps.cartocdn.com/gl/positron-gl-style/style.json',
    font: ['Montserrat Medium'],
    fontBold: ['Montserrat SemiBold'],
    dark: false,
  },
  {
    id: 'streets',
    label: 'Streets',
    style: 'https://tiles.openfreemap.org/styles/liberty',
    font: ['Noto Sans Regular'],
    fontBold: ['Noto Sans Bold'],
    dark: false,
  },
  { id: 'satellite', label: 'Satellite', style: satellite, font: ['Noto Sans Regular'], fontBold: ['Noto Sans Bold'], dark: true },
];

export const basemapById = (id: BasemapId) => BASEMAPS.find((b) => b.id === id) ?? BASEMAPS[0];

/** Vector tiles with building heights (OpenMapTiles schema) used for 3D extrusion on any basemap. */
export const BUILDINGS_TILEJSON = 'https://tiles.openfreemap.org/planet';
export const BUILDINGS_ATTRIBUTION = '<a href="https://openfreemap.org" target="_blank">OpenFreeMap</a> &copy; <a href="https://www.openmaptiles.org/" target="_blank">OpenMapTiles</a> Data from <a href="https://www.openstreetmap.org/copyright" target="_blank">OpenStreetMap</a>';
