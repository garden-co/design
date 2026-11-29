import {useEffect, useMemo, useRef, useState, type ReactNode} from 'react';
import {Button} from '@astryxdesign/core/Button';
import {Heading} from '@astryxdesign/core/Heading';
import {Text} from '@astryxdesign/core/Text';
import {unzip, zip} from '../zip';
import {
  drawStipple,
  drawStipplePlates,
  gridAnglesPattern,
  gridPattern,
  heroPattern,
  imageDensities,
  imagePattern,
  inkColor,
  jazzInks,
  resolveInk,
  StippleCanvas,
  stripePattern,
  type Flute,
  type InkStyle,
  type Layer,
  type LayerBlend,
  type Source,
  type StippleImage,
  type StipplePattern,
} from '../../../stipple/index.ts';

// The stipple generator: every setting belongs to one ink (its colour, its
// dots, and the layers it reads its density from), except the few that are
// about the whole picture (preset, sampling, size, background). The whole
// state, images included, saves to and opens from one .zip.

const presets: Record<string, StipplePattern> = {
  stripes: stripePattern,
  grid: gridPattern,
  'grid, 4 angles': gridAnglesPattern(),
  hero: heroPattern,
  'image per ink': imagePattern,
};

const backgrounds = {dark: '#000000', light: '#f5f5f4', none: 'transparent'};
type Background = keyof typeof backgrounds;

/* ---------- Inks ---------- */

const asStyle = (ink: string | InkStyle | undefined): InkStyle =>
  typeof ink === 'string' ? {color: ink} : (ink ?? {color: '#000000'});

/** Sets some of one ink's own settings, leaving the rest as they were. */
function setInk(pattern: StipplePattern, ink: string, patch: Partial<InkStyle>): StipplePattern {
  const current = pattern.inks[ink];
  // A plain colour stays a plain colour until the ink gets a setting of its own.
  const next = typeof current === 'string' && Object.keys(patch).every((k) => k === 'color') ? patch.color! : {...asStyle(current), ...patch};
  return {...pattern, inks: {...pattern.inks, [ink]: next}};
}

/**
 * The brand inks for a background, as the docs hero uses them: mint and the
 * logo blue, with a brighter mint on dark. A transparent background gets the
 * light-scheme inks, as presets.ts does.
 */
const brandInks = (background: Background) => jazzInks[background === 'dark' ? 'dark' : 'light'];
const hasBrandInks = (pattern: StipplePattern) =>
  Object.values(jazzInks).some(
    (brand) => inkColor(pattern, 'a') === brand.a && inkColor(pattern, 'b') === brand.b,
  );
const withBrandInks = (pattern: StipplePattern, background: Background): StipplePattern => {
  const brand = brandInks(background);
  return setInk(setInk(pattern, 'a', {color: brand.a}), 'b', {color: brand.b});
};

/** Colours for added inks, in turn. */
const extraInkColours = ['#ff5c8a', '#ffb020', '#a855f7', '#ffffff', '#111111'];

/** Adds an ink (named c, d, …) with one layer of its own, painted over the others. */
function addInk(pattern: StipplePattern): StipplePattern {
  const names = Object.keys(pattern.inks);
  let code = 'c'.charCodeAt(0);
  while (names.includes(String.fromCharCode(code))) code++;
  const ink = String.fromCharCode(code);
  const colour = extraInkColours[(names.length + extraInkColours.length - 2) % extraInkColours.length];
  const withInk = {...pattern, inks: {...pattern.inks, [ink]: colour}};
  // Image patterns get another image ink, anything else a gradient.
  const kind = pattern.layers.some((layer) => layer.source.type === 'image') ? 'image' : 'radial';
  return {...withInk, layers: [...pattern.layers, {ink, source: newSource(withInk, ink, kind)}]};
}

function removeInk(pattern: StipplePattern, ink: string): StipplePattern {
  const {[ink]: _, ...inks} = pattern.inks;
  return {...pattern, inks, layers: pattern.layers.filter((layer) => layer.ink !== ink)};
}

/* ---------- Picture stacks ---------- */

/** Swaps two layers, to move a picture up or down its ink's stack. */
function swapLayers(pattern: StipplePattern, a: number, b: number): StipplePattern {
  const layers = [...pattern.layers];
  [layers[a], layers[b]] = [layers[b], layers[a]];
  return {...pattern, layers};
}

/**
 * Gives every image layer whose image has the same pixel size as this one
 * its position and size, so parts of one picture cut into separate images
 * (a logo's shapes, say) line up again.
 */
function alignImages(pattern: StipplePattern, images: Record<string, StippleImage>, to: ImageSource): StipplePattern {
  const ref = images[to.image];
  return {
    ...pattern,
    layers: pattern.layers.map((layer) => {
      const img = layer.source.type === 'image' ? images[layer.source.image] : undefined;
      return img && ref && img.width === ref.width && img.height === ref.height
        ? {...layer, source: {...layer.source, x: to.x ?? 0, y: to.y ?? 0, height: to.height ?? 2} as Source}
        : layer;
    }),
  };
}

