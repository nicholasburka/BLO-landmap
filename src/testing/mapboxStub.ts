/**
 * A `mapbox-gl` stand-in for jsdom (P6-10).
 *
 * The real library needs a WebGL canvas, so until now nothing that touched it
 * could be tested at all: `App.spec.ts` stubs `Map.vue` wholesale and two
 * other specs read the router's source as text rather than importing it,
 * because importing it reaches mapbox-gl. The map core was the one part of the
 * app with no test seam — which is exactly what made the canvas extraction
 * risky.
 *
 * This is that seam. It records what a component asked the map to do —
 * sources, layers, paint and layout properties, filters, the viewport — so a
 * test can assert on the map's state instead of on mapbox-gl's internals.
 *
 * Use it as the module mock:
 *
 *   vi.mock('mapbox-gl', () => mapboxStubModule())
 *   const map = lastStubMap()            // what the component constructed
 *   await map.fire('load')               // run its load handler
 *   expect(map.layers.get('county-choropleth')?.visibility).toBe('visible')
 */

export interface StubLayer {
  id: string
  type: string
  source?: string
  visibility: string
  paint: Record<string, unknown>
  filter?: unknown
}

type Handler = (event: any) => void

/** A `mapboxgl.Map` with its state readable. */
export class StubMap {
  static instances: StubMap[] = []

  options: Record<string, any>
  sources = new Map<string, any>()
  layers = new Map<string, StubLayer>()
  /**
   * Every control added, with the corner it was added to (DP-A9.5).
   *
   * The position used to be thrown away, so "the zoom controls are in the
   * bottom-right, where the county rail is" was not a thing a test could
   * state — and the rail sat on top of them in the browser for weeks.
   */
  controls: { control: unknown; position: string }[] = []
  center: { lng: number; lat: number }
  zoom: number
  bounds: [number, number, number, number] | null = null
  /** Every `fitBounds` call, newest last — how a test checks the framing. */
  fits: { bounds: any; options: any }[] = []
  eases: { center: [number, number]; zoom: number }[] = []
  /** Every `jumpTo` call — how a test checks a saved viewport was honoured. */
  jumps: { center: [number, number]; zoom: number }[] = []
  removed = false
  styleLoaded = true
  /** Real Mapbox: `isStyleLoaded()` reads false while any source is still
   *  loading (from `addSource` until a later render), while `addLayer`,
   *  `setPaintProperty` and `setLayoutProperty` already work — they check
   *  only that the style JSON loaded. A test sets this to model the gap;
   *  nothing clears it, which is the point: a paint that waits for it never
   *  happens. */
  settling = false
  /** Features `queryRenderedFeatures` should answer with, per layer id. */
  rendered = new Map<string, any[]>()

  private handlers = new Map<string, Handler[]>()
  private layerHandlers = new Map<string, Handler[]>()
  private canvas = { style: { cursor: '' } } as unknown as HTMLCanvasElement
  /** The container mapbox-gl would own, with the control corners it creates
   *  inside it — so a test can read where a control actually sits. */
  private container: HTMLElement | null = null

  constructor(options: Record<string, any> = {}) {
    this.options = options
    const center = options.center ?? [-98, 39]
    this.center = { lng: center[0], lat: center[1] }
    this.zoom = options.zoom ?? 4
    StubMap.instances.push(this)
  }

  // --- events ------------------------------------------------------------
  on(event: string, layerOrHandler: string | Handler, maybeHandler?: Handler): this {
    if (typeof layerOrHandler === 'string' && maybeHandler) {
      const key = `${event}:${layerOrHandler}`
      this.layerHandlers.set(key, [...(this.layerHandlers.get(key) ?? []), maybeHandler])
    } else if (typeof layerOrHandler === 'function') {
      this.handlers.set(event, [...(this.handlers.get(event) ?? []), layerOrHandler])
    }
    return this
  }

  once(event: string, handler: Handler): this {
    return this.on(event, handler)
  }

