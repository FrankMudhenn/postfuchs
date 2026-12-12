import {
  taskKindLabels,
  type HouseholdLanguage,
  type TaskKind,
} from '@postfuchs/shared'

const englishMonths = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

const calendarTexts = {
  de: {
    kinds: taskKindLabels,
    pointer: 'siehe PostFuchs',
    letter: 'Brief',
    from: (sender: string) => `von ${sender}`,
    dated: (date: string) => `vom ${date}`,
    day: (date: string) => date.split('-').reverse().join('.'),
  },
  en: {
    kinds: {
      termin: 'Appointment',
      frist: 'Deadline',
      einreichen: 'Submit',
      entscheiden: 'Decide',
      sonstiges: 'Other',
      wiedervorlage: 'Follow-up',
    },
    pointer: 'see PostFuchs',
    letter: 'Letter',
    from: (sender: string) => `from ${sender}`,
    dated: (date: string) => `dated ${date}`,
    // Unmistakable for every English reader: "27 Nov 2026".
    day: (date: string) => {
      const [year, month, day] = date.split('-')
      return `${Number(day)} ${englishMonths[Number(month) - 1]} ${year}`
    },
  },
} satisfies Record<
  HouseholdLanguage,
  {
    kinds: Record<TaskKind, string>
    pointer: string
    letter: string
    from: (sender: string) => string
    dated: (date: string) => string
    day: (date: string) => string
  }
>

export interface CalendarTask {
  id: number
  kind: TaskKind
  title: string
  dueOn: string
  dueTime: string | null
  place: string | null
  senderName: string | null
  letterDate: string | null
}

export function taskEventUid(id: number): string {
  return `task-${id}@postfuchs`
}

function cleanText(value: string): string {
  // Preserve line breaks for TEXT escaping. Tabs are handled in titles first.
  // eslint-disable-next-line no-control-regex
  const controls = /[\u0000-\u0009\u000b\u000c\u000e-\u001f\u007f]/gu
  return value.replace(controls, '').trim()
}

export function taskEventSummary(
  task: CalendarTask,
  language: HouseholdLanguage = 'de',
): string {
  const label = calendarTexts[language].kinds[task.kind]
  const title = cleanText(
    task.kind === 'wiedervorlage'
      ? (task.senderName ?? '')
      : task.title.replace(/[\r\n\t]+/gu, ' '),
  )
  const summary = title ? `${label}: ${title}` : label
  const points = [...summary]
  return points.length > 80 ? `${points.slice(0, 79).join('')}…` : summary
}

function escapeText(value: string): string {
  return value.replace(/[\\;,]/gu, '\\$&').replace(/\r\n|\r|\n/gu, '\\n')
}

function foldLine(line: string): string {
  let folded = ''
  let bytes = 0
  for (const point of line) {
    const length = Buffer.byteLength(point)
    if (bytes + length > 75) {
      folded += '\r\n '
      bytes = 1
    }
    folded += point
    bytes += length
  }
  return folded
}

function utcDateTime(instant: Date): string {
  return instant.toISOString().slice(0, 19).replace(/[-:]/gu, '') + 'Z'
}

function nextDay(day: string): string {
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() + 1)
  return date.toISOString().slice(0, 10)
}

/**
 * The reminder `days` before: at the same time for a timed appointment,
 * else at 09:00 local floating time of that day (an all-day event starts at
 * midnight, so one day before at 09:00 is 15 hours earlier). 0: none.
 */
function reminderTrigger(days: number, timed: boolean): string | null {
  if (days <= 0) return null
  if (timed) return `-P${days}D`
  return days === 1 ? '-PT15H' : `-P${days - 1}DT15H`
}

function eventTiming(
  task: CalendarTask,
  toInstant: (day: string, time: string) => Date,
  reminderDays: number | undefined,
) {
  if (task.kind === 'termin' && task.dueTime !== null) {
    const start = toInstant(task.dueOn, task.dueTime)
    const end = new Date(start.getTime() + 60 * 60 * 1000)
    return {
      start: `DTSTART:${utcDateTime(start)}`,
      end: `DTEND:${utcDateTime(end)}`,
      trigger:
        reminderDays === undefined
          ? '-P1D'
          : reminderTrigger(reminderDays, true),
    }
  }
  // Deadlines get two extra days to give the user more time to act.
  const trigger =
    reminderDays !== undefined
      ? reminderTrigger(reminderDays, false)
      : task.kind === 'frist'
        ? '-P2DT15H'
        : '-PT15H'
  return {
    start: `DTSTART;VALUE=DATE:${task.dueOn.replaceAll('-', '')}`,
    end: `DTEND;VALUE=DATE:${nextDay(task.dueOn).replaceAll('-', '')}`,
    trigger,
  }
}

export interface CalendarFileOptions {
  language?: HouseholdLanguage
  /** Another UID than the one of the download (calendar connection). */
  uid?: string
  /** Only a pointer to PostFuchs instead of sender and letter date. */
  pointerOnly?: boolean
  /** Days before for the reminder; 0 none; left out: the download's. */
  reminderDays?: number
}

export function taskCalendarFile(
  task: CalendarTask,
  now: Date,
  toInstant: (day: string, time: string) => Date,
  options: CalendarFileOptions = {},
): string {
  const { start, end, trigger } = eventTiming(
    task,
    toInstant,
    options.reminderDays,
  )
  const language = options.language ?? 'de'
  const texts = calendarTexts[language]
  const summary = escapeText(taskEventSummary(task, language))
  const place = cleanText(task.place ?? '')
  const sender = cleanText(task.senderName ?? '')
  const letterDate = task.letterDate && texts.day(task.letterDate)
  const letter = [
    sender && texts.from(sender),
    letterDate && texts.dated(letterDate),
  ]
    .filter(Boolean)
    .join(' ')
  const description = options.pointerOnly
    ? texts.pointer
    : letter && `${texts.letter} ${letter}`

  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//PostFuchs//Aufgaben//DE',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${options.uid ?? taskEventUid(task.id)}`,
    `DTSTAMP:${utcDateTime(now)}`,
    start,
    end,
    `SUMMARY:${summary}`,
    ...(place ? [`LOCATION:${escapeText(place)}`] : []),
    ...(description ? [`DESCRIPTION:${escapeText(description)}`] : []),
    ...(trigger === null
      ? []
      : [
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          `DESCRIPTION:${summary}`,
          `TRIGGER:${trigger}`,
          'END:VALARM',
        ]),
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return lines.map(foldLine).join('\r\n') + '\r\n'
}
