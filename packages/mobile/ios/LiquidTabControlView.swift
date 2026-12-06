import ExpoModulesCore
import UIKit

public struct LiquidTabItemRecord: Record {
  public init() {}
  @Field var id: String = ""
  @Field var label: String = ""
  @Field var icon: String = ""
  @Field var activeIcon: String = ""
}

/**
 * Frameless native UIKit Liquid Glass tab row matching ChatGPT's iOS 26/27 navigation bar:
 * - Zero background track at rest: crisp icons sit directly on the faded canvas with a subtle
 *   translucent pill behind only the active tab.
 * - On touch, tap, or horizontal scrub, a real `UIVisualEffectView(effect: UIGlassEffect(style: .clear))`
 *   loupe blooms behind the icons (native GPU optical refraction, specular rim & chromatic dispersion),
 *   driven by a 120Hz `CADisplayLink` damped spring with velocity-coupled liquid stretch and native
 *   selection haptics — zero JS gesture roundtrips.
 */
public final class LiquidTabControlView: ExpoView {
  private var items: [LiquidTabItemRecord] = []
  private var selectedIdx: Int = 0
  private var hoveredIdx: Int = 0
  private var colorScheme: String = "auto"

  private let restingPill = UIView()
  private var iconViews: [UIImageView] = []
  private var accessibilityButtons: [UIView] = []
  private let lensView = UIVisualEffectView(effect: nil)

  // 120Hz spring physics state (all in local view coordinates)
  private var displayLink: CADisplayLink?
  private var lastTimestamp: CFTimeInterval = 0
  private var posX: CGFloat = 0
  private var velX: CGFloat = 0
  private var targetX: CGFloat = 0
  private var smoothStretch: CGFloat = 0
  private var liftAmount: CGFloat = 0  // 0 = resting pill, 1 = lifted liquid loupe
  private var isLifted: Bool = false
  private var isTracking: Bool = false
  private var hasLaidOut: Bool = false

  // Touch & long-press tracking
  private var touchStartPoint: CGPoint = .zero
  private var didDrag: Bool = false
  private var didTriggerLongPress: Bool = false
  private var longPressTimer: Timer?
  private var settleDelayWork: DispatchWorkItem?
  private let selectionFeedback = UISelectionFeedbackGenerator()
  private let impactFeedback = UIImpactFeedbackGenerator(style: .medium)

  let onSelect = EventDispatcher()
  let onLongPress = EventDispatcher()

  public required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    clipsToBounds = false
    backgroundColor = .clear
    isMultipleTouchEnabled = false

