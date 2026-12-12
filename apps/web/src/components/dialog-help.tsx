import { CircleHelpIcon } from 'lucide-react'
import { useId, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { HelpSections, type HelpSection } from '@/components/help-sections'
import { Button } from '@/components/ui/button'
import type { DialogHelpTopic } from '@/lib/page-help'

export function DialogHelp({ topic }: { topic: DialogHelpTopic }) {
  const { t, i18n } = useTranslation('help')
  const id = useId()
  const [open, setOpen] = useState(false)
  const [showMore, setShowMore] = useState(false)
  const key = `dialogs.${topic}` as const

  if (!i18n.exists(`help:${key}.short`)) return null

  const { short, more }: { short: string; more?: Record<string, HelpSection> } =
    t(key, { returnObjects: true })
  const sections = Object.entries(more ?? {})

  return (
    <div className="grid gap-2">
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className="justify-self-start"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => {
          setOpen(!open)
          setShowMore(false)
        }}
      >
        <CircleHelpIcon aria-hidden="true" />
        {t(open ? 'dialogHelp.hide' : 'dialogHelp.show')}
      </Button>
      <div
        id={id}
        hidden={!open}
        className="rounded-lg bg-secondary px-3.5 py-3 text-sm text-secondary-foreground"
      >
        {open && (
          <>
            <p>{short}</p>
            {sections.length > 0 && (
              <>
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="px-0"
                  aria-expanded={showMore}
                  aria-controls={`${id}-more`}
                  onClick={() => setShowMore(!showMore)}
                >
                  {t(showMore ? 'dialogHelp.moreHide' : 'dialogHelp.moreShow')}
                </Button>
                <div id={`${id}-more`} hidden={!showMore}>
                  {showMore && <HelpSections sections={sections} />}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </div>
  )
}
