# Contract: embedding the calendar

The one line from feature 001 stays the only thing a site needs:

```html
<script src="https://<id>.lambda-url.us-east-1.on.aws/widget.js" defer></script>
```

## Inline calendar on any page

Add an empty element where the calendar should appear:

```html
<div data-portfolio-calendar></div>
```

On load the script mounts a calendar (in its own shadow root, so the page's styles don't leak in or out) into
every element with that attribute. It takes the full width of the element, up to 720 px, and switches to one
column under 560 px.

## The shareable link

- Out of the box: `https://<id>.lambda-url.us-east-1.on.aws/book` (served by the function, nothing to host).
- On the owner's own domain: upload this as `book/index.html` (part 1's site serves it at `example.com/book/`):

```html
<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Book a call</title>
</head>
<body>
  <div data-portfolio-calendar></div>
  <script src="https://<id>.lambda-url.us-east-1.on.aws/widget.js" data-chat="off" defer></script>
</body>
</html>
```

The page's origin must be in the deployment's allowed origins (it is when it's on the same domain).

## Script attributes (new)

| Attribute | Default | Effect |
|---|---|---|
| `data-chat="off"` | on | don't add the chat button (calendars still mount) |
| `data-theme="dark"` or `"light"` | follow the visitor | fix the look of the chat and calendars (added after the live run, for an always-dark site) |

Existing attributes (`data-accent`, `data-position`, `data-title`) apply to the calendar too (`data-accent`).

## Inside the chat

- When bookings are on, the panel shows a "Pick a time" button under the suggestions; it replaces the conversation
  with the calendar, with a Back button.
- Under the assistant's time buttons, a "More times" button opens the calendar on the first offered day.

## Behaviour

- The visitor's time zone comes from the browser; a select lists all zones the browser knows.
- Dates and times are formatted with the browser's language.
- After booking, the calendar shows the confirmation card with Google, Outlook and `.ics` buttons (the same card
  as the chat), and a "Book another time" link is not offered (one booking per visit keeps limits simple).
- Keyboard: arrow keys move between days, Enter or Space selects, Tab reaches the times and form; focus moves to
  the times list after picking a day and to the confirmation after booking.
- Accessibility labels: days are buttons labelled with the full date and "no open times" where relevant; the time
  list is a group labelled with the selected date.