/* ---------- Layers ---------- */

type SourceKind = Source['type'];
type ImageSource = Extract<Source, {type: 'image'}>;

function updateLayer(pattern: StipplePattern, index: number, update: (layer: Layer) => Layer): StipplePattern {
  return {...pattern, layers: pattern.layers.map((layer, i) => (i === index ? update(layer) : layer))};
}

function updateSource(pattern: StipplePattern, index: number, patch: Record<string, unknown>): StipplePattern {
  return updateLayer(pattern, index, (layer) => ({...layer, source: {...layer.source, ...patch} as Source}));
}

/** A name for an ink's image that no other layer uses yet: the ink's own, then "c2", "c3", … */
function freeImageName(pattern: StipplePattern, ink: string, except?: number) {
  const taken = new Set(
    pattern.layers.flatMap((layer, i) => (i !== except && layer.source.type === 'image' ? [layer.source.image] : [])),
  );
  if (!taken.has(ink)) return ink;
  let n = 2;
  while (taken.has(`${ink}${n}`)) n++;
  return `${ink}${n}`;
}

function newSource(pattern: StipplePattern, ink: string, kind: SourceKind, at?: {x?: number; y?: number}, index?: number): Source {
  const x = at?.x ?? 0;
  const y = at?.y ?? 0;
  if (kind === 'radial') return {type: 'radial', x, y, radius: 1.4, gamma: 1.4};
  if (kind === 'linear') return {type: 'linear', angle: 0, from: -1, to: 1};
  return {type: 'image', image: freeImageName(pattern, ink, index), x, y, height: 2};
}

/** Swaps a layer's source for a fresh one of another kind, keeping where it is and its fluting. */
function setSourceKind(pattern: StipplePattern, index: number, kind: SourceKind): StipplePattern {
  const layer = pattern.layers[index];
  const at = layer.source.type === 'linear' ? undefined : layer.source;
  return updateLayer(pattern, index, (l) => ({...l, source: newSource(pattern, l.ink, kind, at, index)}));
}

function addLayer(pattern: StipplePattern, ink: string): StipplePattern {
  const last = [...pattern.layers].reverse().find((layer) => layer.ink === ink);
  const kind = last?.source.type ?? 'radial';
  // After the ink's last layer, so layers stay grouped by ink.
  const at = pattern.layers.lastIndexOf(last!) + 1 || pattern.layers.length;
  const layer: Layer = {ink, source: newSource(pattern, ink, kind, {x: 0.2, y: 0.2}), ...(last?.warps && {warps: last.warps})};
  return {...pattern, layers: [...pattern.layers.slice(0, at), layer, ...pattern.layers.slice(at)]};
}

const fluteOf = (layer: Layer) => layer.warps?.find((warp): warp is Flute => warp.type === 'flute');

/** Sets (or with undefined, removes) a layer's fluted glass, keeping its other warps. */
function setFlute(layer: Layer, flute: Flute | undefined): Layer {
  const warps = layer.warps ?? [];
  const at = warps.findIndex((warp) => warp.type === 'flute');
  const next =
    at < 0
      ? flute
        ? [...warps, flute]
        : warps
      : flute
        ? warps.map((warp, i) => (i === at ? flute : warp))
        : warps.filter((_, i) => i !== at);
  const {warps: _, ...rest} = layer;
  return next.length ? {...rest, warps: next} : rest;
}

/* ---------- Images ---------- */

/** Longest side images are scaled down to: plenty for dots a few px apart. */
const MAX_IMAGE_SIDE = 1600;

/** Reads a picked file into image-source densities (dark and opaque = dense). */
async function loadImage(file: File): Promise<StippleImage> {
  const isSvg = file.type === 'image/svg+xml' || /\.svg$/i.test(file.name);
  const bitmap = isSvg ? await svgBitmap(file) : await createImageBitmap(file);
  // Vectors are drawn at full size, however small they say they are.
  const scale = isSvg
    ? MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height)
    : Math.min(1, MAX_IMAGE_SIDE / Math.max(bitmap.width, bitmap.height));
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d', {willReadFrequently: true})!;
  ctx.drawImage(bitmap, 0, 0, width, height);
  bitmap.close();
  return imageDensities(width, height, ctx.getImageData(0, 0, width, height).data);
}

/** Rasterises an SVG file (createImageBitmap can't read SVG everywhere). */
async function svgBitmap(file: File): Promise<ImageBitmap> {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const width = img.naturalWidth || 1000;
    const height = img.naturalHeight || 1000;
    const scale = MAX_IMAGE_SIDE / Math.max(width, height);
    return await createImageBitmap(img, {resizeWidth: Math.round(width * scale), resizeHeight: Math.round(height * scale)});
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Placeholder images until you pick your own: a soft disc for ink 1, a ring for ink 2. */
function placeholderImages(): Record<string, StippleImage> {
  const draw = (paint: (ctx: CanvasRenderingContext2D) => void) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 400;
    const ctx = canvas.getContext('2d', {willReadFrequently: true})!;
    paint(ctx);
    return imageDensities(400, 400, ctx.getImageData(0, 0, 400, 400).data);
  };
  return {
    a: draw((ctx) => {
      const g = ctx.createRadialGradient(160, 170, 0, 160, 170, 150);
      g.addColorStop(0, '#000');
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 400, 400);
    }),
    b: draw((ctx) => {
      ctx.strokeStyle = '#000';
      ctx.lineWidth = 40;
      ctx.beginPath();
      ctx.arc(240, 230, 120, 0, Math.PI * 2);
      ctx.stroke();
    }),
  };
}

