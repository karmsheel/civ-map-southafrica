/**
 * Shared contracts for the Park Rynie Civilization-style map.
 *
 * Everything the renderer, the UI and the data adapters need is declared here so
 * the three layers can be worked on independently. Do not rename or reshuffle
 * these types without telling the rest of the team — they are the API.
 */

export interface LatLon {
  lat: number;
  lon: number;
}

/** Real-world (geographic) rectangle. */
export interface GeoBounds {
  minLat: number;
  minLon: number;
  maxLat: number;
  maxLon: number;
}

/* ------------------------------------------------------------------ *
 * Civilization-style tile model
 *
 * A tile is Civ-flavoured: a base terrain, an optional natural feature,
 * an improvement and optional routes/resources. Park Rynie's real OSM
 * data is mapped onto this vocabulary so that each tile reads like a
 * Civilization tile while remaining a truthful slice of the town.
 * ------------------------------------------------------------------ */

export type BaseTerrainId =
  | 'ocean'
  | 'coast'
  | 'lake'
  | 'grassland'
  | 'plains'
  | 'hills'
  | 'mountain';

export type FeatureId = 'forest' | 'jungle' | 'marsh' | 'floodplain' | 'beach';

export type ImprovementId =
  | 'none'
  | 'farm'
  | 'plantation'
  | 'mine'
  | 'quarry'
  | 'town'
  | 'suburb'
  | 'golf'
  | 'camp'
  | 'fishing';

export type RouteId = 'road' | 'motorway' | 'rail';

export type ResourceId =
  | 'fish'
  | 'shellfish'
  | 'sugar'
  | 'banana'
  | 'timber'
  | 'cattle'
  | 'stone'
  | 'clay'
  | 'crab';

export interface Yields {
  food: number;
  production: number;
  gold: number;
}

/** One hex of the map. The atom of the whole application. */
export interface TileData {
  /** Stable id: `${col},${row}`. */
  key: string;
  col: number;
  row: number;
  /** Hex centre in the local metric projection (metres, +x east, +y south). */
  x: number;
  y: number;
  /** Hex centre in geographic coordinates. */
  lat: number;
  lon: number;
  base: BaseTerrainId;
  feature?: FeatureId;
  improvement: ImprovementId;
  routes: RouteId[];
  resource?: ResourceId;
  /** Metres above sea level, when an elevation source was available. */
  elevationM?: number;
  /** True when a river/stream runs through the tile (Civ: river tile). */
  river?: boolean;
  /** True for any water tile (ocean, coast, lake). */
  water: boolean;
  /** OSM source features that contributed to this tile. */
  sources: TileSourceRef[];
  /** Human-readable place names found inside the tile (shops, streets, POIs). */
  labels: string[];
  /** How the tile got its classification. */
  origin: 'osm' | 'derived' | 'fallback';
}

export interface TileSourceRef {
  /** OSM element type. */
  type: 'node' | 'way' | 'relation';
  id: number;
  tags: Record<string, string>;
}

export interface CityInfo {
  name: string;
  lat: number;
  lon: number;
  /** Civ-style size: derived from mapped built-up area, not a real census. */
  population: number;
  /** Tiles belonging to the city's worked area. */
  tileKeys: string[];
  kind: 'town' | 'suburb';
  tagline: string;
}

export interface WorldMeta {
  generatedAt: string;
  /** Timestamp reported by the OSM extract, when known. */
  osmTimestamp?: string;
  elevationSource?: string;
  counts: Record<string, number>;
  notes?: string[];
}

export interface WorldModel {
  name: string;
  region: string;
  country: string;
  center: LatLon;
  bounds: GeoBounds;
  /** Hex circumradius (centre → vertex) in metres. */
  hexRadiusM: number;
  cols: number;
  rows: number;
  tiles: TileData[];
  byKey: Map<string, TileData>;
  cities: CityInfo[];
  meta: WorldMeta;
}

/* ------------------------------------------------------------------ *
 * Terrain / rules definitions
 * ------------------------------------------------------------------ */

export interface TerrainDef {
  id: BaseTerrainId;
  /** Civ-ish name shown in the UI. */
  name: string;
  /** Short real-world description for the tile inspector. */
  description: string;
  /** Base fill colour of the hex. */
  color: string;
  /** Slightly darker edge colour, used for the hex bevel. */
  edge: string;
  /** Base yields, before features / improvements / routes. */
  yields: Yields;
  /** Movement cost in Civ, flavour only. */
  moveCost: number;
}

export interface FeatureDef {
  id: FeatureId;
  name: string;
  description: string;
  /** Yield modifiers applied on top of the base terrain. */
  yields: Partial<Yields>;
  /** Adds this terrain's improvement-ish bonus (e.g. forest +1 production). */
}

export interface ImprovementDef {
  id: ImprovementId;
  name: string;
  description: string;
  yields: Partial<Yields>;
}

export interface RouteDef {
  id: RouteId;
  name: string;
  yields: Partial<Yields>;
}

export interface ResourceDef {
  id: ResourceId;
  name: string;
  kind: 'bonus' | 'luxury' | 'strategic';
  description: string;
  /** Yield bonus when worked (flavour). */
  yields: Partial<Yields>;
}

/** A fully resolved tile, ready for the inspector. */
export interface TileView {
  tile: TileData;
  terrain: TerrainDef;
  feature?: FeatureDef;
  improvement: ImprovementDef;
  resource?: ResourceDef;
  routes: RouteDef[];
  yields: Yields;
  /** Ordered list explaining where each point of yield comes from. */
  breakdown: YieldBreakdown[];
  /** Civ-style name, e.g. "Grassland · Forest · Farm". */
  title: string;
}

