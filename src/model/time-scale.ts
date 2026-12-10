import { lowerBound } from '../helpers/algorithms';
import { ensureNotNull } from '../helpers/assertions';
import { Delegate } from '../helpers/delegate';
import { ISubscription } from '../helpers/isubscription';
import { clamp } from '../helpers/mathex';
import { DeepPartial, isInteger, merge } from '../helpers/strict-type-checks';

import { ChartModel } from './chart-model';
import { Coordinate } from './coordinate';
import { FormattedLabelsCache } from './formatted-labels-cache';
import { IHorzScaleBehavior, InternalHorzScaleItem, InternalHorzScaleItemKey } from './ihorz-scale-behavior';
import { LocalizationOptions } from './localization-options';
import { areRangesEqual, RangeImpl } from './range-impl';
import { defaultSlotWidth, normalizeSlotWidth, SlotLayout } from './slot-layout';
import { TickMark, TickMarks } from './tick-marks';
import {
	IRange,
	Logical,
	LogicalRange,
	SeriesItemsIndexesRange,
	TickMarkWeightValue,
	TimedValue,
	TimePointIndex,
	TimePointsRange,
	TimeScalePoint,
} from './time-data';
import { TimeScaleVisibleRange } from './time-scale-visible-range';

const defaultTickMarkMaxCharacterLength = 8;

/**
 * How far the right offset may sit above its minimum, relative to that minimum, and still count as pinned to the left edge.
 * Append and width compensation reach the minimum by arithmetic, a few ulps off the clamp value.
 */
const pinnedLeftEdgeRelativeTolerance = 1e-9;

const enum Constants {
	DefaultAnimationDuration = 400,
	// make sure that this (1 / MinVisibleBarsCount) >= coeff in max bar spacing
	MinVisibleBarsCount = 2,
}

interface TransitionState {
	barSpacing: number;
	rightOffset: number;
}

/**
 * A relative slot width for the time point at `time`.
 */
export interface InternalSlotWidth {
	time: InternalHorzScaleItem;
	width: number;
}

/**
 * Represents a tick mark on the horizontal (time) scale.
 */
export interface TimeMark {
	/** Does time mark need to be aligned */
	needAlignCoordinate: boolean;
	/** Coordinate for the time mark */
	coord: number;
	/** Display label for the time mark */
	label: string;
	/** Weight of the time mark */
	weight: TickMarkWeightValue;
}

export function markWithGreaterWeight(a: TimeMark, b: TimeMark): TimeMark {
	return a.weight > b.weight ? a : b;
}

/**
 * Options for the time scale; the horizontal scale at the bottom of the chart that displays the time of data.
 */
export interface HorzScaleOptions {
	/**
	 * The margin space in bars from the right side of the chart.
	 *
	 * @defaultValue `0`
	 */
	rightOffset: number;

	/**
	 * The margin space in pixels from the right side of the chart.
	 * This option has priority over `rightOffset`.
	 *
	 * @defaultValue `undefined`
	 */
	rightOffsetPixels?: number;

	/**
	 * The space between bars in pixels.
	 *
	 * @defaultValue `6`
	 */
	barSpacing: number;

	/**
	 * The minimum space between bars in pixels.
	 *
	 * @defaultValue `0.5`
	 */
	minBarSpacing: number;

	/**
	 * The maximum space between bars in pixels.
	 *
	 * Has no effect if value is set to `0`.
	 *
	 * @defaultValue `0`
	 */
	maxBarSpacing: number;

	/**
	 * Prevent scrolling to the left of the first bar.
	 *
	 * @defaultValue `false`
	 */
	fixLeftEdge: boolean;

	/**
	 * Prevent scrolling to the right of the most recent bar.
	 *
	 * @defaultValue `false`
	 */
	fixRightEdge: boolean;

	/**
	 * Prevent changing the visible time range during chart resizing.
	 *
	 * @defaultValue `false`
	 */
	lockVisibleTimeRangeOnResize: boolean;

	/**
	 * Prevent the hovered bar from moving when scrolling.
	 *
	 * @defaultValue `false`
	 */
	rightBarStaysOnScroll: boolean;

	/**
	 * Show the time scale border.
	 *
	 * @defaultValue `true`
	 */
	borderVisible: boolean;

	/**
	 * The time scale border color.
	 *
	 * @defaultValue `'#2B2B43'`
	 */
	borderColor: string;

	/**
	 * Show the time scale.
	 *
	 * @defaultValue `true`
	 */
	visible: boolean;

	/**
	 * Show the time, not just the date, in the time scale and vertical crosshair label.
	 *
	 * @defaultValue `false`
	 */
	timeVisible: boolean;

	/**
	 * Show seconds in the time scale and vertical crosshair label in `hh:mm:ss` format for intraday data.
	 *
	 * @defaultValue `true`
	 */
	secondsVisible: boolean;

	/**
	 * Shift the visible range to the right (into the future) by the number of new bars when new data is added.
	 *
	 * Note that this only applies when the last bar is visible.
	 *
	 * @defaultValue `true`
	 */
	shiftVisibleRangeOnNewBar: boolean;

	/**
	 * Allow the visible range to be shifted to the right when a new bar is added which
	 * is replacing an existing whitespace time point on the chart.
	 *
	 * Note that this only applies when the last bar is visible & `shiftVisibleRangeOnNewBar` is enabled.
	 *
	 * @defaultValue `false`
	 */
	allowShiftVisibleRangeOnWhitespaceReplacement: boolean;

	/**
	 * Draw small vertical line on time axis labels.
	 *
	 * @defaultValue `false`
	 */
	ticksVisible: boolean;

	/**
	 * Maximum tick mark label length. Used to override the default 8 character maximum length.
	 *
	 * @defaultValue `undefined`
	 */
	tickMarkMaxCharacterLength?: number;
	/**
	 * Changes horizontal scale marks generation.
	 * With this flag equal to `true`, marks of the same weight are either all drawn or none are drawn at all.
	 */
	uniformDistribution: boolean;

	/**
	 * Define a minimum height for the time scale.
	 * Note: This value will be exceeded if the
	 * time scale needs more space to display it's contents.
	 *
	 * Setting a minimum height could be useful for ensuring that
	 * multiple charts positioned in a horizontal stack each have
	 * an identical time scale height, or for plugins which
	 * require a bit more space within the time scale pane.
	 *
	 * @defaultValue 0
	 */
	minimumHeight: number;

	/**
	 * Allow major time scale labels to be rendered in a bolder font weight.
	 *
	 * @defaultValue true
	 */
	allowBoldLabels: boolean;

	/**
	 * Ignore time scale points containing only whitespace (for all series) when
	 * drawing grid lines, tick marks, and snapping the crosshair to time scale points.
	 *
	 * For the yield curve chart type it defaults to `true`.
	 *
	 * @defaultValue false
	 */
	ignoreWhitespaceIndices: boolean;

	/**
	 * Enable data conflation for performance optimization when bar spacing is very small.
	 * When enabled, multiple data points are automatically combined into single points
	 * when they would be rendered in less than 0.5 pixels of screen space.
	 * This significantly improves rendering performance for large datasets when zoomed out.
	 *
	 * @defaultValue false
	 */
	enableConflation: boolean;

	/**
	 * Smoothing factor for conflation thresholds. Controls how aggressively conflation is applied.
	 * This can be used to create smoother-looking charts, especially useful for sparklines and small charts.
	 *
	 * - 1.0 = conflate only when display can't show detail (default, performance-focused)
	 * - 2.0 = conflate at 2x the display threshold (moderate smoothing)
	 * - 4.0 = conflate at 4x the display threshold (strong smoothing)
	 * - 8.0+ = very aggressive smoothing for very small charts
	 *
	 * Higher values result in fewer data points being displayed, creating smoother but less detailed charts.
	 * This is particularly useful for sparklines and small charts where smooth appearance is prioritized over showing every data point.
	 *
	 * Note: Should be used with continuous series types (line, area, baseline) for best visual results.
	 * Candlestick and bar series may look less natural with high smoothing factors.
	 *
	 * @defaultValue 1.0
	 */
	conflationThresholdFactor?: number;

