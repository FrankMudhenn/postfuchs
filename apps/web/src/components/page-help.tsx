import { ChevronDownIcon, CircleHelpIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useLocation } from 'react-router'
import mascot from '@/assets/mascot.webp'
import { HelpSections, type HelpSection } from '@/components/help-sections'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import {
  findPageHelp,
  sharedHelpSections,
  type PageHelpKey,
} from '@/lib/page-help'

type PageHelp = {
  title: string
  intro: string
  actions: string[]
  notes?: string[]
  more?: Record<string, HelpSection>
}

export function PageHelpButton() {
  const { t } = useTranslation('help')
  const { pathname } = useLocation()
  const page = findPageHelp(pathname)
  const { title, intro, actions, notes, more }: PageHelp = t(`pages.${page}`, {
    returnObjects: true,
  })
  const heading = useRef<HTMLHeadingElement>(null)

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          aria-label={t('button.ariaLabel')}
        >
          <CircleHelpIcon aria-hidden="true" />
          <span className="hidden md:inline">{t('button.label')}</span>
        </Button>
      </DialogTrigger>
      <DialogContent
        scrollOverlay
        className="gap-3.5"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          heading.current?.focus({ preventScroll: true })
        }}
      >
        <div>
          <DialogTitle ref={heading} tabIndex={-1} className="outline-none">
            {t('dialog.title')}
          </DialogTitle>
          <p className="text-sm text-muted-foreground">{title}</p>
        </div>
        <div className="flex items-start gap-3">
          <img
            src={mascot}
            alt=""
            width={400}
            height={438}
            className="h-auto w-16 shrink-0 sm:w-[110px]"
          />
          <DialogDescription className="relative min-w-0 flex-1 rounded-xl border border-border bg-card-head px-3.5 py-3 text-foreground before:absolute before:top-5 before:-left-[7px] before:size-3 before:rotate-45 before:border-b before:border-l before:border-border before:bg-card-head">
            {intro}
          </DialogDescription>
        </div>
        <section>
          <h3 className="mb-1.5 font-semibold">{t('dialog.actionsHeading')}</h3>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            {actions.map((action) => (
              <li key={action}>{action}</li>
            ))}
          </ul>
        </section>
        {notes && notes.length > 0 && (
          <section className="rounded-lg bg-secondary px-3.5 py-2.5 text-secondary-foreground">
            <h3 className="mb-1.5 font-semibold">{t('dialog.notesHeading')}</h3>
            <ul className="list-disc space-y-1 pl-5 text-sm">
              {notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          </section>
        )}
        <PageHelpDetails page={page} more={more} />
        <DialogClose asChild>
          <Button type="button" className="justify-self-end">
            {t('dialog.done')}
          </Button>
        </DialogClose>
      </DialogContent>
    </Dialog>
  )
}

function PageHelpDetails({
  page,
  more,
}: {
  page: PageHelpKey
  more?: Record<string, HelpSection>
}) {
  const { t, i18n } = useTranslation('help')
  const id = useId()
  const [open, setOpen] = useState(false)
  const sections = Object.entries(more ?? {})

  const sharedKeys: readonly string[] =
    sharedHelpSections[page]?.filter((key) =>
      i18n.exists(`help:shared.${key}`),
    ) ?? []
  if (sharedKeys.length > 0) {
    const shared: Record<string, HelpSection> = t('shared', {
      returnObjects: true,
    })
    for (const [key, section] of Object.entries(shared)) {
      if (sharedKeys.includes(key)) sections.push([`shared.${key}`, section])
    }
  }

  if (sections.length === 0) return null

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="justify-self-start"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
      >
        {t(open ? 'dialog.moreHide' : 'dialog.moreShow')}
        <ChevronDownIcon
          aria-hidden="true"
          className={open ? 'rotate-180' : undefined}
        />
      </Button>
      <div
        id={id}
        hidden={!open}
        className="space-y-4 border-t border-border pt-3.5"
      >
        {open && (
          <>
            <nav
              aria-label={t('dialog.sections')}
              className="flex flex-wrap gap-1"
            >
              {sections.map(([key, { heading }], index) => (
                <Button
                  key={key}
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-auto whitespace-normal"
                  onClick={() => {
                    const target = document.getElementById(`${id}-${index}`)
                    target?.focus({ preventScroll: true })
                    target?.scrollIntoView({ block: 'start' })
                  }}
                >
                  {heading}
                </Button>
              ))}
            </nav>
            <HelpSections sections={sections} idPrefix={id} />
          </>
        )}
      </div>
    </>
  )
}
