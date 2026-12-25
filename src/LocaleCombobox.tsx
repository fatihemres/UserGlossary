import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { suppressNextDialogCancel } from './Tooltip'
import { describeLocale, filterLocaleOptions, type LocaleOption } from './domain/locales'
import { locale } from './domain/model'

type Props = {
  label: string
  value: string
  onChange: (next: string) => void
  disabled?: boolean
  required?: boolean
  name?: string
  placeholder?: string
  extraLocales?: readonly string[]
}

/**
 * Accessible WAI-ARIA searchable language/locale combobox.
 * - Clicking opens the full language list (human-readable labels + BCP-47 codes).
 * - Typing filters by language name, regional name, native name, or locale code.
 * - Full keyboard navigation (ArrowDown, ArrowUp, Enter, Escape) & mouse selection.
 * - Accepts any valid BCP-47 full locale while preserving strict validation.
 */
export function LocaleCombobox({
  label,
  value,
  onChange,
  disabled = false,
  required = false,
  name,
  placeholder = 'Search language or locale (e.g., Turkish, tr-TR)…',
  extraLocales = [],
}: Props) {
  const inputId = useId()
  const listboxId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const [open, setOpen] = useState(false)
  const [typing, setTyping] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const options = useMemo(
    () => filterLocaleOptions(typing ? value : '', extraLocales),
    [typing, value, extraLocales],
  )

  const validCode = locale(value)
  const resolved = useMemo(() => (validCode ? describeLocale(validCode) : null), [validCode])

  useEffect(() => {
    if (!open) return
    const onOutsideClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
        setTyping(false)
      }
    }
    document.addEventListener('click', onOutsideClick)
    return () => document.removeEventListener('click', onOutsideClick)
  }, [open])

  const clampedIndex = options.length > 0 ? Math.min(activeIndex, options.length - 1) : -1

  useEffect(() => {
    if (!open || clampedIndex < 0) return
    const el = listRef.current?.children[clampedIndex] as HTMLElement | undefined
    el?.scrollIntoView({ block: 'nearest' })
  }, [open, clampedIndex])

  function selectOption(opt: LocaleOption) {
    onChange(opt.code)
    setOpen(false)
    setTyping(false)
    setActiveIndex(0)
  }

  return (
    <div ref={rootRef} className="locale-combobox">
      <label className="locale-combobox-label" htmlFor={inputId}>
        {label}
      </label>
      <div className="locale-combobox-input-wrap">
        <input
          id={inputId}
          name={name}
          type="text"
          role="combobox"
          autoComplete="off"
          spellCheck={false}
          required={required}
          disabled={disabled}
          aria-expanded={open}
          aria-controls={listboxId}
          aria-autocomplete="list"
          aria-activedescendant={
            open && clampedIndex >= 0 ? `${listboxId}-opt-${clampedIndex}` : undefined
          }
          placeholder={placeholder}
          value={value}
          onClick={() => {
            if (disabled) return
            setOpen(true)
            setTyping(false)
            const idx = options.findIndex((o) => o.code.toLowerCase() === value.trim().toLowerCase())
            setActiveIndex(idx >= 0 ? idx : 0)
          }}
          onFocus={() => {
            if (disabled) return
            setOpen(true)
            setTyping(false)
          }}
          onChange={(e) => {
            onChange(e.target.value)
            setTyping(true)
            setOpen(true)
            setActiveIndex(0)
          }}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              if (!open) {
                setOpen(true)
                setTyping(false)
                setActiveIndex(0)
              } else if (options.length > 0) {
                setActiveIndex((prev) => (prev + 1) % options.length)
              }
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              if (!open) {
                setOpen(true)
                setTyping(false)
                setActiveIndex(Math.max(0, options.length - 1))
              } else if (options.length > 0) {
                setActiveIndex((prev) => (prev - 1 + options.length) % options.length)
              }
            } else if (e.key === 'Enter' && open && clampedIndex >= 0 && options[clampedIndex]) {
              // If the typed string is already an exact valid code not matching top option differently,
              // select the highlighted option cleanly without submitting prematurely.
              e.preventDefault()
              selectOption(options[clampedIndex])
            } else if (e.key === 'Escape' && open) {
              e.preventDefault()
              e.stopPropagation()
              suppressNextDialogCancel()
              setOpen(false)
              setTyping(false)
            } else if (e.key === 'Tab') {
              setOpen(false)
              setTyping(false)
            }
          }}
        />
        <button
          type="button"
          className="icon locale-combobox-toggle"
          tabIndex={-1}
          disabled={disabled}
          aria-label={`Toggle ${label.toLowerCase()} options`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (disabled) return
            setOpen((was) => !was)
            setTyping(false)
          }}
        >
          <ChevronDown aria-hidden="true" />
        </button>
      </div>
      {resolved && (
        <small className="field-hint locale-combobox-caption">
          {resolved.label}
          {resolved.nativeName &&
          resolved.nativeName.toLowerCase() !== resolved.languageName.toLowerCase()
            ? ` · ${resolved.nativeName}`
            : ''}
        </small>
      )}
      {open && (
        <ul
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label={`${label} options`}
          className="locale-combobox-list"
        >
          {options.length === 0 ? (
            <li className="locale-combobox-empty" role="option" aria-selected={false}>
              {validCode
                ? `Use custom locale ${validCode}`
                : 'No matching language. Enter a full BCP-47 locale (e.g., en-US, tr-TR).'}
            </li>
          ) : (
            options.map((opt, idx) => {
              const isSelected = opt.code.toLowerCase() === value.trim().toLowerCase()
              const isActive = idx === clampedIndex
              return (
                <li
                  key={opt.code}
                  id={`${listboxId}-opt-${idx}`}
                  role="option"
                  aria-selected={isSelected}
                  className={
                    isActive
                      ? 'locale-combobox-option active'
                      : isSelected
                        ? 'locale-combobox-option selected'
                        : 'locale-combobox-option'
                  }
                  onMouseEnter={() => setActiveIndex(idx)}
                  onMouseDown={(e) => {
                    e.preventDefault()
                    selectOption(opt)
                  }}
                >
                  <span className="locale-option-label">
                    {opt.label}
                    {opt.nativeName &&
                    opt.nativeName.toLowerCase() !== opt.languageName.toLowerCase() ? (
                      <small className="locale-option-native"> ({opt.nativeName})</small>
                    ) : null}
                  </span>
                  <code className="locale-option-code">{opt.code}</code>
                </li>
              )
            })
          )}
        </ul>
      )}
    </div>
  )
}
