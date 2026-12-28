import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from 'react'

type TooltipPosition = 'top' | 'bottom'
type TooltipAlign = 'center' | 'start' | 'end'

// Global capture-phase Escape coordinator for all visible tooltips and inline popovers.
// Guarantees the first Escape dismisses the visible tooltip without triggering native
// <dialog> cancel / close behavior, while the immediately following Escape closes normally.
const activeDismissers = new Set<() => void>()
let suppressNextCancel = false
let clearCancelTimer: number | null = null
let captureListenerAttached = false

export function suppressNextDialogCancel() {
  ensureCaptureListener()
  suppressNextCancel = true
  if (typeof window !== 'undefined') {
    if (clearCancelTimer !== null) window.clearTimeout(clearCancelTimer)
    clearCancelTimer = window.setTimeout(() => {
      suppressNextCancel = false
      clearCancelTimer = null
    }, 0)
  }
}

export function consumeDialogCancelSuppression(): boolean {
  if (!suppressNextCancel) return false
  suppressNextCancel = false
  if (clearCancelTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(clearCancelTimer)
    clearCancelTimer = null
  }
  return true
}

function handleGlobalEscapeCapture(e: KeyboardEvent) {
  if (e.key !== 'Escape') return
  // A prevented Escape may never emit a native cancel. Retire its guard before
  // handling the next keydown, even when the cleanup timer has not run yet.
  consumeDialogCancelSuppression()
  if (activeDismissers.size === 0) return
  e.preventDefault()
  e.stopPropagation()
  e.stopImmediatePropagation()
  suppressNextDialogCancel()
  for (const dismiss of Array.from(activeDismissers)) dismiss()
}

function ensureCaptureListener() {
  if (captureListenerAttached || typeof window === 'undefined') return
  window.addEventListener('keydown', handleGlobalEscapeCapture, true)
  captureListenerAttached = true
}

/**
 * Synchronously computes viewport-clamped placement BEFORE exposing .tip-open so
 * there is zero transient first-frame clipping and zero transform animation drift.
 * Also recomputes if the viewport resizes or scrolls while the tooltip is open.
 */
function useTooltipViewportPlacement(
  open: boolean,
  preferredPosition: TooltipPosition,
  align: TooltipAlign,
  tipRef: React.RefObject<HTMLSpanElement | null>,
  wrapRef: React.RefObject<HTMLSpanElement | null>,
) {
  const [placement, setPlacement] = useState<{
    ready: boolean
    pos: TooltipPosition
    shiftX: number
  }>({ ready: false, pos: preferredPosition, shiftX: 0 })

  useLayoutEffect(() => {
    if (!open) {
      setPlacement((prev) =>
        prev.ready || prev.pos !== preferredPosition || prev.shiftX !== 0
          ? { ready: false, pos: preferredPosition, shiftX: 0 }
          : prev,
      )
      return
    }

    const compute = () => {
      const tip = tipRef.current
      const wrap = wrapRef.current
      if (!tip || !wrap) return

      const margin = 8
      const vw = window.innerWidth
      const vh = window.innerHeight
      const wrapRect = wrap.getBoundingClientRect()
      const tipW = tip.offsetWidth
      const tipH = tip.offsetHeight

      let nextPos = preferredPosition
      const neededH = tipH + 7 + margin
      if (
        preferredPosition === 'top' &&
        wrapRect.top < neededH &&
        vh - wrapRect.bottom >= neededH
      ) {
        nextPos = 'bottom'
      } else if (
        preferredPosition === 'bottom' &&
        vh - wrapRect.bottom < neededH &&
        wrapRect.top >= neededH
      ) {
        nextPos = 'top'
      }

      let baseLeft: number
      if (align === 'start') {
        baseLeft = wrapRect.left
      } else if (align === 'end') {
        baseLeft = wrapRect.right - tipW
      } else {
        baseLeft = wrapRect.left + wrapRect.width / 2 - tipW / 2
      }
      const baseRight = baseLeft + tipW

      let nextShift = 0
      if (baseLeft < margin) {
        nextShift = margin - baseLeft
      } else if (baseRight > vw - margin) {
        nextShift = vw - margin - baseRight
      }
      if (baseLeft + nextShift < margin) {
        nextShift = margin - baseLeft
      }
      const roundedShift = Math.round(nextShift)

      // Apply CSS custom property synchronously right away so even the pre-re-render
      // DOM geometry is already clamped on Frame 0 before paint.
      tip.style.setProperty('--tip-shift-x', `${roundedShift}px`)
      setPlacement((prev) =>
        prev.ready && prev.pos === nextPos && prev.shiftX === roundedShift
          ? prev
          : { ready: true, pos: nextPos, shiftX: roundedShift },
      )
    }

    compute()
    window.addEventListener('resize', compute)
    window.addEventListener('scroll', compute, true)
    return () => {
      window.removeEventListener('resize', compute)
      window.removeEventListener('scroll', compute, true)
    }
  }, [open, preferredPosition, align, tipRef, wrapRef])

  return {
    visible: open && placement.ready,
    effectivePos: placement.pos,
    shiftX: placement.shiftX,
  }
}

export type IconButtonProps = Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'> & {
  tooltip: string
  ariaLabel?: string
  position?: TooltipPosition
  align?: TooltipAlign
  children: ReactNode
}

