#!/usr/bin/env python3
"""Build a static GitHub Pages report and HTML copies of the project docs.

Run locally; no GitHub Actions, cloud deployment, API key or sign-in required.
Only public Markdown/images already in this repository become site content.
"""
import html
from html.parser import HTMLParser
import json
import os
from pathlib import Path, PurePosixPath
import re
import urllib.parse

from markdown_it import MarkdownIt

ROOT = Path(__file__).resolve().parents[1]
DOCS = ROOT / 'docs'
DATA = json.loads((DOCS / 'final-report.json').read_text())
REPO = 'https://github.com/ese5180/f26-t07-the-cranium'
SITE = DATA.get('site_url', 'https://ese5180.github.io/f26-t07-the-cranium/')
MD = MarkdownIt('commonmark', {'html': True}).enable(['table', 'strikethrough'])
ASSETS = DOCS / 'assets/final-report'
e = html.escape


def slug(text):
    return re.sub(r'[^\w\- ]', '', text.lower()).strip().replace(' ', '-')


def headings(tokens):
    seen = {}
    for index, token in enumerate(tokens):
        if token.type == 'heading_open':
            name = slug(tokens[index + 1].content)
            number = seen.get(name, 0)
            seen[name] = number + 1
            token.attrSet('id', name + (f'-{number}' if number else ''))


MD.core.ruler.after('inline', 'heading_ids', lambda state: headings(state.tokens))


def relative(output, target):
    return os.path.relpath(target, output.parent).replace(os.sep, '/')


def href(output, target):
    return e(relative(output, target), quote=True)


def shell(output, title, content, home=False):
    return f'''<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>{e(title)} · CRANIUM</title>
  <meta name="description" content="{e(DATA['description'], quote=True)}">
  <meta name="theme-color" content="#0b0b0b">
  <meta property="og:title" content="{e(title, quote=True)} · CRANIUM">
  <meta property="og:description" content="{e(DATA['description'], quote=True)}">
  <meta property="og:image" content="{SITE}assets/final-report/cranium-400x400.jpg">
  <link rel="icon" href="{href(output, ASSETS/'cranium-400x400.jpg')}">
  <link rel="stylesheet" href="{href(output, DOCS/'assets/final-report.css')}">
</head>
<body class="{'report' if home else 'documentation'}">
  <a class="skip" href="#main">Skip to content</a>
  <header class="topbar"><div class="nav-wrap">
    <a class="brand" href="{href(output, DOCS/'index.html')}">CRANIUM</a>
    <nav aria-label="Main navigation">
      <a href="{href(output, DOCS/'index.html')}#retrospective">Final report</a>
      <a href="{href(output, DOCS/'index.html')}#hardware">Hardware</a>
      <a href="{href(output, DOCS/'reference/index.html')}">Documentation</a>
      <a href="{REPO}">Source code</a>
    </nav>
  </div></header>
  <main id="main">{content}</main>
  <footer><div class="footer-wrap"><span class="brand">CRANIUM</span>
    <span>{e(DATA['course'])}</span><a href="{REPO}">Project repository</a>
  </div></footer>
</body>
</html>
'''


def documentation_sources():
    return sorted(path for path in DOCS.rglob('*.md') if 'reference' not in path.relative_to(DOCS).parts)


SOURCES = [ROOT / 'README.md', *documentation_sources()]
DESTINATIONS = {path: DOCS / 'reference' / path.relative_to(DOCS).with_suffix('.html')
                for path in SOURCES if path.is_relative_to(DOCS)}
DESTINATIONS[ROOT / 'README.md'] = DOCS / 'reference/course-notebook.html'