	/**
	 * Precompute conflation chunks for common levels right after data load.
	 * When enabled, the system will precompute conflation data in the background,
	 * which improves performance when zooming out but increases initial load time
	 * and memory usage.
	 *
	 * Performance impact:
	 * - Initial load: +100-500ms depending on dataset size
	 * - Memory usage: +20-50% of original dataset size
	 * - Zoom performance: Significant improvement (10-100x faster)
	 *
	 * Recommended for: Large datasets (\>10K points) on machines with sufficient memory
	 * @defaultValue false
	 */
	precomputeConflationOnInit: boolean;

	/**
	 * Priority used for background precompute tasks when the Prioritized Task Scheduling API is available.
	 *
	 * Options:
	 * - 'background': Lowest priority, tasks run only when the browser is idle
	 * - 'user-visible': Medium priority, tasks run when they might affect visible content
	 * - 'user-blocking': Highest priority, tasks run immediately and may block user interaction
	 *
	 * Recommendation: Use 'background' for most cases to avoid impacting user experience.
	 * Only use higher priorities if conflation is critical for your application's functionality.
	 * @defaultValue 'background'
	 */
	precomputeConflationPriority: 'background' | 'user-visible' | 'user-blocking';

}

export interface ITimeScale {
	marks(): TimeMark[] | null;
	isEmpty(): boolean;
	width(): number;
	indexToTime(index: TimePointIndex): InternalHorzScaleItem | null;
	indexToCoordinate(index: TimePointIndex): Coordinate;
	visibleStrictRange(): RangeImpl<TimePointIndex> | null;
	hasPoints(): boolean;
	timeToIndex(time: InternalHorzScaleItem, findNearest: boolean): TimePointIndex | null;

	barSpacing(): number;
	rightOffset(): number;
	kineticScrollPosition(): number;

	indexesToCoordinates<T extends TimedValue>(points: T[], visibleRange?: SeriesItemsIndexesRange): void;
	indexToTimeScalePoint(index: TimePointIndex): TimeScalePoint | null;
	formatDateTime(timeScalePoint: TimeScalePoint): string;
	coordinateToIndex(x: Coordinate): TimePointIndex;

	options(): Readonly<HorzScaleOptions>;

	recalculateIndicesWithData(): void;
	conflationFactor(): number;
	possibleConflationFactors(): number[];

	slotLayout(): SlotLayout | null;
	slotWidth(index: TimePointIndex): number;
	slotRightOffset(): number;
}

export class TimeScale<HorzScaleItem> implements ITimeScale {
	private readonly _options: HorzScaleOptions;
	private readonly _model: ChartModel<HorzScaleItem>;
	private readonly _localizationOptions: LocalizationOptions<HorzScaleItem>;

	private _width: number = 0;
	private _baseIndexOrNull: TimePointIndex | null = null;
	// Gap from the base bar's right edge to the pane's right edge, in default-width slots.
	// Without slot widths this equals the offset in bars.
	private _rightOffset: number;
	private _points: readonly TimeScalePoint[] = [];
	private _barSpacing: number;
	private _scrollStartPoint: Coordinate | null = null;
	private _scaleStartPoint: Coordinate | null = null;
	private readonly _tickMarks: TickMarks<HorzScaleItem> = new TickMarks();
	private _formattedByWeight: Map<number, FormattedLabelsCache<HorzScaleItem>> = new Map();

	private _visibleRange: TimeScaleVisibleRange = TimeScaleVisibleRange.invalid();
	private _visibleRangeInvalidated: boolean = true;

	private readonly _visibleBarsChanged: Delegate = new Delegate();
	private readonly _logicalRangeChanged: Delegate = new Delegate();

	private readonly _optionsApplied: Delegate = new Delegate();
	private _commonTransitionStartState: TransitionState | null = null;
	private _appendCompensation: number = 0;
	private _timeMarksCache: TimeMark[] | null = null;

	private _indicesWithData: Map<TimePointIndex, boolean> = new Map();
	private _indicesWithDataUpdateId: number = -1;

	private _labels: TimeMark[] = [];

	private _conflationFactor: number = 1;

	// null while no slot width differs from the default; every conversion then uses the uniform formulas
	private _slots: SlotLayout | null = null;
	private readonly _slotWidthByKey: Map<InternalHorzScaleItemKey, number> = new Map();
	// The right offset in bars before update() changed the points; null once the base index is set.
	private _barOffsetBeforeUpdate: number | null = null;
	// Whether a right offset past the last bar, held while there is no base index, was given in bars.
	// A scrolled-back (negative) offset always counts bars then. Converted to slots when a base index arrives.
	private _emptyScaleOffsetInBars: boolean = true;

	private readonly _horzScaleBehavior: IHorzScaleBehavior<HorzScaleItem>;

	public constructor(model: ChartModel<HorzScaleItem>, options: HorzScaleOptions, localizationOptions: LocalizationOptions<HorzScaleItem>, horzScaleBehavior: IHorzScaleBehavior<HorzScaleItem>) {
		this._options = options;
		this._localizationOptions = localizationOptions;
		this._rightOffset = options.rightOffset;
		this._barSpacing = options.barSpacing;
		this._model = model;
		this._checkRightOffsetPixels(options);

		this._horzScaleBehavior = horzScaleBehavior;

		this._updateDateTimeFormatter();

		this._tickMarks.setUniformDistribution(options.uniformDistribution);
		this._updateConflationFactor();
		this.recalculateIndicesWithData();
	}

	public options(): Readonly<HorzScaleOptions> {
		return this._options;
	}

	public applyLocalizationOptions(localizationOptions: DeepPartial<LocalizationOptions<HorzScaleItem>>): void {
		merge(this._localizationOptions, localizationOptions);

		this._invalidateTickMarks();
		this._updateDateTimeFormatter();
	}

	public applyOptions(options: DeepPartial<HorzScaleOptions>): void {
		merge(this._options, options);

		if (this._options.fixLeftEdge) {
			this._doFixLeftEdge();
		}

		if (this._options.fixRightEdge) {
			this._doFixRightEdge();
		}

		// note that bar spacing should be applied before right offset
		// because right offset depends on bar spacing
		if (options.barSpacing !== undefined) {
			this._model.setBarSpacing(options.barSpacing);
		}

		if (options.rightOffset !== undefined) {
			this._model.setRightOffset(options.rightOffset);
		}
		this._checkRightOffsetPixels(options);

		if (options.minBarSpacing !== undefined || options.maxBarSpacing !== undefined) {
			// yes, if we apply bar spacing constrains then we need to correct bar spacing
			// the easiest way is to apply it once again
			this._model.setBarSpacing(options.barSpacing ?? this._barSpacing);
		}

		if (options.ignoreWhitespaceIndices !== undefined && options.ignoreWhitespaceIndices !== this._options.ignoreWhitespaceIndices) {
			this.recalculateIndicesWithData();
		}

		this._invalidateTickMarks();
		this._updateDateTimeFormatter();
		// Recompute conflation factor when options that may affect it change
		if (options.enableConflation !== undefined || options.conflationThresholdFactor !== undefined) {
			this._updateConflationFactor();
		}
		this._optionsApplied.fire();
	}

	public indexToTime(index: TimePointIndex): InternalHorzScaleItem | null {
		return this._points[index]?.time ?? null;
	}

	public indexToTimeScalePoint(index: TimePointIndex): TimeScalePoint | null {
		return this._points[index] ?? null;
	}

