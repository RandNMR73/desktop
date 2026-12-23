# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at http://mozilla.org/MPL/2.0/.
"""The name this fork shows for itself: Arc.

Applied to the engine's copies of the en-US strings and the branding, never to
the sources: text a sync brings in changes too, and the sources keep merging
cleanly. Only what people read changes. Profiles, saved passwords, the bundle
identifier and the executable use other names and keep them.
"""

import os
import re

NAME = "Arc"
# Donations go to the Zen project, and so does what "Zen OSS Team" (the vendor)
# describes: who receives data and who publishes the browser.
SHOWN = re.compile(r"(?<!Donate to )\bZen\b(?! OSS Team)")

BRANDS = ("release", "twilight")
BRAND_FILES = ("brand.ftl", "brand.properties", "brand.dtd")
WORDMARKS = {
  "about-wordmark.svg": ("Arc Browser", 260, "#fff"),
  "firefox-wordmark.svg": ("Arc", 80, "context-fill #20123a"),
}


def rename(text: str) -> str:
  """Fluent, .properties or DTD text with the shown name replaced."""
  return SHOWN.sub(NAME, text)


def renamed_file(path: str) -> bytes:
  """What the engine's copy of a locale file must hold."""
  with open(path, "rb") as f:
    data = f.read()
  return rename(data.decode("utf-8")).encode("utf-8") if path.endswith((".ftl", ".properties", ".dtd")) else data


def wordmark(text: str, width: int, fill: str) -> str:
  return (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} 56">'
          f'<text x="{width / 2:g}" y="43" text-anchor="middle" font-size="42" font-weight="700" '
          f'font-family="-apple-system, system-ui, sans-serif" fill="{fill}">{text}</text></svg>\n')


def replace(path: str, data: bytes):
  """Write a new file: the engine may link to the fork's sources."""
  if os.path.lexists(path):
    os.remove(path)
  with open(path, "wb") as f:
    f.write(data)


def rename_branding(engine: str = "engine"):
  for brand in BRANDS:
    root = os.path.join(engine, "browser", "branding", brand)
    for name in BRAND_FILES:
      path = os.path.join(root, "locales", "en-US", name)
      if os.path.exists(path):
        replace(path, renamed_file(path))
    content = os.path.join(root, "content")
    for name, args in WORDMARKS.items():
      if os.path.exists(os.path.join(content, name)):
        replace(os.path.join(content, name), wordmark(*args).encode("utf-8"))
