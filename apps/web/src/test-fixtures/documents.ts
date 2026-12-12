import type { DocumentDetail } from '@postfuchs/shared'

export function documentDefaults() {
  return {
    legacy: false,
    letterState: null,
    analysisCost: null,
    analysisWaitsUntil: null,
    processingError: null,
    processingErrorCode: null,
    qualityWarning: null,
    analysisError: null,
    analysisErrorDetails: null,
    canRetry: false,
    canFileWithoutAnalysis: false,
    filedWithoutAnalysis: false,
    heldPageCount: null,
    userFields: [],
    tags: [],
    folders: [],
    removedFolders: [],
    case: null,
    contracts: [],
    onBehalf: null,
    payments: [],
    tasks: [],
    paymentDismissed: false,
    crossedHint: null,
    crossedOpened: false,
  } satisfies Partial<DocumentDetail>
}
