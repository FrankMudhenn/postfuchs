import { expect, it } from 'vitest'
import { atLocalTime, setTimeZone } from '../src/calendar.js'
import {
  taskCalendarFile,
  taskEventSummary,
  type CalendarTask,
} from '../src/tasks/ics.js'

const appointment: CalendarTask = {
  id: 42,
  kind: 'termin',
  title: 'Unterlagen besprechen',
  dueOn: '2026-12-03',
  dueTime: '14:30',
  place: '  Beratungsraum  ',
  senderName: 'Beispielstelle Fuchsbau',
  letterDate: '2026-11-27',
}

function calendar(
  overrides: Partial<CalendarTask> = {},
  now = '2026-11-28T10:20:30.456Z',
) {
  setTimeZone('Europe/Berlin')
  return taskCalendarFile(
    { ...appointment, ...overrides },
    new Date(now),
    (day, time) => {
      const [hour, minute] = time.split(':').map(Number)
      return atLocalTime(day, hour!, minute!)
    },
  )
}

it('exports a timed winter appointment with its location and letter metadata', () => {
  expect(calendar()).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Termin: Unterlagen besprechen\r\n\
LOCATION:Beratungsraum\r\n\
DESCRIPTION:Brief von Beispielstelle Fuchsbau vom 27.11.2026\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Unterlagen besprechen\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it('converts summer wall time to UTC and describes a letter with a date alone', () => {
  expect(calendar({ dueOn: '2026-07-01', dueTime: '09:15', senderName: null }))
    .toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20260701T071500Z\r\n\
DTEND:20260701T081500Z\r\n\
SUMMARY:Termin: Unterlagen besprechen\r\n\
LOCATION:Beratungsraum\r\n\
DESCRIPTION:Brief vom 27.11.2026\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Unterlagen besprechen\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it.each([
  {
    name: 'moves the skipped spring time forward',
    dueOn: '2026-03-29',
    dueTime: '02:30',
    timing: 'DTSTART:20260329T013000Z\r\nDTEND:20260329T023000Z\r\n',
  },
  {
    name: 'uses the later autumn occurrence',
    dueOn: '2026-10-25',
    dueTime: '02:30',
    timing: 'DTSTART:20261025T013000Z\r\nDTEND:20261025T023000Z\r\n',
  },
  {
    name: 'starts local midnight in the old year',
    dueOn: '2027-01-01',
    dueTime: '00:00',
    timing: 'DTSTART:20261231T230000Z\r\nDTEND:20270101T000000Z\r\n',
  },
  {
    name: 'keeps late year-end in the same year',
    dueOn: '2026-12-31',
    dueTime: '23:30',
    timing: 'DTSTART:20261231T223000Z\r\nDTEND:20261231T233000Z\r\n',
  },
])('$name', ({ dueOn, dueTime, timing }) => {
  expect(calendar({ dueOn, dueTime })).toContain(`\r\n${timing}`)
})

it('ends an all-day November deadline on the first day of December', () => {
  expect(
    calendar({ kind: 'frist', dueOn: '2026-11-30', dueTime: null }),
  ).toContain(
    '\r\nDTSTART;VALUE=DATE:20261130\r\nDTEND;VALUE=DATE:20261201\r\n',
  )
})

it('ends a year-end deadline on the first day of the next year and ignores its time', () => {
  expect(
    calendar({
      kind: 'frist',
      title: ' Widerspruch einlegen ',
      dueOn: '2026-12-31',
      place: ' \t ',
      senderName: null,
      letterDate: null,
    }),
  ).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART;VALUE=DATE:20261231\r\n\
DTEND;VALUE=DATE:20270101\r\n\
SUMMARY:Frist: Widerspruch einlegen\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Frist: Widerspruch einlegen\r\n\
TRIGGER:-P2DT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it('exports an appointment without a time as an all-day event with its own reminder', () => {
  expect(
    calendar({
      dueTime: null,
      title: ' \t\n ',
      dueOn: '2026-11-30',
      senderName: null,
      letterDate: null,
    }),
  ).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART;VALUE=DATE:20261130\r\n\
DTEND;VALUE=DATE:20261201\r\n\
SUMMARY:Termin\r\n\
LOCATION:Beratungsraum\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin\r\n\
TRIGGER:-PT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it('exports a submission as an all-day event with a reminder the day before', () => {
  expect(
    calendar({
      kind: 'einreichen',
      title: 'Unterlagen abgeben',
      dueOn: '2026-12-10',
      dueTime: null,
      place: null,
      senderName: null,
      letterDate: null,
    }),
  ).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART;VALUE=DATE:20261210\r\n\
DTEND;VALUE=DATE:20261211\r\n\
SUMMARY:Einreichen: Unterlagen abgeben\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Einreichen: Unterlagen abgeben\r\n\
TRIGGER:-PT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it.each(['entscheiden', 'sonstiges'] as const)(
  'reminds the day before an all-day %s task',
  (kind) => {
    expect(calendar({ kind, dueTime: null })).toContain(
      '\r\nTRIGGER:-PT15H\r\n',
    )
  },
)

it('uses the sender in the follow-up summary and reminds the day before', () => {
  expect(
    calendar({
      kind: 'wiedervorlage',
      title: 'Vertrauliche Notiz',
      place: null,
      letterDate: null,
    }),
  ).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART;VALUE=DATE:20261203\r\n\
DTEND;VALUE=DATE:20261204\r\n\
SUMMARY:Wiedervorlage: Beispielstelle Fuchsbau\r\n\
DESCRIPTION:Brief von Beispielstelle Fuchsbau\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Wiedervorlage: Beispielstelle Fuchsbau\r\n\
TRIGGER:-PT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it('uses just the follow-up label if there is no sender', () => {
  expect(
    taskEventSummary({
      ...appointment,
      kind: 'wiedervorlage',
      title: '',
      senderName: null,
    }),
  ).toBe('Wiedervorlage')
})

it('escapes calendar text, flattens title line breaks and removes controls', () => {
  expect(
    calendar({
      title: ' A, B; C\\D\r\nE\tF\u0007G\u007f ',
      place: '  Ort, A; B\\C\r\nRaum\nX\rY\tZ\u0000  ',
      senderName: 'Muster, A; B\\C\nD',
      letterDate: null,
    }),
  ).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Termin: A\\, B\\; C\\\\D E FG\r\n\
LOCATION:Ort\\, A\\; B\\\\C\\nRaum\\nX\\nYZ\r\n\
DESCRIPTION:Brief von Muster\\, A\\; B\\\\C\\nD\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: A\\, B\\; C\\\\D E FG\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

function unfoldWithoutInjectedProperties(file: string) {
  for (const line of file.split('\r\n')) {
    expect(line).not.toMatch(/[\r\n]/u)
  }
  const unfolded = file.replaceAll('\r\n ', '')
  expect(unfolded).not.toMatch(/^(?:ATTENDEE|X-INJECTED)/mu)
  return unfolded
}

it('keeps property-like text from a title and location inside their fields', () => {
  const file = calendar({
    title: 'Antrag\r\nATTENDEE:mailto:x@example.org',
    place: 'Musterraum\r\nX-INJECTED:1',
    senderName: null,
    letterDate: null,
  })
  expect(unfoldWithoutInjectedProperties(file)).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Termin: Antrag ATTENDEE:mailto:x@example.org\r\n\
LOCATION:Musterraum\\nX-INJECTED:1\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Antrag ATTENDEE:mailto:x@example.org\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it('keeps property-like text from a follow-up sender inside its fields', () => {
  const file = calendar({
    kind: 'wiedervorlage',
    title: 'Unterlagen nachreichen',
    place: null,
    senderName: 'Musterstelle\r\nATTENDEE:mailto:x@example.org\r\nX-INJECTED:1',
    letterDate: null,
  })
  expect(unfoldWithoutInjectedProperties(file)).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART;VALUE=DATE:20261203\r\n\
DTEND;VALUE=DATE:20261204\r\n\
SUMMARY:Wiedervorlage: Musterstelle\\nATTENDEE:mailto:x@example.org\\nX-INJECTED:1\r\n\
DESCRIPTION:Brief von Musterstelle\\nATTENDEE:mailto:x@example.org\\nX-INJECTED:1\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Wiedervorlage: Musterstelle\\nATTENDEE:mailto:x@example.org\\nX-INJECTED:1\r\n\
TRIGGER:-PT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it('folds long UTF-8 lines across whole Unicode codepoints', () => {
  const file = calendar({
    place: `${'ä'.repeat(32)}🦊${'ö'.repeat(34)}🦊 Ende`,
  })
  expect(file).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Termin: Unterlagen besprechen\r\n\
LOCATION:ääääääääääääääääääääääääääääääää\r\n\
 🦊öööööööööööööööööööööööööööööööööö\r\n\
 🦊 Ende\r\n\
DESCRIPTION:Brief von Beispielstelle Fuchsbau vom 27.11.2026\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Unterlagen besprechen\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
  for (const line of file.split('\r\n')) {
    const bytes = Buffer.from(line, 'utf8')
    expect(bytes.length).toBeLessThanOrEqual(75)
    expect(bytes.toString('utf8')).not.toContain('\uFFFD')
  }
})

it('shortens the summary to 80 Unicode codepoints including the ellipsis', () => {
  const task = {
    ...appointment,
    kind: 'frist',
    title: `${'1234567890'.repeat(7)}🦊XYZ`,
    place: null,
    senderName: null,
    letterDate: null,
  } satisfies CalendarTask
  expect(taskEventSummary(task)).toBe(
    'Frist: 1234567890123456789012345678901234567890123456789012345678901234567890🦊X…',
  )
  expect(calendar(task)).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261128T102030Z\r\n\
DTSTART;VALUE=DATE:20261203\r\n\
DTEND;VALUE=DATE:20261204\r\n\
SUMMARY:Frist: 123456789012345678901234567890123456789012345678901234567890\r\n\
 1234567890🦊X…\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Frist: 12345678901234567890123456789012345678901234567890123456\r\n\
 78901234567890🦊X…\r\n\
TRIGGER:-P2DT15H\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})

it('keeps the UID when exporting again with a different DTSTAMP', () => {
  const first = calendar()
  const second = calendar({}, '2026-11-29T01:02:03.000Z')
  expect(first).toContain(
    'UID:task-42@postfuchs\r\nDTSTAMP:20261128T102030Z\r\n',
  )
  expect(second).toBe(`BEGIN:VCALENDAR\r\n\
VERSION:2.0\r\n\
PRODID:-//PostFuchs//Aufgaben//DE\r\n\
CALSCALE:GREGORIAN\r\n\
BEGIN:VEVENT\r\n\
UID:task-42@postfuchs\r\n\
DTSTAMP:20261129T010203Z\r\n\
DTSTART:20261203T133000Z\r\n\
DTEND:20261203T143000Z\r\n\
SUMMARY:Termin: Unterlagen besprechen\r\n\
LOCATION:Beratungsraum\r\n\
DESCRIPTION:Brief von Beispielstelle Fuchsbau vom 27.11.2026\r\n\
BEGIN:VALARM\r\n\
ACTION:DISPLAY\r\n\
DESCRIPTION:Termin: Unterlagen besprechen\r\n\
TRIGGER:-P1D\r\n\
END:VALARM\r\n\
END:VEVENT\r\n\
END:VCALENDAR\r\n`)
})
