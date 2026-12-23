import { useId } from 'react'
import type { Provenance } from './domain/glossary'
import { UI_LABELS } from './domain/labels'

type Props = {
  value: Provenance | null
  onChange: (next: Provenance | null) => void
  disabled?: boolean
  canWriteUserGlossary?: boolean
  canWriteCustomerGlossary?: boolean
  showLegacyReset?: boolean
  legend?: string
  hint?: string
}

export function ProvenanceControl({
  value,
  onChange,
  disabled = false,
  canWriteUserGlossary = true,
  canWriteCustomerGlossary = true,
  showLegacyReset = false,
  legend = UI_LABELS.glossaryType,
  hint,
}: Props) {
  const name = useId()
  return (
    <fieldset className="segmented-field">
      <div className="bar segmented-head">
        <legend>{legend}</legend>
        {showLegacyReset && value !== null && (
          <button
            type="button"
            className="plain legacy-reset"
            disabled={disabled}
            onClick={() => onChange(null)}
          >
            Preserve legacy status
          </button>
        )}
      </div>
      <div className="segmented-control" role="radiogroup" aria-label={legend}>
        <label
          className={
            value === 'user_contribution'
              ? 'segment active'
              : !canWriteUserGlossary
                ? 'segment locked'
                : 'segment'
          }
        >
          <input
            type="radio"
            name={name}
            value="user_contribution"
            disabled={disabled || !canWriteUserGlossary}
            checked={value === 'user_contribution'}
            onChange={() => onChange('user_contribution')}
          />
          <span>{UI_LABELS.userGlossary}</span>
        </label>
        <label
          className={
            value === 'customer_glossary'
              ? 'segment active'
              : !canWriteCustomerGlossary
                ? 'segment locked'
                : 'segment'
          }
        >
          <input
            type="radio"
            name={name}
            value="customer_glossary"
            disabled={disabled || !canWriteCustomerGlossary}
            checked={value === 'customer_glossary'}
            onChange={() => onChange('customer_glossary')}
          />
          <span>{UI_LABELS.customerGlossary}</span>
        </label>
      </div>
      {hint && <small className="field-hint">{hint}</small>}
      {!canWriteCustomerGlossary && (
        <small className="field-hint">{UI_LABELS.customerPermissionNotice}</small>
      )}
    </fieldset>
  )
}
