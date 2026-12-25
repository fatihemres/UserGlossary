import { useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'

type TooltipPosition = 'top' | 'bottom'
type TooltipAlign = 'center' | 'start' | 'end'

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
 * - Avoids spurious tooltips on programmatic focus or mouse clicks; opens on hover or :focus-visible.
 * - Dismisses cleanly on Escape without disrupting surrounding dialogs when already hidden.
 * - Avoids sticky floating hover tooltips on touch taps.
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
  const [dismissed, setDismissed] = useState(false)
  const [hovered, setHovered] = useState(false)
  const [focused, setFocused] = useState(false)
  const touchActive = useRef(false)

  const open = !dismissed && (hovered || focused)
  const buttonClass = className ? `icon ${className}` : 'icon'
  const wrapClass = open ? 'tip-wrap tip-open' : 'tip-wrap'
  const tipClass = `ui-tooltip tip-${position} tip-align-${align}`

  return (
    <span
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
            setDismissed(true)
            e.stopPropagation()
          }
          onKeyDown?.(e)
        }}
      >
        {children}
      </button>
      <span id={tipId} role="tooltip" className={tipClass}>
        {tooltip}
      </span>
    </span>
  )
}