	public timeToIndex(time: InternalHorzScaleItem, findNearest: boolean): TimePointIndex | null {
		if (this._points.length < 1) {
			// no time points available
			return null;
		}

		if (this._horzScaleBehavior.key(time) > this._horzScaleBehavior.key(this._points[this._points.length - 1].time)) {
			// special case
			return findNearest ? this._points.length - 1 as TimePointIndex : null;
		}

		const index = lowerBound(this._points, this._horzScaleBehavior.key(time), (a: TimeScalePoint, b: InternalHorzScaleItemKey) => this._horzScaleBehavior.key(a.time) < b);

		if (this._horzScaleBehavior.key(time) < this._horzScaleBehavior.key(this._points[index].time)) {
			return findNearest ? index as TimePointIndex : null;
		}

		return index as TimePointIndex;
	}

	public isEmpty(): boolean {
		return this._width === 0 || this._points.length === 0 || this._baseIndexOrNull === null;
	}

	public hasPoints(): boolean {
		return this._points.length > 0;
	}

	// strict range: integer indices of the bars in the visible range rounded in more wide direction
	public visibleStrictRange(): RangeImpl<TimePointIndex> | null {
		this._updateVisibleRange();
		return this._visibleRange.strictRange();
	}

	public visibleLogicalRange(): RangeImpl<Logical> | null {
		this._updateVisibleRange();
		return this._visibleRange.logicalRange();
	}

	public visibleTimeRange(): TimePointsRange | null {
		const visibleBars = this.visibleStrictRange();
		if (visibleBars === null) {
			return null;
		}

		const range: LogicalRange = {
			from: visibleBars.left() as number as Logical,
			to: visibleBars.right() as number as Logical,
		};

		return this.timeRangeForLogicalRange(range);
	}

	public timeRangeForLogicalRange(range: LogicalRange): TimePointsRange {
		const from = Math.round(range.from);
		const to = Math.round(range.to);

		const firstIndex = ensureNotNull(this._firstIndex());
		const lastIndex = ensureNotNull(this._lastIndex());

		return {
			from: ensureNotNull(this.indexToTimeScalePoint(Math.max(firstIndex, from) as TimePointIndex)),
			to: ensureNotNull(this.indexToTimeScalePoint(Math.min(lastIndex, to) as TimePointIndex)),
		};
	}

	public logicalRangeForTimeRange(range: IRange<InternalHorzScaleItem>): LogicalRange {
		return {
			from: ensureNotNull(this.timeToIndex(range.from, true)) as number as Logical,
			to: ensureNotNull(this.timeToIndex(range.to, true)) as number as Logical,
		};
	}

	public width(): number {
		return this._width;
	}

	public setWidth(newWidth: number): void {
		if (!isFinite(newWidth) || newWidth <= 0) {
			return;
		}

		if (this._width === newWidth) {
			return;
		}

		// when we change the width and we need to correct visible range because of fixing left edge
		// we need to check the previous visible range rather than the new one
		// because it might be updated by changing width, bar spacing, etc
		// but we need to try to keep the same range
		const previousVisibleRange = this.visibleLogicalRange();
		// With slot widths the range's left edge carries rounding error, so compare against the clamp value.
		const leftEdgePinned = previousVisibleRange !== null && (this._slots === null
			? previousVisibleRange.left() <= 0
			: this._isPinnedToMinRightOffset());

		const oldWidth = this._width;
		this._width = newWidth;
		this._visibleRangeInvalidated = true;

		if (this._options.lockVisibleTimeRangeOnResize && oldWidth !== 0) {
			// recalculate bar spacing
			const newBarSpacing = this._barSpacing * newWidth / oldWidth;
			this._barSpacing = newBarSpacing;
		}

		// if time scale is scrolled to the end of data and we have fixed right edge
		// keep left edge instead of right
		// we need it to avoid "shaking" if the last bar visibility affects time scale width
		if (this._options.fixLeftEdge) {
			// note that logical left range means not the middle of a bar (it's the left border)
			if (leftEdgePinned) {
				const delta = oldWidth - newWidth;
				// reduce  _rightOffset means move right
				// we could move more than required - this will be fixed by _correctOffset()
				this._rightOffset -= Math.round(delta / this._barSpacing) + 1;
				this._visibleRangeInvalidated = true;
			}
		}

		// updating bar spacing should be first because right offset depends on it
		if (this._slots === null) {
			this._correctBarSpacing();
		} else {
			// the fixed-edge minimum spacing depends on the slots, so the conflation factor follows it
			this._setBarSpacing(this._barSpacing);
		}
		this._correctOffset();
	}

	public indexToCoordinate(index: TimePointIndex): Coordinate {
		if (this.isEmpty() || !isInteger(index)) {
			return 0 as Coordinate;
		}

		if (this._slots !== null) {
			return this._slotToCoordinate(this._slots.center(index), this._rightEdgeSlot(this._slots));
		}

		const baseIndex = this.baseIndex();
		const deltaFromRight = baseIndex + this._rightOffset - index;
		const coordinate = this._width - (deltaFromRight + 0.5) * this._barSpacing - 1;
		return coordinate as Coordinate;
	}

	public indexesToCoordinates<T extends TimedValue>(points: T[], visibleRange?: SeriesItemsIndexesRange): void {
		const baseIndex = this.baseIndex();
		const indexFrom = (visibleRange === undefined) ? 0 : visibleRange.from;
		const indexTo = (visibleRange === undefined) ? points.length : visibleRange.to;

		const slots = this._slots;
		if (slots !== null) {
			const rightEdgeSlot = this._rightEdgeSlot(slots);
			for (let i = indexFrom; i < indexTo; i++) {
				points[i].x = this._slotToCoordinate(slots.center(points[i].time), rightEdgeSlot);
			}
			return;
		}

		for (let i = indexFrom; i < indexTo; i++) {
			const index = points[i].time;
			const deltaFromRight = baseIndex + this._rightOffset - index;
			const coordinate = this._width - (deltaFromRight + 0.5) * this._barSpacing - 1;
			points[i].x = coordinate as Coordinate;
		}
	}

	public coordinateToIndex(x: Coordinate, considerIgnoreWhitespace?: boolean): TimePointIndex {
		const index = Math.ceil(this._coordinateToFloatIndex(x)) as TimePointIndex;
		if (
			!considerIgnoreWhitespace ||
			!this._options.ignoreWhitespaceIndices ||
			this._shouldConsiderIndex(index)
		) {
			return index;
		}
		return this._slots === null
			? this._findNearestIndexWithData(index)
			: this._findNearestSlotWithData(index, x);
	}

	/** Sets the right offset in bars. */
	public setRightOffset(offset: number): void {
		this._applySlotRightOffset(this._slotOffsetForBars(offset));
		this._emptyScaleOffsetInBars = true;
	}

	/** Sets the right offset in default-width slots, the unit kinetic scrolling and pixel offsets use. */
	public setSlotRightOffset(slotOffset: number): void {
		this._applySlotRightOffset(slotOffset);
		this._emptyScaleOffsetInBars = false;
	}

	/** Applies a frame of scrollToOffsetAnimated(), which keeps the unit the animation started with. */
	public setAnimatedRightOffset(position: number): void {
		this._applySlotRightOffset(position);
	}

	/**
	 * The right offset in default-width slots, i.e. in pixels divided by bar spacing.
	 * Equal to `rightOffset()` without slot widths.
	 */
	public slotRightOffset(): number {
		return this._rightOffset;
	}

	/**
	 * Shifts the right offset to compensate for `delta` bars being appended or replaced to the right
	 * so that the visible range stays in place.
	 *
	 * @returns The shift in default-width slots, for a running animation.
	 */
	public shiftRightOffset(delta: number): number {
		const nextIndex = this.baseIndex() + 1;
		const slots = this._slots;
		const slotShift = slots === null ? delta : slots.start(nextIndex) - slots.start(nextIndex - delta);
		this._compensateRightOffset(slotShift, slots === null);
		return slotShift;
	}

