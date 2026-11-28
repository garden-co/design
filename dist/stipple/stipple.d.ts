/**
 * An ink's name: a key of the pattern's `inks`. Two-ink patterns use "a" and
 * "b"; add more under any other name.
 */
export type Ink = string;
export type Source = 
/** 1 at the centre falling to 0 at `radius`, shaped by `gamma`. */
{
    type: 'radial';
    x?: number;
    y?: number;
    radius: number;
    gamma?: number;
}
/** 0 at `from` rising to 1 at `to`, along `angle` (0° right, 90° down). */
 | {
    type: 'linear';
    angle: number;
    from: number;
    to: number;
    gamma?: number;
}
/**
 * A monochrome image, looked up by name in the pattern's `images`: dark
 * (and opaque) pixels are dense, light or transparent ones empty, or the
 * other way round with `invert`. Centred on `x`, `y` and `height` pattern
 * units tall (2, the default, is the full height of the canvas), with its
 * own aspect ratio; 0 outside it.
 */
 | {
    type: 'image';
    image: string;
    x?: number;
    y?: number;
    height?: number;
    invert?: boolean;
    gamma?: number;
};
/**
 * A greyscale bitmap for an image source: `width × height` densities, 0–255
 * per pixel, row by row from the top left (255 = full density). Not part of
 * a pattern's JSON; see `imageDensities` to make one from RGBA pixels.
 */
export type StippleImage = {
    width: number;
    height: number;
    data: Uint8Array | Uint8ClampedArray | number[];
};
/**
 * Fluted glass with ribs perpendicular to `angle`, `period` apart.
 *
 * "orthographic" (the default) looks straight through each rib: the plane is
 * unchanged, but every rib is lit hard at its leading edge and fades towards
 * its trailing edge (`falloff` shapes the fade, `mirror` swaps the edges), the
 * same way everywhere on the page.
 *
 * "perspective" shows the plane behind each rib scaled by `scale` around the
 * rib's centre (negative flips it), shifted by `shift` periods; `bend` curves
 * the scale towards the rib edges like a real lens. Which edge ends up sharp
 * then depends on which way the gradient runs behind the rib.
 */
export type Flute = {
    type: 'flute';
    angle: number;
    period: number;
    projection?: 'orthographic' | 'perspective';
    falloff?: number;
    mirror?: boolean;
    scale?: number;
    shift?: number;
    bend?: number;
    phase?: number;
};
export type Warp = Flute
/** Mirrors across the line through the origin at `angle`. */
 | {
    type: 'mirror';
    angle: number;
} | {
    type: 'rotate';
    angle: number;
} | {
    type: 'translate';
    x: number;
    y: number;
};
export type Layer = {
    ink: Ink;
    source: Source;
    /** Applied in order, from the page towards the source. */
    warps?: Warp[];
    /** Multiplies this layer's density. */
    gain?: number;
};
/**
 * An ink's colour and, optionally, its own dot settings. Anything left out
 * falls back to the pattern's setting of the same name.
 */
export type InkStyle = {
    color: string;
    /** Cut this ink's density by shapes, after its layers combine (see InkMask). */
    masks?: InkMask[];
    spacing?: number;
    radius?: number;
    jitter?: number;
    gain?: number;
    seed?: number;
    points?: 'grid' | 'blue-noise';
    blend?: Blend;
};
/**
 * A stencil for one ink: a monochrome image placed on the page (not through
 * the ink's warps), centred on `x`, `y` and `height` pattern units tall. With
 * `keep: "inside"` the ink only shows where the image is dark (or opaque),
 * with "outside" only where it is light; `strength` below 1 lets some of the
 * cut-away density through. An ink's masks multiply.
 */
