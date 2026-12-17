# Contract: what the iCal reader understands

Input: one iCalendar file (RFC 5545) of at most 5 MB. Output: busy periods `[startMs, endMs]` that overlap the
read window, plus counts (`events`, `busy`, `unreadable`). Nothing else leaves the reader.

## Parsing

- Lines unfolded (CRLF or LF followed by a space or tab); property parameters parsed (`TZID`, `VALUE`, `RANGE`);
  quoted parameter values; escaped text is never needed because text properties are ignored.
- Only `VEVENT` and `VTIMEZONE` components are read. `VTODO`, `VJOURNAL`, `VFREEBUSY`, `VALARM` are skipped.
- Properties used: `DTSTART`, `DTEND`, `DURATION`, `RRULE`, `RDATE`, `EXDATE`, `RECURRENCE-ID`, `UID` (only to
  match exceptions, then dropped), `STATUS`, `TRANSP`, `X-MICROSOFT-CDO-BUSYSTATUS`. All other properties,
  including `SUMMARY`, `DESCRIPTION`, `LOCATION`, `ATTENDEE`, `ORGANIZER`, are not kept.

## Times

| Form | Meaning |
|---|---|
| `...Z` (UTC) | as is |
| `TZID=<IANA name>` | that zone, through `Intl` |
| `TZID=<Windows name>` (e.g. `W. Europe Standard Time`) | mapped to IANA with the CLDR table |
| `TZID=<other>` with a `VTIMEZONE` of that ID in the file | offsets from its `STANDARD`/`DAYLIGHT` rules |
| floating (no zone) or unknown `TZID` | the owner's time zone; unknown IDs count as `unreadable` but still block |
| `VALUE=DATE` | whole days in the owner's time zone |

## Duration

- `DTEND` if present, else `DURATION`, else one day for `DATE` starts and zero for date-time starts.
- Zero-length events don't block (they are reminders).

## Busy or free

- `STATUS:CANCELLED`: never blocks.
- If `X-MICROSOFT-CDO-BUSYSTATUS` is present it decides, as Exchange does: `FREE` and `WORKINGELSEWHERE` are free;
  `TENTATIVE`, `BUSY`, `OOF` and anything else block.
- Otherwise `TRANSP` decides: `TRANSPARENT` is free; `OPAQUE` or absent (the RFC default) blocks.

`STATUS:TENTATIVE` blocks. All-day events block whole days only when they are busy by the rules above.

## Recurrence

- `RRULE` with `FREQ` = `DAILY`, `WEEKLY`, `MONTHLY`, `YEARLY`; `INTERVAL`, `COUNT`, `UNTIL`; `BYDAY` (with ordinals
  like `2MO`, `-1FR` in monthly and yearly rules), `BYMONTHDAY` (negative allowed), `BYMONTH`, `BYSETPOS`, `WKST`.
- Expansion happens on the event's own wall clock (so a 09:00 weekly meeting stays at 09:00 across clock changes),
  from `DTSTART`, until the window end, `UNTIL` or `COUNT`. At most 3,000 steps per event.
- `RDATE` (date or date-time lists) adds occurrences; `EXDATE` removes them (compared on the start instant).
- An event with a `RECURRENCE-ID` replaces the occurrence of the same `UID` that starts at that instant (or
  removes it if cancelled). `RANGE=THISANDFUTURE` is treated as a single-occurrence override.
- Unsupported rules (`FREQ=HOURLY|MINUTELY|SECONDLY`, `BYYEARDAY`, `BYWEEKNO`, `BYHOUR`, `BYMINUTE`, `BYSECOND`):
  the first occurrence still blocks; the event counts as `unreadable`.

## Window and limits

- Window: from 1 day before now to `horizonDays + 1` days after now.
- At most 2,000 busy periods kept (merged when touching or overlapping); events beyond that count as unreadable.
- A file that doesn't start with `BEGIN:VCALENDAR` is refused: `not_icalendar`.