	/**
	 * The right offset plus every compensation applied by {@link shiftRightOffset}.
	 * Unlike `rightOffset()` it does not change when bars appended during a drag are compensated,
	 * and unlike `baseIndex() + rightOffset()` it does not change when older bars are prepended
	 * or when the visible range is shifted for a new bar, so it only moves when the view itself moves.
	 * Used to sample the velocity of a scroll gesture for kinetic scrolling.
	 */
	public kineticScrollPosition(): number {
		return this._rightOffset + this._appendCompensation;
	}

	public slotLayout(): SlotLayout | null {
		return this._slots;
	}

	/** Width in pixels of the slot at `index`. */
	public slotWidth(index: TimePointIndex): number {
		return this._slots === null ? this._barSpacing : this._barSpacing * this._slots.width(index);
	}

	/** Replaces every stored slot width. */
	public setSlotWidths(widths: readonly InternalSlotWidth[]): void {
		this._storeSlotWidths(widths, true);
	}

	/** Adds or replaces the slot widths for the given times, keeping all others. */
	public updateSlotWidths(widths: readonly InternalSlotWidth[]): void {
		this._storeSlotWidths(widths, false);
	}

	public barSpacing(): number {
		return this._barSpacing;
	}

	public setBarSpacing(newBarSpacing: number): void {
		const oldBarSpacing = this._barSpacing;
		this._setBarSpacing(newBarSpacing);
		if (this._options.rightOffsetPixels !== undefined && oldBarSpacing !== 0) {
			// when in pixel mode, zooming should keep the pixel offset, so we need to
			// recalculate the bar offset.
			const newRightOffset = this._rightOffset * oldBarSpacing / this._barSpacing;
			this._rightOffset = newRightOffset;
		}

		// do not allow scroll out of visible bars
		this._correctOffset();

		this._model.recalculateAllPanes();
		this._model.lightUpdate();
	}

	/** The right offset in bars. */
	public rightOffset(): number {
		return this._barsForSlotOffset(this._rightOffset);
	}

	// eslint-disable-next-line complexity
	public marks(): TimeMark[] | null {
		if (this.isEmpty()) {
			return null;
		}

		if (this._timeMarksCache !== null) {
			return this._timeMarksCache;
		}

		const spacing = this._barSpacing;
		const fontSize = this._model.options()['layout'].fontSize;

		const pixelsPer8Characters = (fontSize + 4) * 5;
		const pixelsPerCharacter = pixelsPer8Characters / defaultTickMarkMaxCharacterLength;
		const maxLabelWidth = pixelsPerCharacter * (this._options.tickMarkMaxCharacterLength || defaultTickMarkMaxCharacterLength);
		const indexPerLabel = Math.round(maxLabelWidth / spacing);

		const visibleBars = ensureNotNull(this.visibleStrictRange());

		const firstBar = Math.max(visibleBars.left(), visibleBars.left() - indexPerLabel);
		const lastBar = Math.max(visibleBars.right(), visibleBars.right() - indexPerLabel);

		const items = this._tickMarks.build(
			spacing,
			maxLabelWidth,
			this._options.ignoreWhitespaceIndices,
			this._indicesWithData,
			this._indicesWithDataUpdateId,
			this._slots
		);

		// according to indexPerLabel value this value means "earliest index which _might be_ used as the second label on time scale"
		const earliestIndexOfSecondLabel = (this._firstIndex() as number) + indexPerLabel;

		// according to indexPerLabel value this value means "earliest index which _might be_ used as the second last label on time scale"
		const indexOfSecondLastLabel = (this._lastIndex() as number) - indexPerLabel;

		const isAllScalingAndScrollingDisabled = this._isAllScalingAndScrollingDisabled();
		const isLeftEdgeFixed = this._options.fixLeftEdge || isAllScalingAndScrollingDisabled;
		const isRightEdgeFixed = this._options.fixRightEdge || isAllScalingAndScrollingDisabled;

		let targetIndex = 0;
		for (const tm of items) {
			if (!(firstBar <= tm.index && tm.index <= lastBar)) {
				continue;
			}

			let label: TimeMark;
			if (targetIndex < this._labels.length) {
				label = this._labels[targetIndex];
				label.coord = this.indexToCoordinate(tm.index);
				label.label = this._formatLabel(tm);
				label.weight = tm.weight;
			} else {
				label = {
					needAlignCoordinate: false,
					coord: this.indexToCoordinate(tm.index),
					label: this._formatLabel(tm),
					weight: tm.weight,
				};

				this._labels.push(label);
			}

			if (this._barSpacing > (maxLabelWidth / 2) && !isAllScalingAndScrollingDisabled) {
				// if there is enough space then let's show all tick marks as usual
				label.needAlignCoordinate = false;
			} else {
				// if a user is able to scroll after a tick mark then show it as usual, otherwise the coordinate might be aligned
				// if the index is for the second (last) label or later (earlier) then most likely this label might be displayed without correcting the coordinate
				label.needAlignCoordinate = (isLeftEdgeFixed && tm.index <= earliestIndexOfSecondLabel) || (isRightEdgeFixed && tm.index >= indexOfSecondLastLabel);
			}

			targetIndex++;
		}
		this._labels.length = targetIndex;

		this._timeMarksCache = this._labels;

		return this._labels;
	}

	public restoreDefault(): void {
		this._visibleRangeInvalidated = true;

		this.setBarSpacing(this._options.barSpacing);

		if (this._options.rightOffsetPixels !== undefined) {
			this.setSlotRightOffset(this._options.rightOffsetPixels / this.barSpacing());
		} else {
			this.setRightOffset(this._options.rightOffset);
		}
	}

	public setBaseIndex(baseIndex: TimePointIndex | null): void {
		this._visibleRangeInvalidated = true;
		const slotOffsetBefore = this._rightOffset;
		// update() records the bar offset when the points change; a base index can also move over unchanged points
		const barOffsetBefore = this._barOffsetBeforeUpdate ?? (this._baseIndexOrNull === null ? null : this.rightOffset());
		this._barOffsetBeforeUpdate = null;
		if (baseIndex === null && barOffsetBefore !== null) {
			if (barOffsetBefore < 0) {
				// A scrolled-back offset counts bars again once the slots under it are gone.
				this._rightOffset = barOffsetBefore;
			}
			// A gap past the last bar stays as it is, in slots.
			this._emptyScaleOffsetInBars = false;
		}
		this._baseIndexOrNull = baseIndex;
		if (baseIndex !== null && this._slots !== null) {
			this._rightOffset = this._slotOffsetOnBaseIndex(barOffsetBefore);
		}
		this._shiftTransitions(slotOffsetBefore - this._rightOffset);
		if (this._slots !== null) {
			this._refreshSlotBarSpacing();
		}
		this._correctOffset();

		this._doFixLeftEdge();
		this._keepKineticSample(slotOffsetBefore);
	}

	/**
	 * Sets a base index that moved `delta` bars to the right without moving the view.
	 *
	 * @returns The shift in default-width slots, for a running animation.
	 */
	public advanceBaseIndex(baseIndex: TimePointIndex, delta: number): number {
		const slots = this._slots;
		if (slots === null) {
			// apply the new base index first so that the shifted offset is clamped against it
			this.setBaseIndex(baseIndex);
			return this.shiftRightOffset(delta);
		}

		const barOffsetBefore = this._barOffsetBeforeUpdate ?? this.rightOffset();
		this._barOffsetBeforeUpdate = null;
		this._visibleRangeInvalidated = true;
		this._baseIndexOrNull = baseIndex;
		this._refreshSlotBarSpacing();
		// A scrolled-back view keeps the logical index at the pane's right edge, as without widths.
		// With the gap past the last bar in view, the edge stays where it is: shift by the slots of the `delta` new last bars.
		// One clamp follows, because the offset limits depend on the widths of the new last bars.
		const slotShift = barOffsetBefore < 0
			? this._slotShiftToBars(barOffsetBefore - delta)
			: slots.start(baseIndex + 1) - slots.start(baseIndex + 1 - delta);
		this._compensateRightOffset(slotShift);
		this._doFixLeftEdge();
		return slotShift;
	}