/* ---------- Export ---------- */

/** The picture's size in pixels: what exports are drawn at, and the preview's shape. */
type Size = {width: number; height: number};
const DEFAULT_SIZE: Size = {width: 3300, height: 3000};

/** Aspect ratios offered for the picture, width : height. */
const aspectPresets: [string, number][] = [
  ['1 : 1', 1],
  ['4 : 5 (portrait)', 4 / 5],
  ['3 : 4 (portrait)', 3 / 4],
  ['2 : 3 (portrait)', 2 / 3],
  ['9 : 16 (portrait)', 9 / 16],
  ['A paper, portrait', 1 / Math.SQRT2],
  ['5 : 4', 5 / 4],
  ['4 : 3', 4 / 3],
  ['3 : 2', 3 / 2],
  ['16 : 9', 16 / 9],
  ['2 : 1', 2],
  ['A paper, landscape', Math.SQRT2],
];

function download(blob: Blob, name: string) {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

const pngOf = (canvas: HTMLCanvasElement) =>
  new Promise<Blob>((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject()), 'image/png'));

/** "stipple-ink-2-146aff.png": number and colour, so plates are easy to tell apart. */
const plateName = (pattern: StipplePattern, ink: string) =>
  `stipple-ink-${Object.keys(pattern.inks).indexOf(ink) + 1}-${inkColor(pattern, ink).replace(/[^0-9a-z]/gi, '')}.png`;

/**
 * Downloads one PNG per ink (the given inks, or all of them in a zip), each
 * on a transparent background and registered with the full export.
 */
async function exportPlates(pattern: StipplePattern, size: Size, only?: string) {
  const plates = drawStipplePlates(pattern, size.width, size.height);
  if (only) return download(await pngOf(plates[only]), plateName(pattern, only));
  const files = await Promise.all(
    Object.entries(plates).map(async ([ink, canvas]) => ({
      name: plateName(pattern, ink),
      data: new Uint8Array(await (await pngOf(canvas)).arrayBuffer()),
    })),
  );
  download(zip(files), 'stipple-inks.zip');
}

/* ---------- Saving and opening ---------- */

/** What a saved .zip holds besides the images (images/<name>.png). */
type Project = {
  format: 'stipple-project';
  version: 1;
  pattern: StipplePattern;
  size: Size;
  background: Background;
  /** The file each image was picked from, for the labels. */
  imageNames: Record<string, string>;
};

/** An image's densities as a greyscale PNG (dark = dense), which reads back exactly. */
function imagePng(image: StippleImage): Promise<Blob> {
  const canvas = document.createElement('canvas');
  canvas.width = image.width;
  canvas.height = image.height;
  const ctx = canvas.getContext('2d')!;
  const pixels = ctx.createImageData(image.width, image.height);
  for (let k = 0; k < image.width * image.height; k++) {
    const grey = 255 - image.data[k];
    pixels.data.set([grey, grey, grey, 255], 4 * k);
  }
  ctx.putImageData(pixels, 0, 0);
  return pngOf(canvas);
}

async function pngImage(bytes: Uint8Array): Promise<StippleImage> {
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], {type: 'image/png'}));
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width;
  canvas.height = bitmap.height;
  const ctx = canvas.getContext('2d', {willReadFrequently: true})!;
  ctx.drawImage(bitmap, 0, 0);
  bitmap.close();
  return imageDensities(canvas.width, canvas.height, ctx.getImageData(0, 0, canvas.width, canvas.height).data);
}

/** Every image name the pattern reads. */
const imagesUsed = (pattern: StipplePattern) => [
  ...new Set(pattern.layers.flatMap((layer) => (layer.source.type === 'image' ? [layer.source.image] : []))),
];

async function saveProject(project: Omit<Project, 'format' | 'version'>, images: Record<string, StippleImage>) {
  const encoder = new TextEncoder();
  const used = imagesUsed(project.pattern).filter((name) => images[name]);
  const files = [
    {
      name: 'project.json',
      data: encoder.encode(JSON.stringify({format: 'stipple-project', version: 1, ...project} satisfies Project, null, 2)),
    },
    ...(await Promise.all(
      used.map(async (name) => ({
        name: `images/${encodeURIComponent(name)}.png`,
        data: new Uint8Array(await (await imagePng(images[name])).arrayBuffer()),
      })),
    )),
  ];
  download(zip(files), 'stipple-project.zip');
}

