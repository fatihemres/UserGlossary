import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { Building2, Check, ChevronDown, Pencil, Plus, Search, X } from 'lucide-react'
import { IconButton } from './Tooltip'
import type { Named } from './domain/model'
import { orderAccountsForSelector } from './domain/recentAccounts'

type Props = {
  disabled: boolean
  canManage: boolean
  accounts: readonly Named[]
  recentIds: readonly string[]
  value: string | null
  onChange: (accountId: string) => void
  onReselect?: (accountId: string) => void
  onCreate: () => void
  onEdit: (account: Named | undefined) => void
}

/**
 * Searchable Account dropdown opening below the Account field.
 * - Shows up to 5 most recently selected authorized accounts first,
 *   followed by remaining authorized accounts sorted alphabetically without duplicates.
 * - Limits the visible scroll area to 10 account rows while keeping all accounts
 *   reachable via scrolling and search.
 * - Supports ArrowDown/ArrowUp/Enter/Escape, Tab-out, outside click, and Light/Dark themes.
 */
export function AccountCombobox({
  disabled,
  canManage,
  accounts,
  recentIds,
  value,
  onChange,
  onReselect,
  onCreate,
  onEdit,
}: Props) {
  const listboxId = useId()
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const lastPointerRef = useRef<{ x: number; y: number } | null>(null)
  const restoreFocusAfterLoadRef = useRef(false)
  const wasDisabledRef = useRef(disabled)

  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)

  const isOpen = open && !disabled
  const active = useMemo(() => accounts.find((a) => a.id === value), [accounts, value])
  const ordered = useMemo(
    () => orderAccountsForSelector(accounts, recentIds, query),
    [accounts, recentIds, query],
  )
  const clampedIndex = ordered.all.length > 0 ? Math.min(activeIndex, ordered.all.length - 1) : -1
  const activeOptionId =
    isOpen && clampedIndex >= 0 ? `${listboxId}-opt-${clampedIndex}` : undefined

  useEffect(() => {
    if (!isOpen) return
    searchRef.current?.focus()
  }, [isOpen])

  useEffect(() => {
    if (!isOpen) return
    const onPointerDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false)
        setQuery('')
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [isOpen])

  useEffect(() => {
    if (!isOpen || clampedIndex < 0) return
    const optionEl = listRef.current?.querySelector(
      `[data-option-index="${clampedIndex}"]`,
    ) as HTMLElement | null
    optionEl?.scrollIntoView({ block: 'nearest' })
  }, [isOpen, clampedIndex, query])

  useEffect(() => {
    if (wasDisabledRef.current && !disabled && restoreFocusAfterLoadRef.current) {
      restoreFocusAfterLoadRef.current = false
      if (!document.activeElement || document.activeElement === document.body) {
        triggerRef.current?.focus()
      }
    }
    wasDisabledRef.current = disabled
  }, [disabled])

  function openDropdown(position: 'current' | 'first' | 'last' = 'current') {
    if (disabled) return
    restoreFocusAfterLoadRef.current = false
    const initialList = orderAccountsForSelector(accounts, recentIds, '').all
    let nextIdx = 0
    if (position === 'last') {
      nextIdx = Math.max(0, initialList.length - 1)
    } else if (position === 'current' && value) {
      const found = initialList.findIndex((a) => a.id === value)
      nextIdx = found >= 0 ? found : 0
    }
    setQuery('')
    setActiveIndex(nextIdx)
    setOpen(true)
  }

  function closeDropdown(restoreFocus: boolean) {
    setOpen(false)
    setQuery('')
    if (restoreFocus) {
      triggerRef.current?.focus()
    }
  }

  function chooseAccount(acct: Named) {
    closeDropdown(true)
    if (acct.id === value) {
      onReselect?.(acct.id)
    } else {
      restoreFocusAfterLoadRef.current = true
      onChange(acct.id)
    }
  }

  function handleTriggerKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (!isOpen) openDropdown('current')
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (!isOpen) openDropdown('last')
    } else if (e.key === 'Escape' && isOpen) {
      e.preventDefault()
      e.stopPropagation()
      closeDropdown(true)
    }
  }

  function handleSearchKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      if (ordered.all.length > 0) {
        setActiveIndex((prev) => (prev + 1) % ordered.all.length)
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      if (ordered.all.length > 0) {
        setActiveIndex((prev) => (prev - 1 + ordered.all.length) % ordered.all.length)
      }
    } else if (e.key === 'Enter') {
      e.preventDefault()
      if (clampedIndex >= 0 && ordered.all[clampedIndex]) {
        chooseAccount(ordered.all[clampedIndex])
      }
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      closeDropdown(true)
    }
  }

  function renderOption(acct: Named, idx: number, group: 'recent' | 'alphabetical') {
    const isSelected = acct.id === value
    const isActive = idx === clampedIndex
    return (
      <li
        key={acct.id}
        id={`${listboxId}-opt-${idx}`}
        role="option"
        aria-selected={isSelected}
        data-account-id={acct.id}
        data-account-group={group}
        data-option-index={idx}
        className={
          isActive && isSelected
            ? 'account-option active selected'
            : isActive
              ? 'account-option active'
              : isSelected
                ? 'account-option selected'
                : 'account-option'
        }
        onMouseMove={(e) => {
          const prev = lastPointerRef.current
          if (prev && prev.x === e.clientX && prev.y === e.clientY) return
          lastPointerRef.current = { x: e.clientX, y: e.clientY }
          if (activeIndex !== idx) setActiveIndex(idx)
        }}
        onMouseDown={(e) => {
          lastPointerRef.current = { x: e.clientX, y: e.clientY }
          e.preventDefault()
        }}
        onClick={() => chooseAccount(acct)}
      >
        <span className="account-option-name" dir="auto">
          {acct.name}
        </span>
        {isSelected && <Check aria-hidden="true" className="account-option-check" />}
      </li>
    )
  }

  return (
    <div
      ref={rootRef}
      className="account-combobox"
      onBlur={(e) => {
        if (isOpen && !rootRef.current?.contains(e.relatedTarget as Node | null)) {
          setOpen(false)
          setQuery('')
        }
      }}
    >
      <div className={isOpen ? 'picker account-picker open' : 'picker account-picker'}>
        <div className="selectbox account-selectbox">
          <Building2 aria-hidden="true" />
          <button
            ref={triggerRef}
            type="button"
            role="combobox"
            className="account-trigger"
            aria-label="Account"
            aria-haspopup="listbox"
            aria-expanded={isOpen}
            aria-controls={listboxId}
            data-account-id={value ?? ''}
            disabled={disabled}
            onMouseDown={(e) => {
              lastPointerRef.current = { x: e.clientX, y: e.clientY }
            }}
            onClick={() => {
              if (isOpen) closeDropdown(true)
              else openDropdown('current')
            }}
            onKeyDown={handleTriggerKeyDown}
          >
            <span className="account-trigger-label" dir="auto">
              {active?.name ?? 'Select an account'}
            </span>
            <ChevronDown
              aria-hidden="true"
              className={isOpen ? 'account-chevron open' : 'account-chevron'}
            />
          </button>
        </div>
        {canManage && (
          <IconButton
            tooltip={active ? 'Edit account' : 'Add account'}
            ariaLabel={active ? 'Edit account' : 'Add account'}
            align="end"
            disabled={disabled}
            onMouseDown={(e) => {
              lastPointerRef.current = { x: e.clientX, y: e.clientY }
            }}
            onClick={() => {
              if (isOpen) closeDropdown(false)
              onEdit(active)
            }}
          >
            {active ? <Pencil aria-hidden="true" /> : <Plus aria-hidden="true" />}
          </IconButton>
        )}
      </div>

      {isOpen && (
        <div className="account-dropdown">
          <div className="account-search-wrap">
            <Search aria-hidden="true" />
            <input
              ref={searchRef}
              type="text"
              role="searchbox"
              className="account-search-input"
              aria-label="Search accounts"
              aria-controls={listboxId}
              aria-activedescendant={activeOptionId}
              autoComplete="off"
              spellCheck={false}
              placeholder="Search accounts…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setActiveIndex(0)
              }}
              onKeyDown={handleSearchKeyDown}
            />
            {query && (
              <button
                type="button"
                className="icon account-search-clear"
                aria-label="Clear account search"
                tabIndex={-1}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setQuery('')
                  setActiveIndex(0)
                  searchRef.current?.focus()
                }}
              >
                <X aria-hidden="true" />
              </button>
            )}
          </div>

          <ul
            ref={listRef}
            id={listboxId}
            role="listbox"
            aria-label="Account options"
            className="account-listbox"
          >
            {ordered.all.length === 0 ? (
              <li role="presentation" className="account-empty">
                No matching accounts
              </li>
            ) : (
              <>
                {ordered.recent.length > 0 && (
                  <>
                    <li role="presentation" className="account-group-label">
                      Recent
                    </li>
                    {ordered.recent.map((acct, idx) => renderOption(acct, idx, 'recent'))}
                  </>
                )}
                {ordered.remaining.length > 0 && (
                  <>
                    {ordered.recent.length > 0 && (
                      <li role="presentation" className="account-group-label">
                        Other accounts
                      </li>
                    )}
                    {ordered.remaining.map((acct, idx) =>
                      renderOption(acct, ordered.recent.length + idx, 'alphabetical'),
                    )}
                  </>
                )}
              </>
            )}
          </ul>

          {canManage && (
            <div className="account-dropdown-footer">
              <button
                type="button"
                className="account-add-btn"
                onMouseDown={(e) => e.preventDefault()}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    e.stopPropagation()
                    closeDropdown(true)
                  }
                }}
                onClick={() => {
                  closeDropdown(false)
                  onCreate()
                }}
              >
                <Plus aria-hidden="true" />
                Add account…
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