export interface YieldBreakdown {
  label: string;
  yields: Yields;
}

/* ------------------------------------------------------------------ *
 * Rendering / camera
 * ------------------------------------------------------------------ */

export interface CameraInfo {
  /** 1 = fit the whole map. */
  zoom: number;
  /** Camera centre in local metre coordinates. */
  centerX: number;
  centerY: number;
}

export interface LayerState {
  terrain: boolean;
  grid: boolean;
  yields: boolean;
  routes: boolean;
  labels: boolean;
  resources: boolean;
  cityBorders: boolean;
  minimap: boolean;
}

export type LayerId = keyof LayerState;

export interface RendererOptions {
  canvas: HTMLCanvasElement;
  world: WorldModel;
  layers: LayerState;
  onHover?: (tile: TileData | null) => void;
  onSelect?: (tile: TileData | null) => void;
  onCameraChange?: (camera: CameraInfo) => void;
}

export interface MinimapOptions {
  canvas: HTMLCanvasElement;
  world: WorldModel;
  onFocus?: (tile: TileData) => void;
}

/* ------------------------------------------------------------------ *
 * Live data sources
 *
 * The whole point of this app is that new real-world feeds can be
 * plugged in later. Every source implements this shape; the sources
 * panel renders whatever is registered, so adding one is a one-file job.
 * ------------------------------------------------------------------ */

export type SourceStatus = 'live' | 'sample' | 'loading' | 'cached' | 'error' | 'planned';

export interface SourceContext {
  center: LatLon;
  selected?: TileData | null;
  world: WorldModel;
  settings: Settings;
}

export interface SourceResult<T> {
  data: T;
  attribution: string;
  fetchedAt: string;
  /** Optional human-readable caveat shown in the panel. */
  note?: string;
}

export interface DataSourceAdapter<T = unknown> {
  id: string;
  name: string;
  /** One line describing what the source adds. */
  description: string;
  kind: 'live' | 'sample' | 'link';
  /** Attribution / licence text required by the upstream provider. */
  attribution: string;
  /** Set when the source needs an API key entered in settings. */
  requiresKey?: string;
  fetch(ctx: SourceContext): Promise<SourceResult<T>>;
}

export interface SourceSnapshot {
  id: string;
  status: SourceStatus;
  attribution: string;
  fetchedAt?: string;
  note?: string;
  error?: string;
  /** Renderer-agnostic rows the panel can display. */
  rows?: Array<{ label: string; value: string; hint?: string }>;
  /** Optional external link (e.g. Street View). */
  href?: string;
}

/* ------------------------------------------------------------------ *
 * App state / store
 * ------------------------------------------------------------------ */

export interface Settings {
  /** Optional API keys for future Google sources. */
  googleMapsApiKey?: string;
  /** Units for weather. */
  units: 'metric' | 'imperial';
  /** Show the Civ-style yields layer by default. */
  sound?: boolean;
}

export interface AppState {
  world: WorldModel;
  selected: TileView | null;
  hovered: TileView | null;
  layers: LayerState;
  camera: CameraInfo;
  sources: Record<string, SourceSnapshot>;
  settings: Settings;
}

export type Listener = (state: AppState) => void;

/* ------------------------------------------------------------------ *
 * UI component contracts
 *
 * Each UI factory returns an element that the app shell mounts, plus the
 * handful of methods the shell calls. Keep these signatures stable.
 * ------------------------------------------------------------------ */

export interface UIComponent {
  el: HTMLElement;
  destroy?(): void;
}

export interface TopBarOptions {
  world: WorldModel;
  onTogglePanel?: (panel: 'left' | 'right') => void;
  onRecenter?: () => void;
  onOpenSettings?: () => void;
  onOpenSources?: () => void;
}
export interface TopBarComponent extends UIComponent {
  update(state: AppState): void;
}

export interface LeftSidebarOptions {
  world: WorldModel;
  layers: LayerState;
  onLayersChange(layers: LayerState): void;
  onSelectCity?(city: CityInfo): void;
}
export interface LeftSidebarComponent extends UIComponent {
  update(state: AppState): void;
}

export interface RightSidebarOptions {
  world: WorldModel;
  onClose(): void;
  onFocusTile(tile: TileData): void;
  onOpenSource(id: string): void;
  onOpenSettings(): void;
}
export interface RightSidebarComponent extends UIComponent {
  update(state: AppState): void;
}

export interface StatusBarOptions {
  world: WorldModel;
}
export interface StatusBarComponent extends UIComponent {
  update(state: AppState): void;
}

export interface SourcesPanelOptions {
  world: WorldModel;
  adapters: DataSourceAdapter[];
  snapshots: Record<string, SourceSnapshot>;
  onRefresh(): void;
  onOpenSettings(): void;
}
export interface SourcesPanelComponent extends UIComponent {
  update(state: AppState): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
}

export interface SettingsOptions {
  settings: Settings;
  onChange(settings: Settings): void;
  onResetLayers(): void;
}
export interface SettingsComponent extends UIComponent {
  update?(state: AppState): void;
  open(): void;
  close(): void;
  isOpen(): boolean;
}

export interface MinimapComponent {
  el: HTMLCanvasElement;
  update(state: AppState): void;
  destroy(): void;
}
