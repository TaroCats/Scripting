`LinePlot` and `AreaPlot` use a JavaScript function to draw a smooth curve or area on iOS 18 and macOS 15 or later. SwiftUI Charts samples the function during layout.

The bridge wires the JS callback through `emitWidgetEventSync` (the same channel used for synchronous gesture / drop callbacks), so each sample is one JSCore round-trip.

> Earlier system versions log a warning and skip these marks.

---

## API — three forms

### 1. Single-variable `y = fn(x)`

```tsx
<LinePlot
  x="X"
  y="Y"
  domain={[0, Math.PI * 4]}        // optional
  fn={(x) => Math.sin(x)}
/>
```

* `domain` is optional. Omit to let the chart's visible x domain drive sampling.
* `fn(x: number) => number`. Return `NaN` / non-finite → SwiftUI Charts skips that sample.

### 2. Parametric `(x, y) = fn(t)`

```tsx
<LinePlot
  x="X" y="Y" t="t"
  domain={[0, Math.PI * 2]}        // required for parametric form
  fn={(t) => ({ x: Math.cos(t), y: Math.sin(t) })}
/>
```

* Bridge dispatches on the presence of `t`.
* `domain` is **required** here (the parametric form has no implicit visible-domain fallback).
* `fn` must return `{ x, y }`. Missing fields → that sample is dropped (NaN).

### 3. AreaPlot `(yStart, yEnd) = fn(x)`

```tsx
<AreaPlot
  x="X" yStart="lo" yEnd="hi"
  domain={[0, Math.PI * 4]}        // optional
  fn={(x) => ({ yStart: Math.sin(x) - 0.5, yEnd: Math.sin(x) + 0.5 })}
/>
```

* Fills the vertical band between `yStart` and `yEnd`. Common use: confidence band / envelope.

All three forms accept the standard `ChartMarkProps` (`foregroundStyle` / `opacity` / `lineStyle` / `interpolationMethod` / `accessibilityLabel` / ...) like any other mark — they're applied through the same `applyModifiers` path.

---

## Performance and correctness

* **Pure functions only.** SwiftUI Charts re-runs the closure on every chart layout. Calling `setState` or any other React state mutation inside `fn` triggers an infinite layout loop (same trap as `<ChartGesture>` / `<ChartOverlay>` / `<ChartPlotStyle>` closure bodies).
* **Each sample is a JSCore call (~5µs).** A 400-pixel-wide chart re-samples ≈ 400 times per layout, ≈ 2 ms. Fine for static / occasionally-updating charts; visible jank on continuous scroll / pinch / per-frame state updates.
* **Sampling after state changes.** When a component rebuilds, its function plots sample the current function. Keep unrelated state outside the chart component to avoid extra sampling.
* **Errors / non-finite.** Throwing inside `fn`, returning `undefined`, or returning `NaN` / `Infinity` → bridge substitutes `Double.nan` and SwiftUI Charts skips that sample. Don't rely on this for control flow; design `fn` to be total over its domain.
* **`@Sendable` thread.** SwiftUI Charts marks the closure `@Sendable`; in practice it's invoked on the main thread (where JSContext lives). The bridge `assert`s this. If a future SDK version starts dispatching off-main, the assert will catch it.

---

## See also

* `ChartGesture` — for closures driven by user gestures (pure-body rule applies the same way).
* `ChartPlotStyle` — another reader-style mark child whose closure is repeatedly evaluated.