    restingPill.isUserInteractionEnabled = false
    if #available(iOS 26.0, *) {
      restingPill.cornerConfiguration = .capsule()
    } else {
      restingPill.layer.cornerCurve = .continuous
    }
    addSubview(restingPill)

    lensView.isUserInteractionEnabled = false
    lensView.clipsToBounds = false
    if #available(iOS 26.0, *) {
      lensView.cornerConfiguration = .capsule()
    } else {
      lensView.layer.cornerCurve = .continuous
    }
    addSubview(lensView)

    applyPalette()
  }

  deinit {
    stopDisplayLink()
    longPressTimer?.invalidate()
    settleDelayWork?.cancel()
  }

  public override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      stopDisplayLink()
      longPressTimer?.invalidate()
      settleDelayWork?.cancel()
    }
  }

  public override func layoutSubviews() {
    super.layoutSubviews()
    guard bounds.width > 0, bounds.height > 0, !items.isEmpty else { return }

    let cellW = bounds.width / CGFloat(items.count)
    for (idx, iconView) in iconViews.enumerated() {
      let cx = cellCenterX(idx)
      let cy = bounds.midY
      iconView.bounds = CGRect(x: 0, y: 0, width: 28, height: 28)
      iconView.center = CGPoint(x: cx, y: cy)
      if idx < accessibilityButtons.count {
        accessibilityButtons[idx].frame = CGRect(
          x: CGFloat(idx) * cellW,
          y: 0,
          width: cellW,
          height: bounds.height
        )
      }
    }

    let desiredX = cellCenterX(selectedIdx)
    if !hasLaidOut {
      hasLaidOut = true
      posX = desiredX
      targetX = desiredX
      velX = 0
      applyPillFrames()
    } else if !isTracking && displayLink == nil {
      posX = desiredX
      targetX = desiredX
      applyPillFrames()
    }
  }

  // MARK: - Props

  func setItems(_ next: [LiquidTabItemRecord]) {
    let same =
      next.count == items.count
      && zip(next, items).allSatisfy { a, b in
        a.id == b.id && a.label == b.label && a.icon == b.icon && a.activeIcon == b.activeIcon
      }
    if same { return }
    items = next
    if !items.isEmpty {
      selectedIdx = max(0, min(items.count - 1, selectedIdx))
      hoveredIdx = selectedIdx
    }
    rebuildIcons()
  }

  func setSelectedIndex(_ index: Int) {
    let clamped = items.isEmpty ? max(0, index) : max(0, min(items.count - 1, index))
    let changed = clamped != selectedIdx
    selectedIdx = clamped
    guard !items.isEmpty else { return }

    if !isTracking {
      hoveredIdx = clamped
      refreshIcons(animated: hasLaidOut && changed)
      if hasLaidOut && changed && bounds.width > 0 {
        let dest = cellCenterX(clamped)
        if abs(dest - posX) > 2 {
          targetX = dest
          liftLens()
          startDisplayLink()
          scheduleSettleAfterFlight()
        } else {
          posX = dest
          targetX = dest
          applyPillFrames()
        }
      }
    }
  }

  func setColorScheme(_ scheme: String) {
    if colorScheme == scheme { return }
    colorScheme = scheme
    switch scheme {
    case "dark":
      overrideUserInterfaceStyle = .dark
      lensView.overrideUserInterfaceStyle = .dark
    case "light":
      overrideUserInterfaceStyle = .light
      lensView.overrideUserInterfaceStyle = .light
    default:
      overrideUserInterfaceStyle = .unspecified
      lensView.overrideUserInterfaceStyle = .unspecified
    }
    applyPalette()
    refreshIcons(animated: false)
  }

  // MARK: - Subview construction & styling

  private func rebuildIcons() {
    for v in iconViews { v.removeFromSuperview() }
    for v in accessibilityButtons { v.removeFromSuperview() }
    iconViews.removeAll()
    accessibilityButtons.removeAll()

    for (idx, item) in items.enumerated() {
      let a11y = UIView()
      a11y.isUserInteractionEnabled = false
      a11y.isAccessibilityElement = true
      a11y.accessibilityLabel = item.label
      a11y.accessibilityTraits = idx == selectedIdx ? [.button, .selected] : [.button]
      insertSubview(a11y, aboveSubview: restingPill)
      accessibilityButtons.append(a11y)

      let iv = UIImageView()
      iv.contentMode = .center
      iv.isUserInteractionEnabled = false
      // Keep symbols out of the glass backdrop so its edges don't refract them.
      addSubview(iv)
      iconViews.append(iv)
    }

    refreshIcons(animated: false)
    hasLaidOut = false
    setNeedsLayout()
  }

  private func applyPalette() {
    let dark = isDarkMode
    restingPill.backgroundColor =
      dark
      ? UIColor.white.withAlphaComponent(0.14)
      : UIColor.black.withAlphaComponent(0.075)
  }

  private var isDarkMode: Bool {
    if colorScheme == "dark" { return true }
    if colorScheme == "light" { return false }
    return traitCollection.userInterfaceStyle == .dark
  }

  private func refreshIcons(animated: Bool) {
    guard iconViews.count == items.count else { return }
    let dark = isDarkMode
    let activeColor = dark ? UIColor.white : UIColor(white: 0.08, alpha: 1.0)
    let inactiveColor = dark ? UIColor(white: 1.0, alpha: 0.56) : UIColor(white: 0.08, alpha: 0.52)

    for (idx, item) in items.enumerated() {
      let active = idx == hoveredIdx
      let name = active && !item.activeIcon.isEmpty ? item.activeIcon : item.icon
      let config = UIImage.SymbolConfiguration(
        pointSize: 20,
        weight: active ? .semibold : .medium
      )
      let iv = iconViews[idx]
      iv.image = UIImage(systemName: name, withConfiguration: config)?
        .withRenderingMode(.alwaysTemplate)
      iv.tintColor = active ? activeColor : inactiveColor

      if idx < accessibilityButtons.count {
        accessibilityButtons[idx].accessibilityTraits =
          idx == selectedIdx ? [.button, .selected] : [.button]
      }

      let scale: CGFloat = active && isLifted ? 1.08 : 1.0
      if animated {
        UIView.animate(
          springDuration: 0.26,
          bounce: 0.2,
          options: [.beginFromCurrentState, .allowUserInteraction]
        ) {
          iv.transform = CGAffineTransform(scaleX: scale, y: scale)
        }
      } else {
        iv.transform = CGAffineTransform(scaleX: scale, y: scale)
      }
    }
  }

  // MARK: - Native Liquid Glass Lens Transitions

  private func makeClearGlassEffect() -> UIVisualEffect {
    if #available(iOS 26.0, *) {
      let glass = UIGlassEffect(style: .clear)
      glass.isInteractive = true
      return glass
    }
    return UIBlurEffect(style: isDarkMode ? .systemThinMaterialDark : .systemThinMaterialLight)
  }

  private func liftLens() {
    settleDelayWork?.cancel()
    settleDelayWork = nil
    guard !isLifted else { return }
    isLifted = true

    let effect = makeClearGlassEffect()
    UIView.animate(
      springDuration: 0.28,
      bounce: 0.14,
      options: [.beginFromCurrentState, .allowUserInteraction]
    ) {
      self.lensView.effect = effect
      self.restingPill.alpha = 0
    }
    refreshIcons(animated: true)
  }

  private func dropLens() {
    settleDelayWork?.cancel()
    settleDelayWork = nil
    guard isLifted else { return }
    isLifted = false

    UIView.animate(
      springDuration: 0.36,
      bounce: 0.08,
      options: [.beginFromCurrentState, .allowUserInteraction]
    ) {
      self.lensView.effect = nil
      self.restingPill.alpha = 1
    }
    refreshIcons(animated: true)
  }

  private func scheduleSettleAfterFlight() {
    settleDelayWork?.cancel()
    let work = DispatchWorkItem { [weak self] in
      guard let self, !self.isTracking else { return }
      self.dropLens()
    }
    settleDelayWork = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.24, execute: work)
  }

  // MARK: - Touch Handling (0ms UIKit latency)

  public override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard let touch = touches.first, !items.isEmpty, bounds.width > 0 else { return }
    let pt = touch.location(in: self)

    isTracking = true
    didDrag = false
    didTriggerLongPress = false
    touchStartPoint = pt
    selectionFeedback.prepare()
    impactFeedback.prepare()

    let touchedIdx = indexForX(pt.x)
    liftLens()

    if touchedIdx != hoveredIdx {
      hoveredIdx = touchedIdx
      refreshIcons(animated: true)
    }
    targetX = cellCenterX(touchedIdx)
    startDisplayLink()

    longPressTimer?.invalidate()
    longPressTimer = Timer.scheduledTimer(withTimeInterval: 0.42, repeats: false) {
      [weak self] _ in
      guard let self, self.isTracking, !self.didDrag else { return }
      self.didTriggerLongPress = true
      self.impactFeedback.impactOccurred()
      let idx = self.hoveredIdx
      self.isTracking = false
      self.targetX = self.cellCenterX(self.selectedIdx)
      self.hoveredIdx = self.selectedIdx
      self.refreshIcons(animated: true)
      self.dropLens()
      if idx >= 0, idx < self.items.count {
        self.onLongPress(["index": idx, "id": self.items[idx].id])
      }
    }
  }

  public override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
    guard isTracking, !didTriggerLongPress, let touch = touches.first, !items.isEmpty,
      bounds.width > 0
    else { return }
    let pt = touch.location(in: self)
    if abs(pt.x - touchStartPoint.x) > 8 || abs(pt.y - touchStartPoint.y) > 8 {
      didDrag = true
      longPressTimer?.invalidate()
      longPressTimer = nil
    }

    // Smooth rubber-band clamping past the outer tab centers
    let minX = cellCenterX(0)
    let maxX = cellCenterX(items.count - 1)
    let clamped: CGFloat
    if pt.x < minX {
      clamped = minX - (minX - pt.x) * 0.22
    } else if pt.x > maxX {
      clamped = maxX + (pt.x - maxX) * 0.22
    } else {
      clamped = pt.x
    }
    targetX = clamped

    let nextIdx = indexForX(pt.x)
    if nextIdx != hoveredIdx {
      hoveredIdx = nextIdx
      selectionFeedback.selectionChanged()
      selectionFeedback.prepare()
      refreshIcons(animated: true)
    }
    startDisplayLink()
  }

  public override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
    longPressTimer?.invalidate()
    longPressTimer = nil
    guard isTracking else { return }
    isTracking = false
    if didTriggerLongPress { return }

    let commitIdx = hoveredIdx
    let changed = commitIdx != selectedIdx
    selectedIdx = commitIdx
    targetX = cellCenterX(commitIdx)
    refreshIcons(animated: true)
    startDisplayLink()

    if changed {
      if !didDrag {
        selectionFeedback.selectionChanged()
      }
      if commitIdx >= 0, commitIdx < items.count {
        onSelect(["index": commitIdx, "id": items[commitIdx].id])
      }
      scheduleSettleAfterFlight()
    } else {
      dropLens()
    }
  }

  public override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
    longPressTimer?.invalidate()
    longPressTimer = nil
    guard isTracking else { return }
    isTracking = false
    hoveredIdx = selectedIdx
    targetX = cellCenterX(selectedIdx)
    refreshIcons(animated: true)
    dropLens()
    startDisplayLink()
  }

  // MARK: - 120Hz Spring Integrator

  private func startDisplayLink() {
    if displayLink != nil { return }
    let link = CADisplayLink(target: self, selector: #selector(step(_:)))
    link.preferredFrameRateRange = CAFrameRateRange(minimum: 80, maximum: 120, preferred: 120)
    lastTimestamp = 0
    link.add(to: .main, forMode: .common)
    displayLink = link
  }

  private func stopDisplayLink() {
    displayLink?.invalidate()
    displayLink = nil
    lastTimestamp = 0
  }

  @objc private func step(_ link: CADisplayLink) {
    let dt: CGFloat
    if lastTimestamp == 0 {
      dt = 1.0 / 120.0
    } else {
      dt = CGFloat(min(max(link.timestamp - lastTimestamp, 1.0 / 240.0), 1.0 / 30.0))
    }
    lastTimestamp = link.timestamp

    // Critically/lightly-damped harmonic spring: silky finger tracking while dragging,
    // confident organic glide with zero rubber-band jitter on tap/release.
    let stiffness: CGFloat = isTracking ? 420.0 : 275.0
    let damping: CGFloat = isTracking ? 36.0 : 27.5

    let force = (targetX - posX) * stiffness
    let accel = force - velX * damping
    velX += accel * dt
    posX += velX * dt

    // Smooth lift factor (0 = resting, 1 = lifted loupe)
    let targetLift: CGFloat = isLifted ? 1.0 : 0.0
    let liftAlpha = min(1.0, dt * 16.0)
    liftAmount += (targetLift - liftAmount) * liftAlpha

    // Velocity-coupled organic droplet stretch (clamped & low-pass filtered)
    let desiredStretch = min(abs(velX) * 0.026, 26.0) * max(liftAmount, 0.2)
    let stretchAlpha = min(1.0, dt * 18.0)
    smoothStretch += (desiredStretch - smoothStretch) * stretchAlpha

    applyPillFrames()

    let posDone = abs(targetX - posX) < 0.35 && abs(velX) < 6.0
    let liftDone = abs(targetLift - liftAmount) < 0.01
    let stretchDone = abs(smoothStretch) < 0.2
    if !isTracking && posDone && liftDone && stretchDone {
      posX = targetX
      velX = 0
      liftAmount = targetLift
      smoothStretch = 0
      applyPillFrames()
      stopDisplayLink()
    }
  }

  private func applyPillFrames() {
    guard bounds.width > 0, bounds.height > 0, !items.isEmpty else { return }
    let cellW = bounds.width / CGFloat(items.count)
    let restW = min(74.0, max(58.0, cellW - 14.0))
    let restH: CGFloat = 42.0

    let liftedW = restW + 14.0
    let liftedH: CGFloat = 50.0

    let w = restW + (liftedW - restW) * liftAmount + smoothStretch
    let h = restH + (liftedH - restH) * liftAmount - smoothStretch * 0.14

    let frame = CGRect(
      x: posX - w * 0.5,
      y: bounds.midY - h * 0.5,
      width: w,
      height: h
    )

    restingPill.frame = frame
    lensView.frame = frame
    if #unavailable(iOS 26.0) {
      restingPill.layer.cornerRadius = h * 0.5
      lensView.layer.cornerRadius = h * 0.5
    }
  }

  // MARK: - Geometry helpers

  private func cellCenterX(_ index: Int) -> CGFloat {
    guard !items.isEmpty else { return bounds.midX }
    let clamped = max(0, min(items.count - 1, index))
    let cellW = bounds.width / CGFloat(items.count)
    return cellW * (CGFloat(clamped) + 0.5)
  }

  private func indexForX(_ x: CGFloat) -> Int {
    guard !items.isEmpty, bounds.width > 0 else { return 0 }
    let cellW = bounds.width / CGFloat(items.count)
    return max(0, min(items.count - 1, Int(floor(x / cellW))))
  }
}
