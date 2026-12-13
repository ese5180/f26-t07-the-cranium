# Final report website

The site is served from this IoT Venture repository by GitHub Pages. Its content
is static HTML, CSS and JPEGs, so publication needs no custom GitHub Actions
workflow, paid runner, cloud credentials or visitor sign-in.

## Publish the group site

A repository administrator must open **Settings → Pages**, choose **Deploy from
a branch**, select **main** and **/docs**, and save. The final URL is:

https://ese5180.github.io/f26-t07-the-cranium/

The `.nojekyll` file tells Pages to serve the prepared files directly. The report
links every project documentation page through its documentation index, and
links firmware/software directories to their source in this repository.

## Update the content

The approved retrospective answers and demonstration link are in
`docs/final-report.json`. The root README presents the final report first and
preserves all earlier course documentation below it. If an answer changes,
update the root README and JSON together.

Rebuild after changing Markdown documentation, the report data or the HTML
builder:

```sh
python3 -m venv /tmp/cranium-report-tools
/tmp/cranium-report-tools/bin/python -m pip install -r tools/final-report-requirements.txt
/tmp/cranium-report-tools/bin/python tools/build_final_report_site.py
```

Commit the resulting `docs/index.html`, `docs/reference/` pages and assets.
`docs/assets/final-report/cranium-400x400.jpg` is the exactly 400 × 400 JPEG
requested for the course website. The other three JPEGs show the final enclosure
from the front, the side and the inside. Published JPEGs contain no EXIF location
metadata. The demonstration is hosted by Google Drive and linked/embedded here;
its sharing must allow viewers to open it without requesting access.

The site builder does not deploy firmware, change the Pi software or enable
repository workflows. The documentation copies preserve the original records'
distinction between hardware demonstrations, software checks and future work.