async function openProject(file: File): Promise<{project: Project; images: Record<string, StippleImage>}> {
  const files = await unzip(await file.arrayBuffer());
  const json = files.get('project.json');
  if (!json) throw new Error('No project.json in this zip');
  const project = JSON.parse(new TextDecoder().decode(json)) as Project;
  if (project.format !== 'stipple-project') throw new Error('Not a stipple project');
  const images: Record<string, StippleImage> = {};
  for (const [path, bytes] of files) {
    const match = /^images\/(.+)\.png$/.exec(path);
    if (match) images[decodeURIComponent(match[1])] = await pngImage(bytes);
  }
  return {project, images};
}

/* ---------- Controls ---------- */

function Slider({
  label,
  value,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <label className="ks-stipple-field">
      <Text size="sm">
        {label} <span className="ks-stipple-value">{value}</span>
      </Text>
      <input
        type="range"
        className="ks-stipple-range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
      />
    </label>
  );
}

function NumberField({label, value, onChange}: {label: string; value: number; onChange: (value: number) => void}) {
  const [draft, setDraft] = useState(String(value));
  useEffect(() => setDraft(String(value)), [value]);
  return (
    <label className="ks-stipple-field ks-stipple-number">
      <Text size="sm">{label}</Text>
      <input
        type="number"
        className="ks-stipple-hex"
        min={1}
        max={20000}
        value={draft}
        onChange={(event) => {
          setDraft(event.target.value);
          const n = Math.round(Number(event.target.value));
          if (n >= 16 && n <= 20000) onChange(n);
        }}
        onBlur={() => setDraft(String(value))}
      />
    </label>
  );
}

function Select<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly (T | readonly [T, string])[];
  onChange: (value: T) => void;
}) {
  return (
    <label className="ks-stipple-field">
      <Text size="sm">{label}</Text>
      <select className="ks-stipple-select" value={value} onChange={(event) => onChange(event.target.value as T)}>
        {options.map((option) => {
          const [v, text] = typeof option === 'string' ? [option, option] : option;
          return (
            <option key={v} value={v}>
              {text}
            </option>
          );
        })}
      </select>
    </label>
  );
}

/** "#abc", "abc", "#aabbcc" or "aabbcc" as "#aabbcc"; undefined if it isn't a hex colour. */
function parseHex(text: string): string | undefined {
  const hex = text.trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{6}$/.test(hex)) return `#${hex}`;
  if (/^[0-9a-f]{3}$/.test(hex)) return `#${[...hex].map((c) => c + c).join('')}`;
  return undefined;
}

/** A hex text field for a colour: applies as soon as what you type is a valid colour. */
function HexInput({value, label, onChange}: {value: string; label: string; onChange: (hex: string) => void}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (parseHex(draft) !== parseHex(value)) setDraft(value);
  }, [value]);
  const valid = parseHex(draft) !== undefined;
  return (
    <input
      type="text"
      className="ks-stipple-hex"
      aria-label={label}
      aria-invalid={!valid}
      spellCheck={false}
      value={draft}
      onChange={(event) => {
        setDraft(event.target.value);
        const hex = parseHex(event.target.value);
        if (hex) onChange(hex);
      }}
      onBlur={() => setDraft(value)}
    />
  );
}

function Group({title, children}: {title: string; children: ReactNode}) {
  return (
    <div className="ks-stipple-group">
      <Text size="sm" weight="medium" color="secondary">
        {title}
      </Text>
      {children}
    </div>
  );
}

/** Draggable dot per radial gradient or image centre, in the canvas's pattern units. */
function CentreHandles({
  pattern,
  onMove,
}: {
  pattern: StipplePattern;
  onMove: (index: number, x: number, y: number) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = (move: (x: number, y: number) => void) => (event: React.PointerEvent<HTMLButtonElement>) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    const onPointer = (e: PointerEvent) => {
      const unit = box.height / 2;
      const x = (e.clientX - box.left - box.width / 2) / unit;
      const y = (e.clientY - box.top - box.height / 2) / unit;
      move(Math.round(x * 1000) / 1000, Math.round(y * 1000) / 1000);
    };
    const target = event.currentTarget;
    const up = () => {
      target.removeEventListener('pointermove', onPointer);
      target.removeEventListener('pointerup', up);
    };
    target.addEventListener('pointermove', onPointer);
    target.addEventListener('pointerup', up);
  };
  return (
    <div ref={ref} className="ks-stipple-handles">
      {pattern.layers.map((layer: Layer, index) =>
        layer.source.type === 'linear' ? null : (
          <button
            key={index}
            type="button"
            aria-label={`Move the centre of layer ${index + 1}`}
            className="ks-stipple-handle"
            style={{
              left: `calc(50% + ${layer.source.x ?? 0} * 50cqh)`,
              top: `calc(50% + ${layer.source.y ?? 0} * 50cqh)`,
              background: inkColor(pattern, layer.ink),
            }}
            onPointerDown={drag((x, y) => onMove(index, x, y))}
          >
            {index + 1}
          </button>
        ),
      )}
    </div>
  );
}

type Projection = NonNullable<Flute['projection']>;