  /**
   * Real mapbox-gl takes a listener OFF by reference — `off(type, layerId,
   * listener)` removes only that function, and a different closure with the
   * same body stays attached. The stub used to return quietly, so a canvas
   * that "detached" its handlers kept answering every click and no test
   * could tell (2026-12-08: the shared state fill's popup, which is attached
   * while a shaded state layer is on and must be gone when none is).
   */
  off(event: string, layerOrHandler: string | Handler, maybeHandler?: Handler): this {
    if (typeof layerOrHandler === 'string' && maybeHandler) {
      const key = `${event}:${layerOrHandler}`
      const kept = (this.layerHandlers.get(key) ?? []).filter(h => h !== maybeHandler)
      if (kept.length) this.layerHandlers.set(key, kept)
      else this.layerHandlers.delete(key)
    } else if (typeof layerOrHandler === 'function') {
      const kept = (this.handlers.get(event) ?? []).filter(h => h !== layerOrHandler)
      if (kept.length) this.handlers.set(event, kept)
      else this.handlers.delete(event)
    }
    return this
  }

  /** Fire a map-level event and wait for its handlers (they are async). */
  async fire(event: string, payload: any = {}): Promise<void> {
    for (const handler of this.handlers.get(event) ?? []) await handler(payload)
  }

  /** Fire a layer-scoped event (`click`, `mousemove`, …). */
  async fireLayer(event: string, layerId: string, payload: any = {}): Promise<void> {
    for (const handler of this.layerHandlers.get(`${event}:${layerId}`) ?? []) await handler(payload)
  }

  /** Layer-scoped handlers this map holds, for asserting they were attached. */
  layerEvents(): string[] {
    return [...this.layerHandlers.keys()]
  }

  // --- style -------------------------------------------------------------
  isStyleLoaded(): boolean {
    return this.styleLoaded && !this.settling
  }

  getSource(id: string): any {
    return this.sources.get(id)
  }

  /**
   * Real mapbox-gl hands back a SOURCE OBJECT, and a GeoJSON one carries
   * `setData` — which is how a clustered layer is narrowed to one county
   * (RU-3): re-setting the data is what makes the clusters recount, where a
   * layer `filter` could not. The stub used to store the bare spec, so a
   * caller that narrowed a layer narrowed nothing and no test could tell.
   */
  addSource(id: string, source: any): void {
    const entry: Record<string, any> = { ...source }
    entry.setData = (data: unknown) => {
      entry.data = data
    }
    this.sources.set(id, entry)
  }

  removeSource(id: string): void {
    this.sources.delete(id)
  }

  getLayer(id: string): StubLayer | undefined {
    return this.layers.get(id)
  }

  /**
   * `beforeId` is honoured, because a caller that passes one is making a
   * claim about the DRAW ORDER and a stub that ignored it would let that
   * claim ship untested — the shaded state fill goes under the county fill
   * (Nick, 2026-12-08), and "under" is the whole of what the argument buys.
   *
   * `layers` is a Map, so insertion order IS the draw order (see `moveLayer`)
   * and inserting means rebuilding it with the new entry in that position.
   * An unknown `beforeId` appends, which is what real Mapbox does not do — it
   * throws — but a stub that threw here would fail a canvas whose style had
   * reloaded under it, which is not the thing being tested.
   */
  addLayer(layer: any, beforeId?: string): void {
    const entry: StubLayer = {
      id: layer.id,
      type: layer.type,
      source: layer.source,
      visibility: layer.layout?.visibility ?? 'visible',
      paint: { ...(layer.paint ?? {}) },
      filter: layer.filter,
    }
    if (beforeId && this.layers.has(beforeId) && !this.layers.has(layer.id)) {
      const existing = [...this.layers.entries()]
      this.layers.clear()
      for (const [id, kept] of existing) {
        if (id === beforeId) this.layers.set(entry.id, entry)
        this.layers.set(id, kept)
      }
      return
    }
    this.layers.set(entry.id, entry)
  }

  removeLayer(id: string): void {
    this.layers.delete(id)
  }

  /** P7-9: Mapbox moves a layer to the top of the stack when given no
   *  `beforeId`. `layers` is a Map, so delete-then-set reproduces that —
   *  insertion order IS the draw order, and `[...map.layers.keys()]` is
   *  therefore the stack a test can assert. */
  moveLayer(id: string): void {
    const layer = this.layers.get(id)
    if (!layer) return
    this.layers.delete(id)
    this.layers.set(id, layer)
  }

  setPaintProperty(id: string, name: string, value: unknown): void {
    const layer = this.layers.get(id)
    if (layer) layer.paint[name] = value
  }