def rewrite_url(value, source, output, image=False):
    parsed = urllib.parse.urlsplit(value)
    if parsed.scheme or parsed.netloc or value.startswith('#'):
        return value
    decoded = urllib.parse.unquote(parsed.path)
    if decoded.startswith('/'):
        return value
    target = (source.parent / decoded).resolve()
    if target in DESTINATIONS:
        path = relative(output, DESTINATIONS[target])
    elif image and target.is_file() and target.is_relative_to(ROOT):
        # Copy public documentation images locally so the report works alone.
        suffix = target.suffix.lower()
        if suffix not in ('.png', '.jpg', '.jpeg', '.svg', '.gif', '.webp'):
            return REPO + '/blob/main/' + target.relative_to(ROOT).as_posix()
        destination = DOCS / 'assets/reference' / target.relative_to(ROOT)
        destination.parent.mkdir(parents=True, exist_ok=True)
        destination.write_bytes(target.read_bytes())
        path = relative(output, destination)
    elif target.is_relative_to(ROOT):
        # Code, release assets and non-doc READMEs remain in the source repository.
        path = REPO + '/blob/main/' + urllib.parse.quote(target.relative_to(ROOT).as_posix(), safe='/')
    else:
        return value
    return urllib.parse.urlunsplit(('', '', path, parsed.query, parsed.fragment))


class Rewriter(HTMLParser):
    def __init__(self, source, output):
        super().__init__(convert_charrefs=False)
        self.source, self.output, self.parts = source, output, []

    def handle_starttag(self, tag, attrs):
        values = []
        for key, value in attrs:
            if value is not None and key in ('href', 'src'):
                value = rewrite_url(value, self.source, self.output, tag == 'img')
            values.append(key if value is None else f'{key}="{e(value, quote=True)}"')
        self.parts.append('<' + tag + (' ' + ' '.join(values) if values else '') + '>')

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag): self.parts.append('</' + tag + '>')
    def handle_data(self, data): self.parts.append(data)
    def handle_entityref(self, name): self.parts.append('&' + name + ';')
    def handle_charref(self, name): self.parts.append('&#' + name + ';')
    def handle_comment(self, data): self.parts.append('<!--' + data + '-->')


def render_doc(source):
    output = DESTINATIONS[source]
    title = next((line.lstrip('# ').strip() for line in source.read_text().splitlines() if line.startswith('# ')), source.stem)
    parser = Rewriter(source, output)
    parser.feed(MD.render(source.read_text()))
    content = f'''<article class="doc-body"><p class="eyebrow">PROJECT DOCUMENTATION</p>
      <a class="back-link" href="{href(output,DOCS/'reference/index.html')}">All documentation</a>
      <div class="prose">{''.join(parser.parts)}</div>
      <p class="source-note">Source: <a href="{REPO}/blob/main/{source.relative_to(ROOT).as_posix()}">{e(source.relative_to(ROOT).as_posix())}</a></p>
    </article>'''
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(shell(output, title, content))
    return title