/** One layer of an ink: where its density comes from, and the glass it is seen through. */
function LayerControls({
  pattern,
  index,
  canRemove,
  below,
  above,
  images,
  imageNames,
  onPickImage,
  commit,
}: {
  pattern: StipplePattern;
  index: number;
  canRemove: boolean;
  /** The layer indices of the pictures just below and above in this ink's stack. */
  below?: number;
  above?: number;
  images: Record<string, StippleImage>;
  imageNames: Record<string, string>;
  onPickImage: (name: string, file: File | undefined) => void;
  commit: (pattern: StipplePattern) => void;
}) {
  const layer = pattern.layers[index];
  const {source} = layer;
  const flute = fluteOf(layer);
  const projection: Projection = flute?.projection ?? 'orthographic';
  const set = (patch: Record<string, unknown>) => commit(updateSource(pattern, index, patch));
  const setF = (patch: Partial<Flute>) => commit(updateLayer(pattern, index, (l) => setFlute(l, {...flute!, ...patch})));
  const image = source.type === 'image' ? images[source.image] : undefined;

  return (
    <div className="ks-stipple-layer">
      <div className="ks-stipple-row ks-stipple-row-between">
        <Text size="sm" weight="medium">
          Picture {index + 1}
          {below === undefined ? ' · base' : ''}
        </Text>
        <span className="ks-spacer" />
        {below !== undefined && (
          <Button label="↓" size="sm" variant="secondary" aria-label="Move down the stack" onClick={() => commit(swapLayers(pattern, index, below))} />
        )}
        {above !== undefined && (
          <Button label="↑" size="sm" variant="secondary" aria-label="Move up the stack" onClick={() => commit(swapLayers(pattern, index, above))} />
        )}
        {canRemove && (
          <Button
            label="Remove"
            size="sm"
            variant="secondary"
            onClick={() => commit({...pattern, layers: pattern.layers.filter((_, i) => i !== index)})}
          />
        )}
      </div>
      {below !== undefined && (
        <Select<LayerBlend | ''>
          label="Blend with the pictures below"
          value={layer.blend ?? ''}
          options={[
            ...(layer.blend ? [] : [['', `${resolveInk(pattern, layer.ink).blend} (from the preset)`] as const]),
            ['normal', 'normal (covers them)'],
            ['darken', 'darken (keeps the denser: adds dots)'],
            ['brighten', 'brighten (keeps the sparser: removes dots)'],
          ]}
          onChange={(blend) => blend && commit(updateLayer(pattern, index, (l) => ({...l, blend})))}
        />
      )}
      <Slider
        label="Opacity"
        value={layer.opacity ?? 1}
        min={0}
        max={1}
        step={0.05}
        onChange={(opacity) => commit(updateLayer(pattern, index, (l) => ({...l, opacity})))}
      />
      <Select<SourceKind>
        label="Source"
        value={source.type}
        options={[
          ['radial', 'radial gradient'],
          ['linear', 'linear gradient'],
          ['image', 'image'],
        ]}
        onChange={(kind) => commit(setSourceKind(pattern, index, kind))}
      />
      {source.type !== 'linear' && (
        <>
          <Slider label="X" value={source.x ?? 0} min={-3} max={3} step={0.005} onChange={(x) => set({x})} />
          <Slider label="Y" value={source.y ?? 0} min={-1.5} max={1.5} step={0.005} onChange={(y) => set({y})} />
        </>
      )}
      {source.type === 'radial' && (
        <>
          <Slider label="Radius" value={source.radius} min={0.1} max={4} step={0.05} onChange={(radius) => set({radius})} />
          <Slider label="Falloff" value={source.gamma ?? 1} min={0.2} max={5} step={0.05} onChange={(gamma) => set({gamma})} />
        </>
      )}
      {source.type === 'linear' && (
        <>
          <Slider label="Angle" value={source.angle} min={0} max={360} step={1} onChange={(angle) => set({angle})} />
          <Slider label="From" value={source.from} min={-3} max={3} step={0.05} onChange={(from) => set({from})} />
          <Slider label="To" value={source.to} min={-3} max={3} step={0.05} onChange={(to) => set({to})} />
          <Slider label="Falloff" value={source.gamma ?? 1} min={0.2} max={5} step={0.05} onChange={(gamma) => set({gamma})} />
        </>
      )}
      {source.type === 'image' && (
        <>
          <label className="ks-stipple-field">
            <Text size="sm" color="secondary">
              {imageNames[source.image] ?? (image ? 'placeholder' : 'pick a monochrome image')}
              {image ? ` (${image.width}×${image.height})` : ''}
            </Text>
            <input
              type="file"
              accept="image/*,.svg"
              onChange={(event) => onPickImage(source.image, event.target.files?.[0])}
            />
          </label>
          <Slider label="Height" value={source.height ?? 2} min={0.2} max={6} step={0.05} onChange={(height) => set({height})} />
          <Slider label="Falloff" value={source.gamma ?? 1} min={0.2} max={5} step={0.05} onChange={(gamma) => set({gamma})} />
          <Select
            label="Dense where the image is"
            value={source.invert ? 'light' : 'dark'}
            options={['dark', 'light']}
            onChange={(v) => set({invert: v === 'light'})}
          />
          {image && (
            <Button
              label="Centre and fill the height"
              size="sm"
              variant="secondary"
              onClick={() => set({x: 0, y: 0, height: 2} satisfies Partial<ImageSource>)}
            />
          )}
          {image &&
            pattern.layers.some(
              (l, i) =>
                i !== index &&
                l.source.type === 'image' &&
                images[l.source.image]?.width === image.width &&
                images[l.source.image]?.height === image.height,
            ) && (
              <Button
                label={`Align all ${image.width}×${image.height} images to this one`}
                size="sm"
                variant="secondary"
                onClick={() => commit(alignImages(pattern, images, source))}
              />
            )}
        </>
      )}
      <Select<'none' | Projection>
        label="Fluted glass"
        value={flute ? projection : 'none'}
        options={[
          ['none', 'none'],
          ['orthographic', 'straight on (sharp edge per rib)'],
          ['perspective', 'lens (stretched slice per rib)'],
        ]}
        onChange={(v) =>
          commit(
            updateLayer(pattern, index, (l) =>
              setFlute(
                l,
                v === 'none' ? undefined : {type: 'flute', angle: 0, period: 0.12, falloff: 2.5, ...flute, projection: v},
              ),
            ),
          )
        }
      />
      {flute && (
        <>
          <Slider label="Rib angle" value={flute.angle} min={0} max={180} step={1} onChange={(angle) => setF({angle})} />
          <Slider label="Rib width" value={flute.period} min={0.02} max={0.5} step={0.005} onChange={(period) => setF({period})} />
          <Slider label="Rib offset" value={flute.phase ?? 0} min={0} max={1} step={0.01} onChange={(phase) => setF({phase})} />
          {projection === 'orthographic' ? (
            <>
              <Slider label="Fade" value={flute.falloff ?? 1} min={0.1} max={6} step={0.1} onChange={(falloff) => setF({falloff})} />
              <Select
                label="Sharp edge"
                value={flute.mirror ? 'trailing' : 'leading'}
                options={['leading', 'trailing']}
                onChange={(v) => setF({mirror: v === 'trailing'})}
              />
            </>
          ) : (
            <>
              <Slider label="Strength" value={flute.scale ?? 1} min={-30} max={30} step={0.25} onChange={(scale) => setF({scale})} />
              <Slider label="Shift" value={flute.shift ?? 0} min={-15} max={15} step={0.25} onChange={(shift) => setF({shift})} />
              <Slider label="Bend" value={flute.bend ?? 0} min={-1} max={2} step={0.05} onChange={(bend) => setF({bend})} />
            </>
          )}
        </>
      )}
    </div>
  );
}