  /**
   * P9-1b: real Mapbox THROWS here — "Style is not done loading" before the
   * style settles, and "The layer '<id>' does not exist in the map's style"
   * for an unknown id. The stub used to return quietly, so a caller that
   * repainted too early passed every test and threw in the browser. A stub
   * that cannot fail the way the real thing fails lets the bug ship.
   */
  setLayoutProperty(id: string, name: string, value: unknown): void {
    if (!this.styleLoaded) throw new Error('Style is not done loading')
    const layer = this.layers.get(id)
    if (!layer) throw new Error(`The layer '${id}' does not exist in the map's style.`)
    if (name === 'visibility') layer.visibility = String(value)
  }

  getLayoutProperty(id: string, name: string): unknown {
    return name === 'visibility' ? this.layers.get(id)?.visibility : undefined
  }

  getStyle(): { layers: object[] } {
    return { layers: [...this.layers.values()] }
  }

  images = new Set<string>()

  hasImage(id: string): boolean {
    return this.images.has(id)
  }

  addImage(id: string): void {
    this.images.add(id)
  }

  setFilter(id: string, filter: unknown): void {
    const layer = this.layers.get(id)
    if (layer) layer.filter = filter
  }

  /** P7-3: feature state, which is how a hovered line widens. Keyed
   *  `<source>:<id>` so a test can read what the canvas highlighted. */
  featureState = new Map<string, Record<string, unknown>>()

  /** Real Mapbox THROWS for a source that is not on the style — "The source
   *  '<id>' does not exist in the map's style." A hover highlight pointed at
   *  the wrong source is otherwise silent: nothing lights up and nothing
   *  complains, which is the bug the shared state fill could have shipped
   *  (its features live in `state-shapes`, not in a per-layer source). */
  setFeatureState(target: { source: string; id: number | string }, state: Record<string, unknown>): void {
    this.requireSource(target.source)
    const key = `${target.source}:${target.id}`
    this.featureState.set(key, { ...(this.featureState.get(key) ?? {}), ...state })
  }

  removeFeatureState(target: { source: string; id: number | string }, key?: string): void {
    this.requireSource(target.source)
    const id = `${target.source}:${target.id}`
    if (!key) {
      this.featureState.delete(id)
      return
    }
    const held = this.featureState.get(id)
    if (held) delete held[key]
  }

  private requireSource(id: string): void {
    if (!this.sources.has(id)) throw new Error(`The source '${id}' does not exist in the map's style.`)
  }

  // --- viewport ----------------------------------------------------------
  fitBounds(bounds: any, options: any = {}): void {
    this.fits.push({ bounds, options })
    const box: [number, number, number, number] = Array.isArray(bounds)
      ? [bounds[0][0], bounds[0][1], bounds[1][0], bounds[1][1]]
      : [bounds.west, bounds.south, bounds.east, bounds.north]
    this.bounds = box
    this.center = { lng: (box[0] + box[2]) / 2, lat: (box[1] + box[3]) / 2 }
    this.zoom = options.maxZoom ?? this.zoom
  }

  easeTo(options: any): void {
    if (options.center) this.center = { lng: options.center[0], lat: options.center[1] }
    if (options.zoom != null) this.zoom = options.zoom
    this.eases.push({ center: options.center, zoom: options.zoom })
  }

  jumpTo(options: any): void {
    if (options.center) this.center = { lng: options.center[0], lat: options.center[1] }
    if (options.zoom != null) this.zoom = options.zoom
    this.jumps.push({ center: options.center, zoom: options.zoom })
  }

  getZoom(): number {
    return this.zoom
  }

  /**
   * MW-5: real mapbox-gl's `LngLat` carries `toArray()` (`[lng, lat]`), which
   * is what `MapCanvas` reads the viewport through — the stub's plain
   * `{lng, lat}` had no such method until a component tried to call it.
   */
  getCenter(): { lng: number; lat: number; toArray: () => [number, number] } {
    const { lng, lat } = this.center
    return { lng, lat, toArray: () => [lng, lat] }
  }

  getBounds(): any {
    const box = this.bounds ?? [-125, 24, -66, 50]
    return {
      getWest: () => box[0],
      getSouth: () => box[1],
      getEast: () => box[2],
      getNorth: () => box[3],
    }
  }

