from pathlib import Path
import base64
import re
from html.parser import HTMLParser

ROOT = Path(__file__).resolve().parent
SOURCE = ROOT / "latest" / "斯诺克签位助手3364人手机版.html"
OUTPUT = ROOT.parent / "酒窝Snooker月赛抽签工具.html"
source = SOURCE.read_text(encoding="utf-8")
html = source
image_path = ROOT / "latest" / "image" / "stE0tHROBoNVBbkxNJYmjp.png"
image = image_path.read_bytes()
if image.startswith(b"\x89PNG\r\n\x1a\n"):
    mime = "image/png"
elif image.startswith(b"\xff\xd8\xff"):
    mime = "image/jpeg"
else:
    raise ValueError("Unrecognized image format")
image_uri = "data:" + mime + ";base64," + base64.b64encode(image).decode("ascii")
html, images = re.subn(r'src="image/stE0tHROBoNVBbkxNJYmjp\.png"', lambda _: 'src="' + image_uri + '"', html)
assert images == 1
font = (ROOT / "latest" / "noto-serif-sc-700.woff2").read_bytes()
assert font.startswith(b"wOF2"), "Invalid WOFF2 font"
font_uri = "data:font/woff2;base64," + base64.b64encode(font).decode("ascii")
font_css = '@font-face{font-family:"Noto Serif SC";font-style:normal;font-display:swap;font-weight:700;src:url("' + font_uri + '") format("woff2");}'
html, fonts = re.subn(r'<link\b[^>]*href="https://cdn\.jsdelivr\.net/npm/@fontsource/noto-serif-sc@5\.3\.0/chinese-simplified-700\.css"[^>]*>', lambda _: "<style>" + font_css + "</style>", html)
assert fonts == 1
html, removed = re.subn(r'<script\b[^>]*src="/page/page_comm/inject\.js"[^>]*></script>\s*', "", html)
assert removed == 1
html = re.sub(r'\sdata-(?:page-node-id|pnid-children)="[^"]*"', "", html)
html = re.sub(r'<!--pnid:[^>]*-->', "", html)
get_scripts = lambda text: [s for s in re.findall(r'<script\b[^>]*>([\s\S]*?)</script>', text) if "const PRIORITY" in s]
assert get_scripts(source) == get_scripts(html), "Application script must remain unchanged"
for marker in ["Jiuwo Snooker draw planner", "全赛程场次", "附加赛场次", "正赛人数", ".summary-stat small{color:var(--accent2);font-weight:700}", ".match-number", "hero-title"]:
    assert marker in html, marker

class ResourceCheck(HTMLParser):
    def handle_starttag(self, tag, attrs):
        for key, value in attrs:
            if key in ("src", "href"):
                assert value and (value.startswith("#") or value.startswith("data:")), (tag, key, value)

ResourceCheck().feed(html)
assert not re.search(r'url\(["\x27]?https?://', html)
with OUTPUT.open("x", encoding="utf-8") as f:
    f.write(html)
print("Created:", OUTPUT)
print("Bytes:", OUTPUT.stat().st_size)
print("Embedded logo bytes:", len(image), "Embedded font bytes:", len(font))
print("PASS: logo, font, CSS and application script embedded; no external resource dependencies; latest labels and exact application logic retained.")