/** Everything about one ink: colour, dots, and its layers. */
function InkCard({
  pattern,
  ink,
  number,
  canRemove,
  onExport,
  ...layerProps
}: {
  pattern: StipplePattern;
  ink: string;
  number: number;
  canRemove: boolean;
  onExport: (ink: string) => void;
  images: Record<string, StippleImage>;
  imageNames: Record<string, string>;
  onPickImage: (name: string, file: File | undefined) => void;
  commit: (pattern: StipplePattern) => void;
}) {
  const {commit} = layerProps;
  const style = resolveInk(pattern, ink);
  const set = (patch: Partial<InkStyle>) => commit(setInk(pattern, ink, patch));
  const layers = pattern.layers.flatMap((layer, index) => (layer.ink === ink ? [index] : []));
  // Shared sampling places every ink on the first ink's points.
  const placesOwnDots = pattern.sampling !== 'shared' || number === 1;
  return (
    <details open className="ks-stipple-ink-card">
      <summary>
        <span className="ks-stipple-dot" style={{background: style.color}} />
        <Text weight="medium">Ink {number}</Text>
      </summary>
      <div className="ks-stipple-row">
        <input
          type="color"
          className="ks-stipple-swatch"
          aria-label={`Colour of ink ${number}`}
          value={parseHex(style.color) ?? '#000000'}
          onChange={(event) => set({color: event.target.value})}
        />
        <HexInput label={`Hex colour of ink ${number}`} value={style.color} onChange={(color) => set({color})} />
        <span className="ks-spacer" />
        <Button label="Export PNG" size="sm" variant="secondary" onClick={() => onExport(ink)} />
        {canRemove && <Button label="Remove ink" size="sm" variant="secondary" onClick={() => commit(removeInk(pattern, ink))} />}
      </div>
      <Group title="Dots">
        <Slider label="Dot radius" value={style.radius} min={0.0005} max={0.015} step={0.0005} onChange={(radius) => set({radius})} />
        <Slider label="Density" value={style.gain} min={0.1} max={4} step={0.05} onChange={(gain) => set({gain})} />
        {placesOwnDots ? (
          <>
            <Slider label="Spacing" value={style.spacing} min={0.002} max={0.03} step={0.0005} onChange={(spacing) => set({spacing})} />
            <Select
              label="Points"
              value={style.points}
              options={['blue-noise', 'grid']}
              onChange={(points) => set({points})}
            />
            {style.points === 'grid' && (
              <Slider label="Jitter" value={style.jitter} min={0} max={1} step={0.05} onChange={(jitter) => set({jitter})} />
            )}
            <Slider label="Seed" value={style.seed} min={1} max={100} step={1} onChange={(seed) => set({seed})} />
          </>
        ) : (
          <Text size="sm" color="secondary">
            With shared sampling, ink 1's spacing, points and seed place every ink's dots.
          </Text>
        )}
      </Group>
      <Group title="Pictures, bottom to top">
        {layers.map((index, i) => (
          <LayerControls
            key={index}
            pattern={pattern}
            index={index}
            canRemove={layers.length > 1}
            below={layers[i - 1]}
            above={layers[i + 1]}
            {...layerProps}
          />
        ))}
        <Button label="Add picture" size="sm" variant="secondary" onClick={() => commit(addLayer(pattern, ink))} />
      </Group>
    </details>
  );
}