	/**
	 * Zoom in/out the scale around a `zoomPoint` on `scale` value.
	 *
	 * @param zoomPoint - X coordinate of the point to apply the zoom.
	 * If `rightBarStaysOnScroll` option is disabled, then will be used to restore right offset.
	 * @param scale - Zoom value (in 1/10 parts of current bar spacing).
	 * Negative value means zoom out, positive - zoom in.
	 */
	public zoom(zoomPoint: Coordinate, scale: number): void {
		const floatIndexAtZoomPoint = this._coordinateToFloatIndex(zoomPoint);
		const logicalAnchor = this._slots === null
			? floatIndexAtZoomPoint + 0.5
			: this._slots.slotToLogical(this._slotAt(this._slots, zoomPoint));

		const barSpacing = this.barSpacing();
		const newBarSpacing = barSpacing + scale * (barSpacing / 10);

		// zoom in/out bar spacing
		this.setBarSpacing(newBarSpacing);

		if (!this._options.rightBarStaysOnScroll) {
			// and then correct right offset to move index under zoomPoint back to its coordinate
			// a range listener can change the widths while the bar spacing is being set
			if (this._slots === null) {
				this.setRightOffset(this.rightOffset() + (floatIndexAtZoomPoint - this._coordinateToFloatIndex(zoomPoint)));
			} else {
				this._applySlotRightOffset(this._rightOffset + this._slots.logicalToSlot(logicalAnchor) - this._slotAt(this._slots, zoomPoint));
			}
		}
	}

	public startScale(x: Coordinate): void {
		if (this._scrollStartPoint) {
			this.endScroll();
		}

		if (this._scaleStartPoint !== null || this._commonTransitionStartState !== null) {
			return;
		}

		if (this.isEmpty()) {
			return;
		}

		this._scaleStartPoint = x;
		this._saveCommonTransitionsStartState();
	}

	public scaleTo(x: Coordinate): void {
		if (this._commonTransitionStartState === null) {
			return;
		}

		const startLengthFromRight = clamp(this._width - x, 0, this._width);
		const currentLengthFromRight = clamp(this._width - ensureNotNull(this._scaleStartPoint), 0, this._width);
		if (startLengthFromRight === 0 || currentLengthFromRight === 0) {
			return;
		}

		this.setBarSpacing(
			this._commonTransitionStartState.barSpacing * startLengthFromRight / currentLengthFromRight
		);
	}

	public endScale(): void {
		if (this._scaleStartPoint === null) {
			return;
		}

		this._scaleStartPoint = null;
		this._clearCommonTransitionsStartState();
	}

	public startScroll(x: Coordinate): void {
		if (this._scrollStartPoint !== null || this._commonTransitionStartState !== null) {
			return;
		}

		if (this.isEmpty()) {
			return;
		}

		this._scrollStartPoint = x;
		this._saveCommonTransitionsStartState();
	}

	public scrollTo(x: Coordinate): void {
		if (this._scrollStartPoint === null) {
			return;
		}

		const shiftInLogical = (this._scrollStartPoint - x) / this.barSpacing();
		this._rightOffset = ensureNotNull(this._commonTransitionStartState).rightOffset + shiftInLogical;
		this._visibleRangeInvalidated = true;

		// do not allow scroll out of visible bars
		this._correctOffset();
	}

	public endScroll(): void {
		if (this._scrollStartPoint === null) {
			return;
		}

		this._scrollStartPoint = null;
		this._clearCommonTransitionsStartState();
	}

	public scrollToRealTime(): void {
		this.scrollToOffsetAnimated(this._options.rightOffset);
	}

	public scrollToOffsetAnimated(offset: number, animationDuration: number = Constants.DefaultAnimationDuration): void {
		if (!isFinite(offset)) {
			throw new RangeError('offset is required and must be finite number');
		}

		if (!isFinite(animationDuration) || animationDuration <= 0) {
			throw new RangeError('animationDuration (optional) must be finite positive number');
		}

		// animate in slot units so the speed in pixels is uniform
		let source = this._rightOffset;
		let target = this._slotOffsetForBars(offset);
		let lastProgress = 0;
		let hadSlots = this._slots !== null;
		const animationStart = performance.now();

		this._model.setTimeScaleAnimation({
			finished: (time: number) => (time - animationStart) / animationDuration >= 1,
			getPosition: (time: number) => {
				// the first frame's timestamp can be earlier than the animation start, so don't move backwards
				const animationProgress = Math.max(0, (time - animationStart) / animationDuration);
				const finishAnimation = animationProgress >= 1;
				const newTarget = this._slotOffsetForBars(offset);
				if (newTarget !== target) {
					// a slot layout change moved the target; rebase the source so the last frame's position holds
					source += (target - newTarget) * lastProgress / (1 - lastProgress);
					target = newTarget;
				}
				lastProgress = animationProgress;
				if (finishAnimation) {
					// the frame that applies the target leaves an offset given in bars
					this._emptyScaleOffsetInBars = true;
				}
				return finishAnimation ? target : source + (target - source) * animationProgress;
			},
			shift: (delta: number) => {
				// A slot layout change, clearing the widths included, moves the target as well,
				// by an amount measured at the last applied frame.
				const slotTimed = hadSlots || this._slots !== null;
				hadSlots = this._slots !== null;
				const progress = slotTimed ? lastProgress : (performance.now() - animationStart) / animationDuration;
				if (progress < 1) {
					const newTarget = this._slotOffsetForBars(offset);
					source += ((target - newTarget) * progress - delta) / (1 - progress);
					target = newTarget;
				}
			},
		});
	}

	public update(newPoints: readonly TimeScalePoint[], firstChangedPointIndex: number): void {
		if (this._slots !== null) {
			// Slot widths move with the points while the base index is stale until setBaseIndex() follows.
			// Settle the range first, so nothing reads or clamps a viewport of new slots under the old base.
			this._updateVisibleRange();
		}
		// settling the range notifies listeners, and a listener may have cleared the widths
		if (this._slots !== null) {
			if (this._baseIndexOrNull !== null) {
				this._barOffsetBeforeUpdate ??= this.rightOffset();
			}
			this._points = newPoints;
			this._tickMarks.setTimeScalePoints(newPoints, firstChangedPointIndex);
			this._syncSlotLayout(firstChangedPointIndex);
			return;
		}

		this._visibleRangeInvalidated = true;

		this._points = newPoints;
		this._tickMarks.setTimeScalePoints(newPoints, firstChangedPointIndex);
		this._correctOffset();
	}

	public visibleBarsChanged(): ISubscription {
		return this._visibleBarsChanged;
	}

	public logicalRangeChanged(): ISubscription {
		return this._logicalRangeChanged;
	}

	public optionsApplied(): ISubscription {
		return this._optionsApplied;
	}

	public baseIndex(): TimePointIndex {
		// null is used to known that baseIndex is not set yet
		// so in methods which should known whether it is set or not
		// we should check field `_baseIndexOrNull` instead of getter `baseIndex()`
		// see minRightOffset for example
		return this._baseIndexOrNull || 0 as TimePointIndex;
	}

	public setVisibleRange(range: RangeImpl<TimePointIndex>, applyDefaultOffset?: boolean): void {
		const slots = this._slots;
		const length = slots === null
			? range.count()
			: slots.logicalToSlot(range.right() + 0.5) - slots.logicalToSlot(range.left() - 0.5);
		const pixelOffset = (applyDefaultOffset && this._options.rightOffsetPixels) || 0;
		this._setBarSpacing((this._width - pixelOffset) / length);
		this._rightOffset = this._slotOffsetForBars(range.right() - this.baseIndex());
		if (applyDefaultOffset) {
			this._rightOffset = pixelOffset
				? pixelOffset / this.barSpacing()
				: this._slotOffsetForBars(this._options.rightOffset);
		}
		this._emptyScaleOffsetInBars = pixelOffset === 0;
		this._correctOffset();
		this._visibleRangeInvalidated = true;
		this._model.recalculateAllPanes();
		this._model.lightUpdate();
	}

