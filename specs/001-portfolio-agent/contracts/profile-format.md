# Contract: the owner's profile file (`profile.md`)

A Markdown file with a settings block at the top between `---` lines, then free text the assistant answers
from. Settings use `key: value` lines; lists use lines starting with `- ` under a key; `#` starts a comment.
Parsed by `src/profile.mjs` (no YAML library), checked by `scripts/check-profile.mjs`.

```markdown
---
name: Sam Rivera                      # required, 1..60 chars
title: Ask Sam                        # optional, shown in the chat header
site: https://example.com             # optional, used in links
contact: https://example.com/#contact # optional, shown when the assistant can't help
greeting: Hi! I'm Sam's assistant. Ask me about Sam's work, or book a call.
suggestions:                          # up to 3
  - What has Sam built recently?
  - Is Sam available for freelance work?
  - Book a 30-minute call
accent: '#2563eb'
timezone: Europe/London               # required for bookings (IANA name)
days: Mon, Tue, Wed, Thu, Fri
hours: 10:00-16:00
meeting_minutes: 30                   # 15..120
buffer_minutes: 15                    # 0..60
notice_hours: 12                      # 0..168
horizon_days: 14                      # 1..60
max_per_day: 3                        # 1..10
days_off: 2026-12-24..2027-01-01      # optional: dates or ranges without meetings (owner's time zone)
meeting_link: https://meet.example.com/sam   # optional
field: web development and cloud      # optional, what "your field" means for general questions
bookings: on                          # on | off
---

# About Sam
...
```

Rules:
- Body: 200..24,000 characters after trimming; must not still contain the example's marker line
  `<!-- replace this example -->`.
- Settings outside the ranges fail the check with a message naming the key and the allowed range.
- `bookings: off` removes the two booking tools; `message_owner` stays.
- The body is public: the check warns about lines that look like phone numbers, street addresses or email
  addresses other than ones the owner clearly published.
