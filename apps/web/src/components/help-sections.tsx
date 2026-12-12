export type HelpSection = {
  heading: string
  body: string[]
  list?: string[]
  after?: string[]
}

export function HelpSections({
  sections,
  idPrefix,
}: {
  sections: readonly [string, HelpSection][]
  idPrefix?: string
}) {
  return (
    <div className="space-y-4 text-sm">
      {sections.map(([key, { heading, body, list, after }], index) => (
        <section key={key} className="space-y-2">
          <h3
            id={idPrefix ? `${idPrefix}-${index}` : undefined}
            tabIndex={idPrefix ? -1 : undefined}
            className="font-semibold"
          >
            {heading}
          </h3>
          {body.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
          {list && list.length > 0 && (
            <ul className="list-disc space-y-1 pl-5">
              {list.map((item, index) => (
                <li key={index}>{item}</li>
              ))}
            </ul>
          )}
          {after?.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </section>
      ))}
    </div>
  )
}