/* ---------- Page ---------- */

/** Tunes stipple patterns (stipple/) and exports them as images. */
export function StipplePage() {
  const [background, setBackground] = useState<Background>('dark');
  const [source, setSource] = useState(() => JSON.stringify(withBrandInks(stripePattern, 'dark'), null, 2));
  const [size, setSize] = useState<Size>(DEFAULT_SIZE);
  const aspect = size.width / size.height;
  /** Keeps the height and sets the width for an aspect ratio. */
  const setAspect = (ratio: number) => setSize((s) => ({...s, width: Math.round(s.height * ratio)}));
  const [projectError, setProjectError] = useState<string | null>(null);
  const lastGood = useRef(withBrandInks(stripePattern, 'dark'));
  const {pattern, error} = useMemo(() => {
    try {
      lastGood.current = JSON.parse(source) as StipplePattern;
      return {pattern: lastGood.current, error: null};
    } catch (error) {
      return {pattern: lastGood.current, error: String(error)};
    }
  }, [source]);
  const [showHandles, setShowHandles] = useState(true);
  const commit = (next: StipplePattern) => setSource(JSON.stringify(next, null, 2));

  // Bitmaps live outside the JSON (they would swamp it); image sources name them.
  const [images, setImages] = useState<Record<string, StippleImage>>(placeholderImages);
  const [imageNames, setImageNames] = useState<Record<string, string>>({});
  const usesImages = pattern.layers.some((layer) => layer.source.type === 'image');
  const drawn = useMemo(() => (usesImages ? {...pattern, images} : pattern), [pattern, images, usesImages]);
  const pickImage = async (name: string, file: File | undefined) => {
    if (!file) return;
    const image = await loadImage(file);
    setImages((current) => ({...current, [name]: image}));
    setImageNames((current) => ({...current, [name]: file.name}));
    // The first image picked sets the picture's shape.
    // The first image picked sets the picture's shape, unless a size was chosen already.
    if (!Object.keys(imageNames).length && size.width === DEFAULT_SIZE.width && size.height === DEFAULT_SIZE.height)
      setAspect(image.width / image.height);
  };

  const moveCentre = (index: number, x: number, y: number) =>
    commit(pattern.layers[index].source.type === 'linear' ? pattern : updateSource(pattern, index, {x, y}));

  const [exporting, setExporting] = useState(false);
  /** Runs an export after the "Exporting…" label has painted: rendering 3000 px blocks the page. */
  const run = (work: () => Promise<void> | void) => {
    setExporting(true);
    setTimeout(async () => {
      try {
        await work();
      } finally {
        setExporting(false);
      }
    }, 30);
  };
  const exportPng = () =>
    run(async () => {
      const canvas = document.createElement('canvas');
      canvas.width = size.width;
      canvas.height = size.height;
      drawStipple(canvas, drawn);
      download(await pngOf(canvas), 'stipple.png');
    });
  const exportInk = (ink?: string) => run(() => exportPlates(drawn, size, ink));
  const save = () => run(() => saveProject({pattern, size, background, imageNames}, images));
  const open = async (file: File | undefined) => {
    if (!file) return;
    try {
      const {project, images: opened} = await openProject(file);
      setImages(opened);
      setImageNames(project.imageNames ?? {});
      setSize(project.size ?? DEFAULT_SIZE);
      setBackground(project.background ?? 'dark');
      lastGood.current = project.pattern;
      setSource(JSON.stringify(project.pattern, null, 2));
      setProjectError(null);
    } catch (error) {
      setProjectError(`Couldn't open ${file.name}: ${(error as Error).message}`);
    }
  };

  const inks = Object.keys(pattern.inks);
  const layerProps = {images, imageNames, onPickImage: (n: string, f: File | undefined) => void pickImage(n, f), commit};

  return (
    <div className="ks-stipple">
      <div className="ks-stipple-column ks-stipple-preview">
        <div className="ks-stipple-row ks-stipple-row-between">
          <Heading level={1} type="display-3">
            Stipple patterns
          </Heading>
          <a href="../" className="ks-stipple-back">
            ← Design kitchen sink
          </a>
        </div>
        <div
          className="ks-stipple-frame"
          style={{
            background: backgrounds[background],
            containerType: 'size',
            aspectRatio: aspect,
            // Fits the window, so the export buttons stay in view.
            width: `min(100%, calc((100vh - 240px) * ${aspect}))`,
          }}
        >
          <StippleCanvas pattern={drawn} className="ks-stipple-canvas" />
          {showHandles && (
<CentreHandles pattern={pattern} onMove={moveCentre} />
          )}
        </div>
        <div className="ks-stipple-row">
          <Button label={exporting ? 'Exporting…' : 'Export PNG'} isDisabled={exporting} onClick={exportPng} />
          <Button
            label="Export PNG per ink (zip)"
            variant="secondary"
            isDisabled={exporting}
            onClick={() => exportInk()}
          />
          <Button
            label={showHandles ? 'Hide handles' : 'Show handles'}
            variant="secondary"
            onClick={() => setShowHandles(!showHandles)}
          />
          <Button label="Copy JSON" variant="secondary" onClick={() => navigator.clipboard.writeText(source)} />
        </div>
        <div className="ks-stipple-row">
          <Button label="Save project (.zip)" variant="secondary" isDisabled={exporting} onClick={save} />
          <label className="ks-stipple-open">
            <Text size="sm">Open project</Text>
            <input
              type="file"
              accept=".zip,application/zip"
              onChange={(event) => {
                void open(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </label>
        </div>
        {projectError && (
          <Text as="p" display="block" color="secondary">
            {projectError}
          </Text>
        )}
        <Text as="p" display="block" color="secondary">
          Each ink has its own colour, dots and a stack of pictures: radial or linear gradients or monochrome images
          or SVGs (dark or opaque = dense), optionally seen through fluted glass. Each picture blends with the ones
          below it, as in an image editor: normal covers them, darken keeps the denser (adds dots), brighten keeps the
          sparser (removes dots, so a black shape on white works as a stencil). Later inks paint over earlier ones.
          Drag the numbered handles to move a picture. One pattern unit is half the image height. Exports are drawn
          at the picture's size with a transparent background, as one PNG, or one PNG per ink (a zip, or from an
          ink's card) that line up exactly when stacked. Images are not part of the JSON, but "Save project" keeps
          everything (JSON, images, size) in one .zip.
        </Text>
      </div>
      <div className="ks-stipple-column">
        <Group title="Picture">
          <Select
            label="Start from a preset"
            value={''}
            options={[['', 'choose…'], ...Object.keys(presets).map((name) => [name, name] as const)]}
            onChange={(name) => name && commit(withBrandInks(presets[name], background))}
          />
          <Select
            label="Sampling"
            value={pattern.sampling ?? 'independent'}
            options={[
              ['independent', 'independent (each ink its own dots)'],
              ['shared', 'shared (one dot per point across inks)'],
            ]}
            onChange={(sampling) => commit({...pattern, sampling})}
          />
          <Select
            label="Aspect ratio"
            value={aspectPresets.find(([, r]) => Math.abs(r - aspect) < 0.002)?.[0] ?? 'custom'}
            options={['custom', ...aspectPresets.map(([name]) => name)]}
            onChange={(name) => {
              const preset = aspectPresets.find(([n]) => n === name);
              if (preset) setAspect(preset[1]);
            }}
          />
          <div className="ks-stipple-row">
            <NumberField label="Width (px)" value={size.width} onChange={(width) => setSize((s) => ({...s, width}))} />
            <NumberField label="Height (px)" value={size.height} onChange={(height) => setSize((s) => ({...s, height}))} />
            <Button
              label="Swap"
              size="sm"
              variant="secondary"
              onClick={() => setSize((s) => ({width: s.height, height: s.width}))}
            />
          </div>
          <div className="ks-stipple-row">
            {(Object.keys(backgrounds) as Background[]).map((name) => (
              <Button
                key={name}
                size="sm"
                label={`${name} background`}
                variant={background === name ? 'primary' : 'secondary'}
                onClick={() => {
                  setBackground(name);
                  // Brand inks follow the background, as on the docs hero; inks you picked stay.
                  if (hasBrandInks(pattern)) commit(withBrandInks(pattern, name));
                }}
              />
            ))}
          </div>
        </Group>
        {inks.map((ink, index) => (
          <InkCard
            key={ink}
            pattern={pattern}
            ink={ink}
            number={index + 1}
            canRemove={inks.length > 1}
            onExport={exportInk}
            {...layerProps}
          />
        ))}
        <Button label="Add ink" variant="secondary" onClick={() => commit(addInk(pattern))} />
        <details className="ks-stipple-json-box">
          <summary>
            <Text weight="medium">JSON</Text>
          </summary>
          <textarea
            className="ks-stipple-json"
            spellCheck={false}
            value={source}
            onChange={(event) => setSource(event.target.value)}
          />
        </details>
        {error && (
          <Text as="p" display="block" color="secondary">
            {error}
          </Text>
        )}
      </div>
    </div>
  );
}