/**
 * Accessible icon-only button with an immediate styled tooltip on mouse hover and keyboard focus.
 * - Links tooltip text via aria-describedby (WCAG 1.4.13) while keeping aria-label and title.
 * - First Escape dismisses the tooltip in capture phase without closing parent <dialog>s.
 * - Clamps placement synchronously before first paint so tooltips never clip even on frame 1.
 * - Avoids spurious tooltips on programmatic focus or sticky hover tooltips on touch taps.
 */
export function IconButton({
  tooltip,
  ariaLabel,
  title,
  position = 'bottom',
  align = 'center',
  className,
  type = 'button',
  onKeyDown,
  onBlur,
  onMouseEnter,
  onMouseLeave,
  onFocus,
  onPointerDown,
  children,
  ...rest
}: IconButtonProps) {
  const tipId = useId()
  const wrapRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLSpanElement>(null)
  const [dismissed, setDismissed] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const touchActive = useRef(false)

  const open = !dismissed && (hovered || focused)

  useEffect(() => {
    if (!open) return
    ensureCaptureListener()
    const dismiss = () => setDismissed(true)
    activeDismissers.add(dismiss)
    return () => {
      activeDismissers.delete(dismiss)
    }
  }, [open])

  const { visible, effectivePos, shiftX } = useTooltipViewportPlacement(
    open,
    position,
    align,
    tipRef,
    wrapRef,
  )

  const buttonClass = className ? `icon ${className}` : 'icon'
  const wrapClass = visible ? 'tip-wrap tip-open' : 'tip-wrap'
  const tipClass = `ui-tooltip tip-${effectivePos} tip-align-${align}`

  return (
    <span
      ref={wrapRef}
      className={wrapClass}
      onMouseEnter={(e) => {
        if (touchActive.current) return
        setDismissed(false)
        setHovered(true)
        onMouseEnter?.(e as never)
      }}
      onMouseLeave={(e) => {
        setDismissed(false)
        setHovered(false)
        onMouseLeave?.(e as never)
      }}
    >
      <button
        {...rest}
        type={type}
        className={buttonClass}
        title={title ?? tooltip}
        aria-label={ariaLabel ?? tooltip}
        aria-describedby={tipId}
        onFocus={(e) => {
          const visibleFocus =
            !touchActive.current &&
            (typeof e.currentTarget.matches !== 'function' ||
              e.currentTarget.matches(':focus-visible'))
          if (visibleFocus) {
            setDismissed(false)
            setFocused(true)
          }
          onFocus?.(e)
        }}
        onBlur={(e) => {
          setDismissed(false)
          setFocused(false)
          onBlur?.(e)
        }}
        onPointerDown={(e) => {
          if (e.pointerType === 'touch') {
            touchActive.current = true
            setHovered(false)
            setFocused(false)
            setDismissed(true)
            window.setTimeout(() => {
              touchActive.current = false
            }, 600)
          } else {
            setDismissed(true)
          }
          onPointerDown?.(e)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            suppressNextDialogCancel()
            setDismissed(true)
          }
          onKeyDown?.(e)
        }}
      >
        {children}
      </button>
      <span
        ref={tipRef}
        id={tipId}
        role="tooltip"
        className={tipClass}
        style={{ '--tip-shift-x': `${shiftX}px` } as React.CSSProperties}
      >
        {tooltip}
      </span>
    </span>
  )
}

/**
 * Accessible Part-of-Speech badge with first-frame viewport-clamped tooltip and first-Escape dismissal.
 */
export function PosBadge({ abbrev, label }: { abbrev: string; label: string }) {
  const tipId = useId()
  const wrapRef = useRef<HTMLSpanElement>(null)
  const tipRef = useRef<HTMLSpanElement>(null)
  const [dismissed, setDismissed] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const touchActive = useRef(false)

  const open = !dismissed && (hovered || focused)

  useEffect(() => {
    if (!open) return
    ensureCaptureListener()
    const dismiss = () => setDismissed(true)
    activeDismissers.add(dismiss)
    return () => {
      activeDismissers.delete(dismiss)
    }
  }, [open])

  const { visible, effectivePos, shiftX } = useTooltipViewportPlacement(
    open,
    'top',
    'center',
    tipRef,
    wrapRef,
  )

  return (
    <span
      ref={wrapRef}
      className={visible ? 'pos-wrap tip-open' : 'pos-wrap'}
      data-no-accordion="true"
      onMouseEnter={() => {
        if (touchActive.current) return
        setDismissed(false)
        setHovered(true)
      }}
      onMouseLeave={() => {
        setDismissed(false)
        setHovered(false)
      }}
    >
      <button
        type="button"
        className="pos-badge"
        aria-describedby={tipId}
        aria-label={'Part of speech: ' + label}
        onClick={(e) => e.stopPropagation()}
        onFocus={() => {
          if (!touchActive.current) {
            setDismissed(false)
            setFocused(true)
          }
        }}
        onBlur={() => {
          setDismissed(false)
          setFocused(false)
        }}
        onPointerDown={(e) => {
          if (e.pointerType === 'touch') {
            touchActive.current = true
            setHovered(false)
            setFocused(false)
            setDismissed(true)
            window.setTimeout(() => {
              touchActive.current = false
            }, 600)
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && open) {
            e.preventDefault()
            e.stopPropagation()
            suppressNextDialogCancel()
            setDismissed(true)
          }
        }}
      >
        {abbrev}
      </button>
      <span
        ref={tipRef}
        id={tipId}
        role="tooltip"
        className={`pos-tooltip tip-${effectivePos} tip-align-center`}
        style={{ '--tip-shift-x': `${shiftX}px` } as React.CSSProperties}
      >
        {label}
      </span>
    </span>
  )
}