def main():
    titles = {source: render_doc(source) for source in SOURCES}
    output = DOCS / 'reference/index.html'
    links = ''.join(f'<li><a href="{href(output,DESTINATIONS[source])}">{e(titles[source])}</a><span>{e(source.relative_to(ROOT).as_posix())}</span></li>' for source in SOURCES)
    output.write_text(shell(output, 'Documentation', f'''<section class="doc-body"><p class="eyebrow">THE COMPLETE PROJECT</p>
      <h1>Inside CRANIUM.</h1><p class="intro">Design decisions, firmware, cloud services, testing and development records.</p>
      <ul class="doc-list">{links}</ul>
      <p>Firmware and software source: <a href="{REPO}/tree/main/firmware">Nordic firmware</a>,
      <a href="{REPO}/tree/main/pi">Raspberry Pi software</a>, <a href="{REPO}/tree/main/cloud">cloud and website</a>,
      <a href="{REPO}/tree/main/apps">apps</a>, <a href="{REPO}/tree/main/pi/cranium-mix">CRANIUM Mix</a>.</p></section>'''))
    output = DOCS / 'index.html'
    answers = ''.join(f'''<article class="answer"><div><p class="eyebrow">{e(a['number'])}</p><h3>{e(a['title'])}</h3></div>
      <div><h4>{e(a['question'])}</h4><p>{e(a['answer'])}</p></div></article>''' for a in DATA['answers'])
    photos = ''.join(f'''<figure><a href="assets/final-report/{e(p['file'])}"><img src="assets/final-report/{e(p['file'])}" alt="{e(p['alt'],quote=True)}" width="1600" height="1200" loading="lazy"></a><figcaption>{e(p['title'])}</figcaption></figure>''' for p in DATA['photos'])
    demo = DATA['demo_url']
    if demo and urllib.parse.urlsplit(demo).scheme != 'https':
        raise ValueError('The demo URL must be a public HTTPS video link.')
    demo_link = f'<a class="button dark" href="{e(demo,quote=True)}">Watch the final demo</a>' if demo else '<p class="note">The final demo video has not been supplied yet. The hardware photographs and engineering demonstration records are available below.</p>'
    drive_video = re.fullmatch(r'https://drive\.google\.com/file/d/([A-Za-z0-9_-]+)/view', demo or '')
    if drive_video:
        demo_link = (f'<div class="video-wrap"><iframe src="https://drive.google.com/file/d/{drive_video[1]}/preview" '
                     'title="CRANIUM final product demonstration" loading="lazy" allow="fullscreen" allowfullscreen></iframe></div>' + demo_link)
    content = f'''<section class="hero"><div class="hero-wrap"><div class="hero-copy">
      <p class="eyebrow">FINAL REPORT · {e(DATA['date']).upper()}</p><h1>Your controller.<br>No laptop.</h1>
      <p>{e(DATA['description'])}</p><div class="actions"><a class="button light" href="#retrospective">Read the report</a>
      <a class="text-link" href="{REPO}">Explore the source</a></div><p class="course">{e(DATA['course'])}</p>
    </div><figure class="hero-image"><img src="assets/final-report/cranium-400x400.jpg" width="400" height="400" fetchpriority="high" alt="CRANIUM's touchscreen attached to a Pioneer DDJ-FLX4 controller during use."><figcaption>Our working prototype, in use.</figcaption></figure></div></section>
    <section class="section report-intro"><p class="eyebrow">THE IDEA</p><h2>Keep the controller.<br>Leave the laptop at home.</h2>
      <p class="intro">CRANIUM combines a touchscreen, local DJ software and the controller’s existing controls in a compact enclosure. Our goal: a familiar standalone experience without replacing the controller you already own.</p></section>
    <section class="section" id="retrospective"><p class="eyebrow">3.14 · OUR RETROSPECTIVE</p><h2>What building it taught us.</h2>{answers}</section>
    <section class="section hardware-section" id="hardware"><p class="eyebrow">3.14.6 · FINAL HARDWARE</p><h2>From concept to something you can play.</h2>
      <p class="intro">The finished prototype’s touchscreen, angled housing, accessible USB connections and internal assembly.</p><div class="photo-grid">{photos}</div>
      <p class="download">3.14.7 · <a href="assets/final-report/cranium-400x400.jpg" download>Download the exact 400 × 400 JPEG for the course website</a></p></section>
    <section class="section" id="evidence"><p class="eyebrow">3.14.8 · DEMONSTRATION & EVIDENCE</p><h2>See what runs.</h2>{demo_link}
      <div class="evidence-links"><a href="reference/demonstrations.html"><strong>Secure updates & device management</strong><span>Documented AWS IoT and Memfault integration, secure boot and update behavior.</span></a>
      <a href="reference/requirements-evidence.html"><strong>Requirements & evidence</strong><span>What was demonstrated, what was software-tested and what still needs validation.</span></a>
      <a href="reference/final-demo.html"><strong>The system demonstration</strong><span>The controller, DJ software, usage data and cloud update workflow.</span></a></div></section>
    <section class="section closing"><p class="eyebrow">3.14.9 · OPEN SOURCE</p><h2>The work behind the product.</h2><p class="intro">Explore the firmware, DJ software, cloud integration, CAD and development records in the IoT Venture repository.</p>
      <div class="actions"><a class="button dark" href="reference/index.html">All documentation</a><a class="text-link" href="{REPO}">GitHub repository</a></div></section>'''
    output.write_text(shell(output, 'Final report', content, True))
    (DOCS / '.nojekyll').touch()
    print(f'Built report and {len(SOURCES)} documentation pages in {DOCS}')


if __name__ == '__main__':
    main()