export type InkMask = {
    image: string;
    x?: number;
    y?: number;
    height?: number;
    keep?: 'inside' | 'outside';
    strength?: number;
};
export type StipplePattern = {
    layers: Layer[];
    /**
     * Per ink, in drawing order (later inks paint over earlier ones): a colour,
     * or a colour with dot settings of its own (see InkStyle).
     */
    inks: Record<Ink, string | InkStyle>;
    /** Distance between sample cells, in pattern units. */
    spacing: number;
    /** Dot radius, in pattern units. */
    radius: number;
    /** For grid points: 0 = a regular grid, 1 = anywhere in their cell. */
    jitter?: number;
    /** Scales every ink's density before sampling, unless the ink sets its own. */
    gain?: number;
    /**
     * Extra copies of all layers, turned by these angles and combined with the
     * originals before sampling (a grid is stripes plus a copy at 90°).
     */
    copies?: number[];
    /** How layers of the same ink combine; defaults to "screen". */
    blend?: Blend;
    /**
     * "independent" samples each ink on its own points, with its own dot
     * settings; "shared" allows one dot per point across all inks, placed by
     * the first ink's spacing, jitter, points and seed.
     */
    sampling?: 'independent' | 'shared';
    /**
     * Where dots can go: "grid" is one candidate per cell, moved by `jitter`;
     * "blue-noise" is an evenly spread random point set with no grid to it.
     */
    points?: 'grid' | 'blue-noise';
    seed?: number;
    /** Bitmaps for image sources, by name. */
    images?: Record<string, StippleImage>;
};
export type Densities = Record<Ink, number>;
/** An ink's settings with the pattern's filled in where the ink sets none. */
export type ResolvedInk = Required<Omit<InkStyle, 'masks'>> & {
    masks: InkMask[];
};
/** The colour and dot settings an ink is drawn with. */
export declare function resolveInk(pattern: StipplePattern, ink: Ink): ResolvedInk;
/** An ink's colour. */
export declare const inkColor: (pattern: StipplePattern, ink: Ink) => string;
/** Compiles one layer into a density function of a page point. */
export declare function compileLayer(layer: Layer, images?: Record<string, StippleImage>): (x: number, y: number) => number;
/** Density of one layer at a page point. */
export declare function layerAt(layer: Layer, x: number, y: number, images?: Record<string, StippleImage>): number;
/**
 * Turns RGBA pixels (as from `getImageData`) into an image source's
 * densities: darkness times opacity, so black ink on white or on a
 * transparent background is dense where the ink is.
 */
export declare function imageDensities(width: number, height: number, rgba: ArrayLike<number>): StippleImage;
export type Blend = 'screen' | 'max' | 'multiply';
/** Applies an ink's masks to its density function. */
export declare function masked(density: (x: number, y: number) => number, masks: InkMask[], images?: Record<string, StippleImage>): (x: number, y: number) => number;
/**
 * Ink densities (0–1 each) at a page point in pattern units, centre at the
 * origin. Layers of the same ink combine by `blend`: "screen" overlays them
 * like light, "max" keeps the brighter, "multiply" keeps only where all are lit.
 */
export declare function densitiesAt(layers: Layer[], x: number, y: number, blend?: Blend, images?: Record<string, StippleImage>, inks?: Ink[]): Densities;
export type Dot = {
    x: number;
    y: number;
    ink: Ink;
};
/**
 * Samples the pattern over a rectangle (pattern units, centre at the origin)
 * and calls `emit` per dot. Candidate points depend only on the seed, never
 * on the rectangle, so the same seed gives the same dots wherever it falls.
 */
export declare function stipple(pattern: StipplePattern, bounds: {
    left: number;
    top: number;
    right: number;
    bottom: number;
}, emit: (dot: Dot) => void): void;
/**
 * A tileable set of TILE² points in [0, TILE)², ordered so every prefix is
 * evenly spread (Mitchell's best candidate on a torus): point k is the
 * candidate farthest from points 0..k-1. Stored as x, y pairs in rank order.
 */
export declare function blueNoiseTile(seed: number): Float64Array;
/** The same layers turned by `angle`. */
export declare function rotated(layers: Layer[], angle: number): Layer[];
/** The pattern's layers plus its rotated copies. */
export declare function expandCopies(pattern: Pick<StipplePattern, 'layers' | 'copies'>): Layer[];
