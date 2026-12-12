import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  createContext,
  useContext,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react'
import { useTranslation } from 'react-i18next'
import { DocumentPreview } from '@/components/document-preview'
import { Button } from '@/components/ui/button'
import { DialogContent, DialogTitle } from '@/components/ui/dialog'
import { documentQuery } from '@/lib/documents'
import { useWideScreen } from '@/lib/use-wide-screen'
import { cn } from '@/lib/utils'

const PaymentDialogSaving = createContext<((saving: boolean) => void) | null>(
  null,
)

export function usePaymentDialogSaving() {
  return useContext(PaymentDialogSaving)
}

export function PaymentDialogContent({
  title,
  documentId,
  children,
}: {
  title: string
  documentId: number
  children: ReactNode
}) {
  const wide = useWideScreen()
  const form = useRef<HTMLDivElement>(null)
  const saving = useRef(false)
  const [closeDisabled, setCloseDisabled] = useState(false)

  function setSaving(value: boolean) {
    saving.current = value
    setCloseDisabled(value)
  }

  function preventClose(event: { preventDefault: () => void }) {
    if (saving.current) event.preventDefault()
  }

  return (
    <DialogContent
      aria-describedby={undefined}
      closeDisabled={closeDisabled}
      onEscapeKeyDown={preventClose}
      onInteractOutside={preventClose}
      className={cn(
        wide && 'max-w-6xl grid-rows-[auto_minmax(0,1fr)] overflow-hidden',
      )}
      onOpenAutoFocus={(event) => {
        const firstField = form.current?.querySelector<HTMLInputElement>(
          'input:not([type="hidden"]):enabled',
        )
        if (firstField) {
          event.preventDefault()
          firstField.focus()
        }
      }}
    >
      <DialogTitle>{title}</DialogTitle>
      <PaymentDialogBody documentId={documentId} wide={wide} formRef={form}>
        <PaymentDialogSaving.Provider value={setSaving}>
          {children}
        </PaymentDialogSaving.Provider>
      </PaymentDialogBody>
    </DialogContent>
  )
}

function PaymentDialogBody({
  documentId,
  wide,
  formRef,
  children,
}: {
  documentId: number
  wide: boolean
  formRef: Ref<HTMLDivElement>
  children: ReactNode
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const letter = useQuery({
    ...documentQuery(client, documentId),
    refetchOnMount: false,
  })
  const [showLetter, setShowLetter] = useState(false)
  const scrollPane = wide && 'min-h-0 overflow-y-auto px-1'

  return (
    <div className={cn('grid min-w-0 gap-4', wide && 'min-h-0 grid-cols-2')}>
      {!wide && (
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant={showLetter ? 'outline' : 'default'}
            aria-pressed={!showLetter}
            onClick={() => setShowLetter(false)}
          >
            {t('paymentDialog.form')}
          </Button>
          <Button
            type="button"
            variant={showLetter ? 'default' : 'outline'}
            aria-pressed={showLetter}
            onClick={() => setShowLetter(true)}
          >
            {t('paymentDialog.letter')}
          </Button>
        </div>
      )}
      <div
        ref={formRef}
        hidden={!wide && showLetter}
        className={cn('min-w-0', scrollPane)}
      >
        {children}
      </div>
      {(wide || showLetter) && (
        <section
          aria-label={t('paymentDialog.letterPreview')}
          className={cn('min-w-0', scrollPane)}
        >
          {letter.data ? (
            // Page images on every screen, never the embedded PDF: a PDF
            // viewer keeps the keyboard (Escape would not close the
            // dialog). "PDF öffnen" still opens the PDF to zoom or search.
            <DocumentPreview letter={letter.data} wide={false} />
          ) : (
            <p role="status" className="text-sm text-muted-foreground">
              {letter.isError
                ? t('paymentDialog.letterUnavailable')
                : t('paymentDialog.letterLoading')}
            </p>
          )}
        </section>
      )}
    </div>
  )
}
