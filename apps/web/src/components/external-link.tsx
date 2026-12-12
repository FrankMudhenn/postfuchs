import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

export function ExternalLink({
  href,
  children,
  className = 'font-medium underline underline-offset-2',
}: {
  href: string
  children?: ReactNode
  className?: string
}) {
  const { t } = useTranslation()
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={className}
    >
      {children}
      <span className="sr-only" style={{ display: 'block' }}>
        {' '}
        {t('externalLink.opensInNewTab')}
      </span>
    </a>
  )
}