	public fitContent(): void {
		const first = this._firstIndex();
		const last = this._lastIndex();
		if (first === null || last === null) {
			return;
		}

		// If we are not using rightOffsetPixels then we should include the user defined rightOffset
		// in the Range so that the bar scaling considers the space required for the offset.
		const rightOffsetBars = (!this._options.rightOffsetPixels && this._options.rightOffset) || 0;
		this.setVisibleRange(new RangeImpl(first, last + rightOffsetBars as TimePointIndex), true);
	}

	public setLogicalRange(range: LogicalRange): void {
		const barRange = new RangeImpl(
			range.from as number as TimePointIndex,
			range.to as number as TimePointIndex
		);
		this.setVisibleRange(barRange);
	}

	public formatDateTime(timeScalePoint: TimeScalePoint): string {
		if (this._localizationOptions.timeFormatter != null) {
			return this._localizationOptions.timeFormatter(timeScalePoint.originalTime as HorzScaleItem);
		}

		return this._horzScaleBehavior.formatHorzItem(timeScalePoint.time);
	}

	public recalculateIndicesWithData(): void {
		if (!this._options.ignoreWhitespaceIndices) {
			return;
		}
		this._indicesWithData.clear();
		const series = this._model.serieses();
		for (const s of series) {
			for (const index of s.fulfilledIndices()) {
				this._indicesWithData.set(index, true);
			}
		}
		this._indicesWithDataUpdateId++;
	}

	/**
	 * Returns the current data conflation factor.
	 * Factor \> 1 means data points should be conflated for performance.
	 */
	public conflationFactor(): number {
		return this._conflationFactor;
	}

	/**
	 * Provides an array of possible conflations factors based on the current
	 * minBarSpacing setting for the chart.
	 * @returns Arrays of conflation factors (number of bars to merge)
	 */
	public possibleConflationFactors(): number[] {
		const devicePixelRatio = window.devicePixelRatio || 1;
		const conflationThreshold = 1.0 / devicePixelRatio;
		const minBarSpacing = this._options.minBarSpacing;

		if (minBarSpacing >= conflationThreshold) {
			return [1];
		}

		// Return all power-of-2 conflation levels that might be used
		const factors = [1];
		let currentLevel = 2;
		const maxLevel = 512;

		while (currentLevel <= maxLevel) {
			const levelThreshold = conflationThreshold / currentLevel;
			if (minBarSpacing < levelThreshold) {
				factors.push(currentLevel);
			}
			currentLevel *= 2;
		}

		return factors;
	}

	private _isAllScalingAndScrollingDisabled(): boolean {
		const handleScroll = this._model.options()['handleScroll'];
		const handleScale = this._model.options()['handleScale'];
		return !handleScroll.horzTouchDrag
			&& !handleScroll.mouseWheel
			&& !handleScroll.pressedMouseMove
			&& !handleScroll.vertTouchDrag
			&& !handleScale.axisDoubleClickReset.time
			&& !handleScale.axisPressedMouseMove.time
			&& !handleScale.mouseWheel
			&& !handleScale.pinch;
	}

	private _firstIndex(): TimePointIndex | null {
		return this._points.length === 0 ? null : 0 as TimePointIndex;
	}

	private _lastIndex(): TimePointIndex | null {
		return this._points.length === 0 ? null : (this._points.length - 1) as TimePointIndex;
	}

	private _rightOffsetForCoordinate(x: Coordinate): number {
		return (this._width - 1 - x) / this._barSpacing;
	}

	private _coordinateToFloatIndex(x: Coordinate): number {
		const deltaFromRight = this._rightOffsetForCoordinate(x);
		const baseIndex = this.baseIndex();
		// bar i spans float indices (i - 1, i], so ceil() finds the bar under x
		const index = this._slots === null
			? baseIndex + this._rightOffset - deltaFromRight
			: this._slots.slotToLogical(this._slotAt(this._slots, x)) - 0.5;

		// JavaScript uses very strange rounding
		// we need rounding to avoid problems with calculation errors
		return Math.round(index * 1000000) / 1000000;
	}

	private _isPinnedToMinRightOffset(): boolean {
		const minOffset = this._minRightOffset();
		return minOffset !== null
			&& this._rightOffset - minOffset <= pinnedLeftEdgeRelativeTolerance * Math.max(1, Math.abs(minOffset));
	}

	private _applySlotRightOffset(slotOffset: number): void {
		this._visibleRangeInvalidated = true;
		this._rightOffset = slotOffset;
		this._correctOffset();
		this._model.recalculateAllPanes();
		this._model.lightUpdate();
	}

	/** Slot-unit position of the right edge of the pane. */
	private _rightEdgeSlot(slots: SlotLayout): number {
		return slots.start(this.baseIndex() + 1) + this._rightOffset;
	}

	/** Slot-unit position under coordinate `x`. */
	private _slotAt(slots: SlotLayout, x: Coordinate): number {
		return this._rightEdgeSlot(slots) - this._rightOffsetForCoordinate(x);
	}

	private _slotToCoordinate(slot: number, rightEdgeSlot: number): Coordinate {
		return this._width - 1 - (rightEdgeSlot - slot) * this._barSpacing as Coordinate;
	}

	/** Converts a right offset in bars to default-width slots. */
	private _slotOffsetForBars(bars: number): number {
		const slots = this._slots;
		// An offset is not finite between a fit at width 0 and the first sizing, which clamps it; it has no slot to map to.
		if (slots === null || !Number.isFinite(bars)) {
			return bars;
		}
		const baseIndex = this.baseIndex();
		return slots.logicalToSlot(baseIndex + bars + 0.5) - slots.start(baseIndex + 1);
	}

	/**
	 * Re-clamps the bar spacing after the slots changed: the fixed-edge minimum depends on them, and the conflation factor
	 * follows the spacing. Not without points or before the first sizing, where there is nothing to clamp against.
	 */
	private _refreshSlotBarSpacing(): void {
		if (this._width !== 0 && this._points.length !== 0) {
			this._setBarSpacing(this._barSpacing);
		}
	}

	/** How many slots lower the right offset must go to sit `bars` bars from the base; 0 while the offset is not finite. */
	private _slotShiftToBars(bars: number): number {
		const slotShift = this._rightOffset - this._slotOffsetForBars(bars);
		return Number.isFinite(slotShift) ? slotShift : 0;
	}

	/** Converts a right offset in default-width slots to bars. */
	private _barsForSlotOffset(slotOffset: number): number {
		const slots = this._slots;
		if (slots === null || !Number.isFinite(slotOffset)) {
			return slotOffset;
		}
		const baseIndex = this.baseIndex();
		return slots.slotToLogical(slots.start(baseIndex + 1) + slotOffset) - 0.5 - baseIndex;
	}

	/**
	 * The right offset in slots under a base index that was just set, with slot widths.
	 *
	 * @param barOffsetBefore - The offset in bars under the previous base index, null if there was none.
	 */
	private _slotOffsetOnBaseIndex(barOffsetBefore: number | null): number {
		if (barOffsetBefore === null) {
			// until now the offset had no slots under it
			return this._emptyScaleOffsetInBars || this._rightOffset < 0
				? this._slotOffsetForBars(this._rightOffset)
				: this._rightOffset;
		}
		// A scrolled-back offset keeps its bar count from the new base, as without widths; a gap past the last bar stays.
		return barOffsetBefore < 0 ? this._slotOffsetForBars(barOffsetBefore) : this._rightOffset;
	}

