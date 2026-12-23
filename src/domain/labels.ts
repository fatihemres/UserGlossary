/**
 * Centralized UI labels and messages structured for future V2.1 English/Turkish
 * UI localization. Keep UI copy here rather than duplicating literals across views.
 */
export const UI_LABELS = {
  glossaryType: 'Glossary type',
  userGlossary: 'User Glossary',
  customerGlossary: 'Customer Glossary',
  legacyProvenance: 'Not recorded (legacy V1 entry)',
  legacyPartOfSpeech: 'Unclassified (legacy V1 entry)',
  addedBy: 'Added by',
  partOfSpeech: 'Part of Speech',
  notes: 'Notes',
  noNotes: 'No notes',
  activity: 'Activity',
  exampleSentences: 'Example sentences',
  noExamples: 'No example sentences',
  targetOnly: 'Target only',
  sourceLabel: 'Source',
  targetLabel: 'Target',
  account: 'Account',
  product: 'Product',
  allProducts: 'All products',
  allScope: 'All',
  languagePair: 'Language pair',
  addLanguagePair: 'Add language pair',
  manageLanguagePairs: 'Language pairs',
  preserveFileProvenance: 'Preserve per-row provenance from file',
  customerMergeMode: 'Update existing & add new (Merge)',
  customerAddOnlyMode: 'Add new entries only',
  customerPermissionNotice:
    'Customer Glossary writes require Project Manager or Administrator permission.',
  importCounts: {
    added: 'Added',
    updated: 'Updated',
    unchanged: 'Unchanged',
    conflicts: 'Conflicts',
    invalid: 'Invalid',
    valid: 'Valid',
    skipped: 'Skipped',
  },
  proposedCategoriesHeading: 'New categories to create',
  approveNewCategories: (count: number) =>
    `Create ${count.toLocaleString()} new ${count === 1 ? 'category' : 'categories'} during import`,
} as const
