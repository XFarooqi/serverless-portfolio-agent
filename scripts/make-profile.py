#!/usr/bin/env python3
"""Draft a profile.md from your live website, for you to edit.

    python3 scripts/make-profile.py https://example.com > draft.md

Reads the home page and up to 9 more pages on the same site that it links to, keeps the visible text
(headings, paragraphs, list items), and writes it under a settings block you fill in. Standard library only.
Nothing is sent anywhere except the requests to your own site. Review the draft: everything in profile.md is
public, and the assistant will repeat it.
"""
import re
import sys
import urllib.parse
import urllib.request
from html.parser import HTMLParser

MAX_PAGES = 10
MAX_CHARS = 20000
SKIP_TAGS = {"script", "style", "noscript", "svg", "nav", "footer", "form", "template", "iframe"}
BLOCK_TAGS = {"h1", "h2", "h3", "h4", "p", "li", "blockquote", "dd", "dt", "figcaption", "td"}
ASSET = re.compile(r"\.(png|jpe?g|gif|svg|webp|ico|pdf|zip|css|js|mp4|mp3|woff2?)$", re.I)


class TextExtractor(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.skip = 0
        self.current = None
        self.buf = []
        self.blocks = []
        self.links = []
        self.title = ""
        self.in_title = False

    def handle_starttag(self, tag, attrs):
        if tag in SKIP_TAGS:
            self.skip += 1
        elif tag == "title":
            self.in_title = True
        elif tag == "a":
            href = dict(attrs).get("href")
            if href:
                self.links.append(href)
        if tag in BLOCK_TAGS and not self.skip:
            self.flush()
            self.current = tag

    def handle_endtag(self, tag):
        if tag in SKIP_TAGS and self.skip:
            self.skip -= 1
        elif tag == "title":
            self.in_title = False
        if tag in BLOCK_TAGS:
            self.flush()

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        elif not self.skip and self.current:
            self.buf.append(data)

    def flush(self):
        text = re.sub(r"\s+", " ", "".join(self.buf)).strip()
        if text and self.current:
            self.blocks.append((self.current, text))
        self.buf = []
        self.current = None


def fetch(url):
    req = urllib.request.Request(url, headers={"User-Agent": "profile-drafter (serverless-portfolio-agent)"})
    with urllib.request.urlopen(req, timeout=15) as r:
        if "text/html" not in r.headers.get("Content-Type", ""):
            return None
        return r.read(2_000_000).decode(r.headers.get_content_charset() or "utf-8", "replace")


def to_markdown(blocks):
    lines, seen = [], set()
    for tag, text in blocks:
        if text in seen or len(text) < 3:
            continue
        seen.add(text)
        if tag in ("h1", "h2"):
            lines += ["", f"## {text}"]
        elif tag in ("h3", "h4"):
            lines += ["", f"### {text}"]
        elif tag == "li":
            lines.append(f"- {text}")
        else:
            lines += ["", text]
    return "\n".join(lines).strip()


def main():
    if len(sys.argv) != 2 or not sys.argv[1].startswith(("http://", "https://")):
        sys.exit("usage: python3 scripts/make-profile.py https://example.com > draft.md")
    start = sys.argv[1].rstrip("/") + "/"
    host = urllib.parse.urlparse(start).netloc
    queue, done, sections, name_guess = [start], set(), [], ""
    while queue and len(done) < MAX_PAGES:
        url = queue.pop(0)
        if url in done:
            continue
        done.add(url)
        try:
            html = fetch(url)
        except Exception as e:  # noqa: BLE001 - report and continue with other pages
            print(f"skipped {url}: {e}", file=sys.stderr)
            continue
        if not html:
            continue
        p = TextExtractor()
        p.feed(html)
        p.flush()
        if not name_guess:
            name_guess = re.split(r"\s[|\-–·]\s", p.title.strip())[0][:60]
        body = to_markdown(p.blocks)
        if body:
            sections.append(f"<!-- from {url} -->\n{body}")
        for href in p.links:
            u = urllib.parse.urljoin(url, href.split("#")[0])
            parsed = urllib.parse.urlparse(u)
            if parsed.netloc == host and parsed.scheme in ("http", "https") and not ASSET.search(parsed.path) and u not in done:
                queue.append(u)

    text = "\n\n".join(sections)[:MAX_CHARS]
    for found in sorted(set(re.findall(r"[^\s@<>()]+@[^\s@<>()]+\.[a-z]{2,}", text, re.I))):
        print(f"Note: the draft contains the email address {found}; remove it if you don't want the assistant to share it.", file=sys.stderr)
    print(f"""---
# Draft made from {start} by make-profile.py. Fill in and check every line.
name: {name_guess or 'Your Name'}
site: {start.rstrip('/')}
contact: {start}#contact
field: your field, e.g. cloud architecture and web development
bookings: on
timezone: Europe/London
days: Mon, Tue, Wed, Thu, Fri
hours: 10:00-16:00
meeting_minutes: 30
---

# About me
<!-- Rewrite this section in your own words: what you do, for whom, and what you're looking for.
     Add what visitors ask most: availability, rates (or how you quote), location, how to start working with you. -->

{text}
""")
    print(f"Read {len(done)} page(s). Edit the draft, then save it as profile.md.", file=sys.stderr)


if __name__ == "__main__":
    main()