	/**
	 * With slot widths, keeps the kinetic sample where it was when a layout change moved or clamped the offset,
	 * so a release does not fling by that amount. The offset is not finite before the first sizing.
	 */
	private _keepKineticSample(slotOffsetBefore: number): void {
		const applied = slotOffsetBefore - this._rightOffset;
		// samples are only taken during a drag
		if (this._slots !== null && this._commonTransitionStartState !== null && Number.isFinite(applied)) {
			this._appendCompensation += applied;
		}
	}

	/** With slot widths, tells a drag and an animation that the offset was re-expressed `slotShift` slots lower. */
	private _shiftTransitions(slotShift: number): void {
		if (this._slots === null || slotShift === 0 || !Number.isFinite(slotShift)) {
			return;
		}
		if (this._commonTransitionStartState !== null) {
			this._commonTransitionStartState.rightOffset -= slotShift;
		}
		this._model.shiftTimeScaleAnimation(slotShift);
	}

	/**
	 * Moves the right offset `slotShift` slots to the left, along with a drag in progress and the kinetic sample.
	 * A drag and an animation take the requested shift, not the clamped one, so they stay anchored once back in range.
	 */
	private _compensateRightOffset(slotShift: number, startedAsUniformAppend: boolean = false): void {
		if (this._commonTransitionStartState !== null) {
			this._commonTransitionStartState.rightOffset -= slotShift;
		}

		const rightOffsetBefore = this._rightOffset;
		const compensationBefore = this._appendCompensation;
		this._applySlotRightOffset(rightOffsetBefore - slotShift);
		if (startedAsUniformAppend && this._slots === null) {
			this._appendCompensation += rightOffsetBefore - this._rightOffset;
			return;
		}
		// The final offset includes any nested width changes made by listeners.
		// not finite while the offset awaits its first clamp
		const applied = rightOffsetBefore - this._rightOffset;
		if (Number.isFinite(applied)) {
			this._appendCompensation = compensationBefore + applied;
		}
	}

	private _storeSlotWidths(widths: readonly InternalSlotWidth[], replaceAll: boolean): void {
		// validate everything first so a bad entry leaves the stored widths untouched
		const updates = new Map<InternalHorzScaleItemKey, number>();
		for (const { time, width } of widths) {
			updates.set(this._slotWidthKey(time), normalizeSlotWidth(width));
		}
		if (replaceAll) {
			for (const key of this._slotWidthByKey.keys()) {
				if (!updates.has(key)) {
					updates.set(key, defaultSlotWidth);
				}
			}
		}

		const firstChangedIndex = this._applySlotWidths(updates);
		if (firstChangedIndex === null) {
			return;
		}

		// With the last bar's right edge in view the gap to it is kept, as when following new bars.
		// Otherwise the bars at the pane's right edge stay where they are.
		const barsToKeep = this._rightOffset < 0 ? this.rightOffset() : null;
		this._syncSlotLayout(firstChangedIndex);
		this._visibleRangeInvalidated = true;
		this._resetTimeMarksCache();
		const slotShift = barsToKeep === null ? 0 : this._slotShiftToBars(barsToKeep);
		if (this._width === 0) {
			// no viewport to keep yet; the first setWidth() validates spacing and offset
			this._rightOffset -= slotShift;
			return;
		}
		this._refreshSlotBarSpacing();
		// a range listener can start an animation at the compensated offset
		this._model.shiftTimeScaleAnimation(slotShift);
		this._compensateRightOffset(slotShift);
	}

	private _applySlotWidths(updates: ReadonlyMap<InternalHorzScaleItemKey, number>): number | null {
		const pointBeforeKey = (point: TimeScalePoint, key: InternalHorzScaleItemKey): boolean => this._horzScaleBehavior.key(point.time) < key;
		let changed = false;
		let firstChangedIndex = this._points.length;
		for (const [key, width] of updates) {
			if (width === (this._slotWidthByKey.get(key) ?? defaultSlotWidth)) {
				continue;
			}
			changed = true;
			if (width === defaultSlotWidth) {
				this._slotWidthByKey.delete(key);
			} else {
				this._slotWidthByKey.set(key, width);
			}
			const index = lowerBound(this._points, key, pointBeforeKey, 0, firstChangedIndex);
			if (index < firstChangedIndex && this._horzScaleBehavior.key(this._points[index].time) === key) {
				firstChangedIndex = index;
			}
		}
		return changed ? firstChangedIndex : null;
	}

	private _slotWidthKey(time: InternalHorzScaleItem): InternalHorzScaleItemKey {
		const key = this._horzScaleBehavior.key(time);
		if (!Number.isFinite(key)) {
			throw new RangeError('slot width time must be a valid time');
		}
		return key;
	}

	private _syncSlotLayout(firstChangedIndex: number): void {
		if (this._slotWidthByKey.size === 0) {
			this._slots = null;
			return;
		}
		if (this._slots === null) {
			this._slots = new SlotLayout();
			firstChangedIndex = 0;
		} else if (this._points.length < this._slots.count()) {
			// a removal can report a first changed index after the removed point, so do not trust it
			firstChangedIndex = 0;
		}
		this._slots.update(this._points.length, firstChangedIndex, (index: number) =>
			this._slotWidthByKey.get(this._horzScaleBehavior.key(this._points[index].time)) ?? defaultSlotWidth
		);
	}

	private _setBarSpacing(newBarSpacing: number): void {
		const oldBarSpacing = this._barSpacing;
		this._barSpacing = newBarSpacing;
		this._correctBarSpacing();

		// this._barSpacing might be changed in _correctBarSpacing
		if (oldBarSpacing !== this._barSpacing) {
			this._visibleRangeInvalidated = true;
			this._resetTimeMarksCache();
			this._updateConflationFactor();
		}
	}

	private _updateVisibleRange(): void {
		if (!this._visibleRangeInvalidated) {
			return;
		}

		this._visibleRangeInvalidated = false;

		if (this.isEmpty()) {
			this._setVisibleRange(TimeScaleVisibleRange.invalid());
			return;
		}

		const baseIndex = this.baseIndex();
		const newBarsLength = this._width / this._barSpacing;
		let rightBorder = this._rightOffset + baseIndex;
		let leftBorder = rightBorder - newBarsLength + 1;
		if (this._slots !== null) {
			const rightEdge = this._rightEdgeSlot(this._slots);
			leftBorder = this._slots.slotToLogical(rightEdge - newBarsLength) + 0.5;
			rightBorder = this._slots.slotToLogical(rightEdge) - 0.5;
			if (leftBorder > rightBorder) {
				// A viewport less than one logical slot wide still includes the slots it intersects.
				leftBorder = Math.floor(leftBorder);
				rightBorder = Math.ceil(rightBorder);
			}
		}

		const logicalRange = new RangeImpl(leftBorder as Logical, rightBorder as Logical);
		this._setVisibleRange(new TimeScaleVisibleRange(logicalRange));
	}

	private _correctBarSpacing(): void {
		const barSpacing = clamp(this._barSpacing, this._minBarSpacing(), this._maxBarSpacing());
		if (this._barSpacing !== barSpacing) {
			this._barSpacing = barSpacing;
			this._visibleRangeInvalidated = true;
		}
	}

	private _maxBarSpacing(): number {
		if (this._options.maxBarSpacing > 0) {
			// option takes precedance
			return this._options.maxBarSpacing;
		} else {
			// half of the width is default value for maximum bar spacing
			return this._width * 0.5;
		}
	}

	private _minBarSpacing(): number {
		// if both options are enabled then limit bar spacing so that zooming-out is not possible
		// if it would cause either the first or last points to move too far from an edge
		if (this._options.fixLeftEdge && this._options.fixRightEdge && this._points.length !== 0) {
			return this._width / (this._slots === null ? this._points.length : this._slots.start(this._points.length));
		}

		return this._options.minBarSpacing;
	}