  /**
   * How many times the host told the map its box had changed (MW-1).
   *
   * mapbox-gl reads the container's size once per `resize()` and keeps the
   * drawing buffer until it is told again, so a pane that changes shape
   * without calling this renders at its old size — which is a real defect and
   * therefore worth counting.
   */
  resizes = 0

  resize(): this {
    this.resizes++
    return this
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas
  }

  /**
   * Real mapbox-gl owns its container and creates one `.mapboxgl-ctrl-<v>-<h>`
   * child per corner a control is added to. `MapCanvas` reaches for that
   * corner to inset the zoom buttons (DP-A9.5), so the stub has to have one:
   * without it the inset was unobservable and a test could not fail the way
   * the browser did.
   */
  getContainer(): HTMLElement {
    if (this.container) return this.container
    const given = this.options.container
    this.container =
      given && typeof given === 'object' && 'querySelector' in given
        ? (given as HTMLElement)
        : document.createElement('div')
    return this.container
  }

  /** The corner element for a control position, created on demand exactly as
   *  mapbox-gl's own `_controlPositions` are. */
  controlCorner(position: string): HTMLElement {
    const container = this.getContainer()
    const [vertical, horizontal] = position.split('-')
    const className = `mapboxgl-ctrl-${vertical}${horizontal ? `-${horizontal}` : ''}`
    const existing = container.querySelector<HTMLElement>(`.${className}`)
    if (existing) return existing
    const corner = document.createElement('div')
    corner.className = className
    container.appendChild(corner)
    return corner
  }

  queryRenderedFeatures(_point: unknown, options: any = {}): any[] {
    const ids: string[] = options.layers ?? [...this.rendered.keys()]
    return ids.flatMap(id => this.rendered.get(id) ?? [])
  }

  addControl(control: unknown, position = 'top-right'): this {
    this.controls.push({ control, position })
    // Creating the corner is what mapbox-gl does, and what makes the inset
    // in `MapCanvas.applyControlInset` observable (DP-A9.5).
    this.controlCorner(position)
    return this
  }

  remove(): void {
    this.removed = true
  }
}

/** A `mapboxgl.Popup`: what it was told to show, and whether it is up. */
export class StubPopup {
  static instances: StubPopup[] = []
  lngLat: [number, number] | null = null
  html = ''
  dom: HTMLElement | null = null
  open = false

  constructor(public options: Record<string, unknown> = {}) {
    StubPopup.instances.push(this)
  }

  setLngLat(lngLat: [number, number]): this {
    this.lngLat = lngLat
    return this
  }

  setHTML(html: string): this {
    this.html = html
    return this
  }

  setDOMContent(el: HTMLElement): this {
    this.dom = el
    return this
  }

  addTo(): this {
    this.open = true
    return this
  }

  remove(): this {
    this.open = false
    return this
  }
}

class StubMarker {
  setLngLat(): this { return this }
  addTo(): this { return this }
  remove(): this { return this }
  getElement(): HTMLElement { return document.createElement('div') }
}

/** The real bounds union — `zoomToGeoId` and `fitToGeoIds` depend on it. */
class StubLngLatBounds {
  west = Infinity
  south = Infinity
  east = -Infinity
  north = -Infinity

  extend(coord: [number, number]): this {
    this.west = Math.min(this.west, coord[0])
    this.east = Math.max(this.east, coord[0])
    this.south = Math.min(this.south, coord[1])
    this.north = Math.max(this.north, coord[1])
    return this
  }
}

/** The module mock: `vi.mock('mapbox-gl', () => mapboxStubModule())`. */
export function mapboxStubModule() {
  const mapboxgl = {
    accessToken: '',
    Map: StubMap,
    Popup: StubPopup,
    Marker: StubMarker,
    NavigationControl: class {},
    LngLatBounds: StubLngLatBounds,
  }
  return { default: mapboxgl, ...mapboxgl }
}

/** The map the component under test just built. */
export function lastStubMap(): StubMap {
  const map = StubMap.instances[StubMap.instances.length - 1]
  if (!map) throw new Error('no map was constructed')
  return map
}

/** Forget every recorded map and popup — call in `beforeEach`. */
export function resetMapboxStub(): void {
  StubMap.instances = []
  StubPopup.instances = []
}
