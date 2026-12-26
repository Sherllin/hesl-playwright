"""离线构造含水印注释的 OOXML 与 PDF，故障只注入一种格式。"""
import base64
import io
import json
import sys
import zipfile

import pymupdf

sample = json.load(sys.stdin)
written = sample["kind"] == "written"
defect = sys.argv[1]
cover = ["姓名：____ 准考证号：____"] if written else []
cover.extend([sample["coverMainTitle"], sample["coverSubTitle"], sample["coverExamDate"], "说 明" if written else "题本使用说明（考官必读）", sample["coverNoticeBody"]])
if written:
    cover.append("停！请不要往下翻！听候监考老师的指示。否则，会影响你的成绩。")
prefixes = ["1.", "2."] if written else ["第一题：", "第二题："]
questions = [number + text for number, text in zip(prefixes, sample["questions"])]
body = [sample["bodyTopNotice"], *questions, sample["endBannerText"]]
if written:
    body[1:3] = ["第一部分", "单选题共1题，每题2.5分。", questions[0],
                 "第二部分", "简答题共1题，每题7.5分。", questions[1]]
if sample.get("emphasized"):
    body.insert(-1, "蓦然回首")
footer = sample["footerPrefix"] + "第1页（共1页）" if written else "1"

pdf = pymupdf.open()
for page_number, lines in enumerate([cover, body]):
    page = pdf.new_page(width=595, height=842)
    if page_number == 0 and defect == "pdf-candidate":
        lines = ["姓名：____", *lines]
    if page_number == 0 and defect == "pdf-warning":
        lines = lines[:-1]
    if page_number == 1 and defect == "pdf-score":
        lines = [line.replace("2.5分", "25分") for line in lines]
    if page_number == 1 and defect == "pdf-order":
        lines = [body[0], questions[1], questions[0], body[-1]]
    if page_number == 1 and defect == "pdf-number":
        lines = [body[0], "1." + sample["questions"][0], *body[2:]]
    for row, line in enumerate(lines):
        page.insert_text((70, 100 + row * 36), line, fontname="china-s")
        if line == "蓦然回首" and defect != "dots-pdf":
            positions = (75.5, 86.5, 97.5) if defect == "dots-extra" else (75.5, 86.5)
            if defect == "dots-missing":
                positions = (75.5,)
            for x in positions:
                page.draw_circle((x, 104 + row * 36), .9, color=None, fill=(0, 0, 0))
    if page_number == 1 or defect == "pdf-cover-number":
        text = "第2页（共2页）" if defect == "pdf-footer" else footer
        page.insert_text((250, 803), text, fontname="china-s")

pdf_data = base64.b64encode(pdf.tobytes()).decode()
if defect == "desktop-wrong":
    pdf[1].insert_text((400, 803), "2", fontname="china-s")

w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
r = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
rel = "http://schemas.openxmlformats.org/package/2006/relationships"


def run(text):
    if text == "蓦然" and defect != "dots-word":
        return '<w:r><w:rPr><w:em w:val="underDot"/></w:rPr><w:t>蓦然</w:t></w:r>'
    return f"<w:r><w:t>{text}</w:t></w:r>"


def field(code):
    if defect == "word-literal":
        return run("1")
    return (
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
        f'<w:r><w:instrText> {code} </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + run("1")
        + '<w:r><w:fldChar w:fldCharType="end"/></w:r>'
    )


footer_runs = field("PAGE")
if written:
    total = "NUMPAGES" if defect == "word-total" else "PAGEREF last"
    footer_runs = run(sample["footerPrefix"] + "第") + footer_runs + run("页（共") + field(total) + run("页）")

if defect == "word-date":
    cover.remove(sample["coverExamDate"])
if defect == "word-part":
    body[4] = "其他部分"
if defect == "word-end":
    body[-1] = "其他卷尾"
if defect == "word-stem":
    body[1] = prefixes[0] + "不同题干"
paragraphs = "".join(f"<w:p>{run(line)}</w:p>" for line in cover)
for index, line in enumerate(body):
    props = "<w:pPr><w:pageBreakBefore/></w:pPr>" if index == 0 and defect != "word-break" else ""
    anchor = '<w:bookmarkStart w:id="1" w:name="last"/><w:bookmarkEnd w:id="1"/>' if index == len(body) - 1 else ""
    paragraphs += f"<w:p>{props}{run(line[:2])}{run(line[2:])}{anchor}</w:p>"

package = io.BytesIO()
with zipfile.ZipFile(package, "w", zipfile.ZIP_DEFLATED) as doc:
    doc.comment = b"offline-watermark"
    doc.writestr("[Content_Types].xml",
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
        '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
        '<Override PartName="/word/footer7.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>')
    doc.writestr("_rels/.rels",
        f'<Relationships xmlns="{rel}"><Relationship Id="rId1" Type="{r}/officeDocument" Target="word/document.xml"/></Relationships>')
    doc.writestr("word/document.xml",
        f'<w:document xmlns:w="{w}" xmlns:r="{r}"><w:body>{paragraphs}<!--qrswm b2ZmbGluZQ==-->'
        '<w:sectPr><w:footerReference w:type="default" r:id="rId7"/><w:pgNumType w:start="0"/>'
        '<w:titlePg/></w:sectPr></w:body></w:document>')
    doc.writestr("word/_rels/document.xml.rels",
        f'<Relationships xmlns="{rel}"><Relationship Id="rId7" Type="{r}/footer" Target="footer7.xml"/></Relationships>')
    doc.writestr("word/footer7.xml", f'<w:ftr xmlns:w="{w}"><w:p>{footer_runs}</w:p></w:ftr>')
print(json.dumps({"pdf": pdf_data, "desktop": base64.b64encode(pdf.tobytes()).decode(),
                  "docx": base64.b64encode(package.getvalue()).decode()}))
