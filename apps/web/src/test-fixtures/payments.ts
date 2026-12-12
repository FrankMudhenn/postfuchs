import type { PaymentDetail, PaymentListItem } from '@postfuchs/shared'

export function paymentDefaults() {
  return {
    claimOwnerId: null,
    overdue: false,
    occasion: null,
    letterDeletedAt: null,
    letterInTrash: false,
    paidAt: null,
    settledAt: null,
    settledBy: null,
    note: null,
    reopenedAfter: null,
    duplicates: [],
    ibanWarning: null,
    paidInCase: null,
    remainder: null,
    relatedPaid: [],
    caseUncertain: false,
    transfer: null,
    possibleTransfers: [],
    sameFileOpen: [],
    deferral: null,
  } satisfies Partial<PaymentListItem>
}

export function paymentDetailFields() {
  return {
    crossedHint: null,
    crossedOpened: false,
    invalidIban: null,
    userFields: [],
    letterInvoiceNumber: null,
    creditor: null,
  } satisfies Partial<PaymentDetail>
}