	/**
	 * Updates the conflation factor based on current bar spacing using DPR-aware power-of-2 calculation with optional smoothing factor.
	 * The smoothing factor allows intentional over-conflation for smoother appearance in small charts and sparklines.
	 */
	private _updateConflationFactor(): void {
		if (!this._options.enableConflation) {
			this._conflationFactor = 1;
			return;
		}

		// Use DPR-aware threshold calculation with smoothing factor
		const devicePixelRatio = window.devicePixelRatio || 1;
		const smoothingFactor = this._options.conflationThresholdFactor ?? 1;
		const adjustedThreshold = (1.0 / devicePixelRatio) * smoothingFactor;

		if (this._barSpacing >= adjustedThreshold) {
			this._conflationFactor = 1;
			return;
		}

		// Calculate conflation level as power of 2
		const ratio = adjustedThreshold / this._barSpacing;
		const conflationLevel = Math.pow(2, Math.floor(Math.log2(ratio)));

		// Ensure we don't exceed maximum conflation level (512)
		this._conflationFactor = Math.min(conflationLevel, 512);
	}

	private _correctOffset(): void {
		// block scrolling of to past
		const minRightOffset = this._minRightOffset();
		if (minRightOffset !== null && this._rightOffset < minRightOffset) {
			this._rightOffset = minRightOffset;
			this._visibleRangeInvalidated = true;
		}

		// block scrolling of to future
		const maxRightOffset = this._maxRightOffset();
		if (this._rightOffset > maxRightOffset) {
			this._rightOffset = maxRightOffset;
			this._visibleRangeInvalidated = true;
		}
	}

	private _minRightOffset(): number | null {
		const firstIndex = this._firstIndex();
		const baseIndex = this._baseIndexOrNull;
		if (firstIndex === null || baseIndex === null) {
			return null;
		}

		const slots = this._slots;
		if (slots !== null) {
			// the uniform formula below, with bar counts replaced by the slots those bars occupy
			const paneSlots = this._width / this._barSpacing;
			const slotsEstimation = this._options.fixLeftEdge
				? paneSlots
				: Math.min(slots.start(Math.min(Constants.MinVisibleBarsCount, this._points.length)), paneSlots);
			return slotsEstimation - slots.start(baseIndex + 1);
		}

		const barsEstimation = this._options.fixLeftEdge
			? this._width / this._barSpacing
			: Math.min(Constants.MinVisibleBarsCount, this._points.length, this._width / this._barSpacing);

		return firstIndex - baseIndex - 1 + barsEstimation;
	}

	private _maxRightOffset(): number {
		if (this._options.fixRightEdge) {
			return 0;
		}

		const slots = this._slots;
		if (slots !== null) {
			const paneSlots = this._width / this._barSpacing;
			const nextIndex = this.baseIndex() + 1;
			const lastBarsSlots = slots.start(nextIndex) - slots.start(nextIndex - Math.min(Constants.MinVisibleBarsCount, this._points.length));
			return paneSlots - Math.min(lastBarsSlots, paneSlots);
		}

		return (this._width / this._barSpacing) - Math.min(Constants.MinVisibleBarsCount, this._points.length, this._width / this._barSpacing);
	}

	private _saveCommonTransitionsStartState(): void {
		this._commonTransitionStartState = {
			barSpacing: this.barSpacing(),
			rightOffset: this._rightOffset,
		};
	}

	private _clearCommonTransitionsStartState(): void {
		this._commonTransitionStartState = null;
	}

	private _formatLabel(tickMark: TickMark): string {
		let formatter = this._formattedByWeight.get(tickMark.weight);
		if (formatter === undefined) {
			formatter = new FormattedLabelsCache(
				(mark: TickMark) => {
					return this._formatLabelImpl(mark);
				},
				this._horzScaleBehavior);

			this._formattedByWeight.set(tickMark.weight, formatter);
		}

		return formatter.format(tickMark);
	}

	private _formatLabelImpl(tickMark: TickMark): string {
		return this._horzScaleBehavior.formatTickmark(tickMark, this._localizationOptions);
	}

	private _setVisibleRange(newVisibleRange: TimeScaleVisibleRange): void {
		const oldVisibleRange = this._visibleRange;
		this._visibleRange = newVisibleRange;

		if (!areRangesEqual(oldVisibleRange.strictRange(), this._visibleRange.strictRange())) {
			this._visibleBarsChanged.fire();
		}

		if (!areRangesEqual(oldVisibleRange.logicalRange(), this._visibleRange.logicalRange())) {
			this._logicalRangeChanged.fire();
		}

		// TODO: reset only coords in case when this._visibleBars has not been changed
		this._resetTimeMarksCache();
	}

	private _resetTimeMarksCache(): void {
		this._timeMarksCache = null;
	}

	private _invalidateTickMarks(): void {
		this._resetTimeMarksCache();
		this._formattedByWeight.clear();
	}

	private _updateDateTimeFormatter(): void {
		this._horzScaleBehavior.updateFormatter(this._localizationOptions);
	}

	private _doFixLeftEdge(): void {
		if (!this._options.fixLeftEdge) {
			return;
		}

		const firstIndex = this._firstIndex();
		if (firstIndex === null) {
			return;
		}

		const visibleRange = this.visibleStrictRange();
		if (visibleRange === null) {
			return;
		}

		const delta = visibleRange.left() - firstIndex;
		if (delta < 0) {
			// a bar count is not a distance with slot widths; the minimum offset pins the first bar exactly
			const leftEdgeOffset = this._slots === null
				? this._rightOffset - delta - 1
				: this._minRightOffset() ?? this._rightOffset;
			this._applySlotRightOffset(leftEdgeOffset);
		}

		this._correctBarSpacing();
	}

	private _doFixRightEdge(): void {
		this._correctOffset();

		this._correctBarSpacing();
	}

	private _shouldConsiderIndex(index: TimePointIndex): boolean {
		if (!this._options.ignoreWhitespaceIndices) {
			return true;
		}
		return this._indicesWithData.get(index) || false;
	}

	private _findNearestIndexWithData(x: TimePointIndex): TimePointIndex {
		const gen = testNearestIntegers(x);
		const maxIndex = this._lastIndex();
		while (maxIndex) {
			const index = gen.next().value as TimePointIndex;
			if (this._indicesWithData.get(index)) {
				return index;
			}
			if (index < 0 || index > maxIndex) {
				break;
			}
		}
		return x; // fallback to original index
	}

	/** With slot widths the nearest bar is the nearest in pixels, not in index distance. */
	private _findNearestSlotWithData(index: TimePointIndex, x: Coordinate): TimePointIndex {
		const count = this._points.length;
		if (index < 0 || index >= count) {
			return index;
		}
		let left = (index - 1) as TimePointIndex;
		let right = (index + 1) as TimePointIndex;
		// visit candidates in order of pixel distance, so the search stops at the nearest one
		while (left >= 0 || right < count) {
			const leftDistance = left >= 0 ? Math.abs(x - this.indexToCoordinate(left)) : Infinity;
			const rightDistance = right < count ? Math.abs(x - this.indexToCoordinate(right)) : Infinity;
			const candidate = leftDistance <= rightDistance ? left-- : right++;
			if (this._shouldConsiderIndex(candidate as TimePointIndex)) {
				return candidate as TimePointIndex;
			}
		}
		return index;
	}

	private _checkRightOffsetPixels(options: DeepPartial<HorzScaleOptions>): void {
		if (options.rightOffsetPixels !== undefined) {
			const newOffset = options.rightOffsetPixels / (options.barSpacing || this._barSpacing);
			this._model.setRightOffset(newOffset, true);
		}
	}
}

function* testNearestIntegers(num: number): Generator<number, number, unknown> {
	const rounded = Math.round(num);
	const isRoundedDown = rounded < num;
	let offset = 1;

	while (true) {
		if (isRoundedDown) {
			yield rounded + offset;
			yield rounded - offset;
		} else {
			yield rounded - offset;
			yield rounded + offset;
		}
		offset++;
	}
}
