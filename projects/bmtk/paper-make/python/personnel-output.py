"""读取两页短卷的可见内容和 Word 分页、页码域，不打开外部链接。"""
import base64
import io
import json
import posixpath
import sys
import xml.etree.ElementTree as ET
import zipfile

import pymupdf

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"


def emphasis_dots(page):
    """检测“蓦然回首”各字下方墨点，按字框相对尺寸取样，排除正文笔画与长下划线。"""
    hits = page.search_for("蓦然回首")
    if len(hits) != 1:
        return []
    rect = hits[0]
    step = rect.width / 4
    flags = []
    for index in range(4):
        x = rect.x0 + (index + .5) * step
        clip = pymupdf.Rect(x - .44 * step, rect.y0, x + .44 * step, rect.y1 + step * .55)
        pix = page.get_pixmap(matrix=pymupdf.Matrix(5, 5), clip=clip, colorspace=pymupdf.csGRAY)
        rows = pix.samples
        groups = []
        for y in range(pix.height):
            ink = [i for i, gray in enumerate(rows[y * pix.width:(y + 1) * pix.width]) if gray < 155]
            if not ink:
                continue
            if not groups or groups[-1][1] != y - 1:
                groups.append([y, y, min(ink), max(ink)])
            last = groups[-1]
            last[1:] = y, min(last[2], min(ink)), max(last[3], max(ink))
        unit = step * 5
        flags.append(any(
            top > .83 * unit and .045 * unit <= end - start + 1 <= .35 * unit
            and .045 * unit <= bottom - top + 1 <= .35 * unit
            # 裁切坐标向外取整，像素中心需还原到页面坐标，避免半像素误判。
            and abs(pix.x + (start + end + 1) / 2 - x * 5) < .11 * unit
            for top, bottom, start, end in groups[1:]
        ))
    return flags


def read_pdf(data):
    with pymupdf.open(stream=data, filetype="pdf") as doc:
        pages = []
        for page in doc:
            # 题干极短，页脚独占页面最下方区域。分离后再检查，防止正文数字冒充页码。
            parts = [[], []]
            for x0, y0, x1, y1, word, *_ in page.get_text("words", sort=True):
                parts[int((y0 + y1) / 2 >= page.rect.height * 0.90)].append(word)
            pages.append({"dots": emphasis_dots(page), "text": "".join(parts[0]), "footer": "".join(parts[1])})
        return pages


def enabled(element):
    return element is not None and element.get(W + "val", "1") not in {"0", "off", "false"}


def read_docx(archive):
    body = ET.fromstring(archive.read("word/document.xml")).find(W + "body")
    pages = [[]]
    bookmarks = {}
    for node in body.iter():
        if (node.tag == W + "pageBreakBefore" and enabled(node)) or (
            node.tag == W + "br" and node.get(W + "type") == "page"
        ):
            pages.append([])
        elif node.tag == W + "t":
            pages[-1].append(node.text or "")
        elif node.tag == W + "bookmarkStart":
            bookmarks[node.get(W + "name")] = len(pages)
    section = body.find(W + "sectPr")
    numbering = section.find(W + "pgNumType")
    targets = {
        rel.get("Id"): posixpath.normpath(posixpath.join("word", rel.get("Target"))).lstrip("/")
        for rel in ET.fromstring(archive.read("word/_rels/document.xml.rels"))
        if rel.get("Type") == REL + "/footer" and rel.get("TargetMode") != "External"
    }
    footers = {}
    for ref in section.findall(W + "footerReference"):
        path = targets[ref.get("{" + REL + "}id")]
        footer = ET.fromstring(archive.read(path))
        instructions = [" ".join((field.text or "").split()) for field in footer.iter(W + "instrText")]
        footers[ref.get(W + "type")] = {
            "text": "".join(run.text or "" for run in footer.iter(W + "t")),
            "fields": [
                "PAGEREF" if code.startswith("PAGEREF ") and bookmarks.get(code[8:]) == len(pages)
                else code for code in instructions
            ],
        }
    return {
        "underDots": "".join(
            text.text or "" for run in body.iter(W + "r")
            if run.find(f"{W}rPr/{W}em[@{W}val='underDot']") is not None
            for text in run.iter(W + "t")
        ),
        "pages": ["".join(page) for page in pages],
        "titlePage": enabled(section.find(W + "titlePg")),
        "start": numbering.get(W + "start") if numbering is not None else None,
        "footers": footers,
    }


files = json.load(sys.stdin)
result = {"pdf": read_pdf(base64.b64decode(files["pdf"]))}
if "docx" in files:
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(files["docx"]))) as package:
        result["docx"] = read_docx(package)
print(json.dumps(result))
